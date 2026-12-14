import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { z } from "zod";
import { createAuth, type AppAuth } from "./auth";
import { ensureInventorySeeded } from "./db";
import { buildHealthPayload, withSpan } from "./observability";
import { renderAcceptInvitePage, renderConsentPage, renderLoginPage } from "./pages";
import {
  frameUntrustedText,
  logAuditEvent,
  mintConfirmationChallenge,
  verifyConfirmationChallenge,
} from "./security";
import { createInventorySkillsExtension, renderInventoryPlaybookMarkdown } from "./skills";
import { assertAdmin, ForbiddenError, resolveTenantContext, type TenantContext } from "./tenant";
import { routeTenant } from "./tenant-router";
import { enforceWriteRateLimit, getUserStateStub, UserState } from "./user-state";
import {
  inventoryKpiHtml,
  poCardHtml,
  reorderFormHtml,
  stockTableHtml,
} from "./widgets-generated";

export { UserState };

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name"
  );
  const existingExpose = headers.get("Access-Control-Expose-Headers");
  if (existingExpose) {
    if (!/mcp-session-id/i.test(existingExpose)) {
      headers.set("Access-Control-Expose-Headers", `${existingExpose}, Mcp-Session-Id`);
    }
  } else {
    headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export function buildServer(env: Env, authCtx: TenantContext): McpServer {
  const server = new McpServer({
    name: "stockroom-inventory-capstone",
    version: "1.0.0",
  });

  createInventorySkillsExtension(env, authCtx).attach(server);

  server.registerTool(
    "list_inventory",
    {
      description:
        "Show the Stock Table widget with current SKUs, stock on hand, reorder points, and low-stock status for the signed-in company.",
      inputSchema: z.object({
        low_stock_only: z.boolean().default(false).describe("Filter to items at or below reorder_point"),
        category: z.string().max(60).optional().describe("Optional category filter"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom-inv/stock-table.html" } },
    },
    async ({ low_stock_only, category }) => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const params: unknown[] = [authCtx.orgId];
        const where = ["p.org_id = $1"];
        if (low_stock_only) {
          where.push("p.stock_on_hand <= p.reorder_point");
        }
        if (category) {
          params.push(category);
          where.push(`LOWER(p.category) = LOWER($${params.length})`);
        }
        const res = await client.query<{
          product_id: string;
          sku: string;
          name: string;
          category: string;
          supplier_name: string;
          unit_cost: string;
          stock_on_hand: number;
          reorder_point: number;
          low_stock: boolean;
        }>(
          `SELECT p.product_id, p.sku, p.name, p.category, s.name AS supplier_name,
                  p.unit_cost::text, p.stock_on_hand, p.reorder_point,
                  (p.stock_on_hand <= p.reorder_point) AS low_stock
           FROM inv_products p
           JOIN inv_suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
           WHERE ${where.join(" AND ")}
           ORDER BY low_stock DESC, p.sku ASC`,
          params
        );
        return {
          content: [
            {
              type: "text",
              text: `Inventory for ${authCtx.orgName} (${res.rows.length} SKUs):\n${JSON.stringify(res.rows, null, 2)}`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            low_stock_only,
            items: res.rows,
          },
        };
      });
    }
  );

  server.registerTool(
    "record_stock_movement",
    {
      description:
        "Adjust stock_on_hand for a product (positive for restock/adjustment, negative for outbound/shrinkage) and record an audit movement row.",
      inputSchema: z.object({
        product_id: z.string().min(1).describe("Product ID (e.g. inv-1)"),
        delta_qty: z.number().int().refine((n) => n !== 0, "delta_qty cannot be 0").describe("Stock quantity change"),
        reason: z.string().min(2).max(200).describe("Reason for movement"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ product_id, delta_qty, reason }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;

      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const prodRes = await client.query<{ stock_on_hand: number; sku: string; name: string }>(
          `SELECT stock_on_hand, sku, name FROM inv_products WHERE org_id = $1 AND product_id = $2`,
          [authCtx.orgId, product_id]
        );
        if (prodRes.rowCount === 0) {
          return {
            isError: true,
            content: [{ type: "text", text: `Product '${product_id}' not found for this company.` }],
          };
        }
        const nextStock = prodRes.rows[0].stock_on_hand + delta_qty;
        if (nextStock < 0) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Insufficient stock for ${prodRes.rows[0].sku}: on hand ${prodRes.rows[0].stock_on_hand}, requested delta ${delta_qty}.`,
              },
            ],
          };
        }
        const movementId = `MOV-${crypto.randomUUID().slice(0, 8)}`;
        await client.query(
          `UPDATE inv_products SET stock_on_hand = $3 WHERE org_id = $1 AND product_id = $2`,
          [authCtx.orgId, product_id, nextStock]
        );
        await client.query(
          `INSERT INTO inv_stock_movements (org_id, movement_id, product_id, delta_qty, reason, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [authCtx.orgId, movementId, product_id, delta_qty, reason, authCtx.userId]
        );
        return {
          content: [
            {
              type: "text",
              text: `Recorded movement ${movementId} for ${prodRes.rows[0].sku}: new stock_on_hand = ${nextStock}.`,
            },
          ],
          structuredContent: {
            movement_id: movementId,
            product_id,
            sku: prodRes.rows[0].sku,
            stock_on_hand: nextStock,
          },
        };
      });
    }
  );

  server.registerTool(
    "list_suppliers",
    {
      description: "List approved suppliers, lead times, and terms for the signed-in company.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const res = await client.query<{
          supplier_id: string;
          name: string;
          contact_email: string;
          lead_time_days: number;
          terms_summary: string;
        }>(
          `SELECT supplier_id, name, contact_email, lead_time_days, terms_summary
           FROM inv_suppliers WHERE org_id = $1 ORDER BY name ASC`,
          [authCtx.orgId]
        );
        const framed = res.rows.map((s) => ({
          ...s,
          terms_summary_framed: frameUntrustedText("supplier_terms", s.terms_summary),
        }));
        return {
          content: [{ type: "text", text: `Suppliers:\n${JSON.stringify(framed, null, 2)}` }],
          structuredContent: { organizationName: authCtx.orgName, suppliers: res.rows },
        };
      });
    }
  );

  server.registerTool(
    "open_reorder_form",
    {
      description:
        "Open the interactive Reorder Form widget pre-populated with the signed-in company's suppliers and SKUs.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom-inv/reorder-form.html" } },
    },
    async () => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const [supRes, prodRes] = await Promise.all([
          client.query(
            `SELECT supplier_id, name, lead_time_days FROM inv_suppliers WHERE org_id = $1 ORDER BY name ASC`,
            [authCtx.orgId]
          ),
          client.query(
            `SELECT product_id, sku, name, supplier_id, unit_cost::text, stock_on_hand, reorder_point
             FROM inv_products WHERE org_id = $1 ORDER BY (stock_on_hand <= reorder_point) DESC, sku ASC`,
            [authCtx.orgId]
          ),
        ]);
        return {
          content: [{ type: "text", text: `Reorder form ready for ${authCtx.orgName}.` }],
          structuredContent: {
            organizationName: authCtx.orgName,
            suppliers: supRes.rows,
            products: prodRes.rows,
          },
        };
      });
    }
  );

  server.registerTool(
    "create_purchase_order",
    {
      description:
        "Create a new purchase order with line items for a supplier and display the Purchase Order Card widget.",
      inputSchema: z.object({
        supplier_id: z.string().min(1).describe("Supplier ID (e.g. sup-1)"),
        notes: z.string().max(300).default("").describe("Optional PO notes"),
        items: z
          .array(
            z.object({
              product_id: z.string().min(1),
              quantity: z.number().int().min(1).max(10000),
            })
          )
          .min(1),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom-inv/po-card.html" } },
    },
    async ({ supplier_id, notes, items }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;

      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const supRes = await client.query<{ name: string }>(
          `SELECT name FROM inv_suppliers WHERE org_id = $1 AND supplier_id = $2`,
          [authCtx.orgId, supplier_id]
        );
        if (supRes.rowCount === 0) {
          return {
            isError: true,
            content: [{ type: "text", text: `Supplier '${supplier_id}' not found for this company.` }],
          };
        }

        const poId = `PO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        let totalCost = 0;
        const resolvedLines: Array<{ product_id: string; quantity: number; unit_cost: number }> = [];

        for (const item of items) {
          const pRes = await client.query<{ unit_cost: string }>(
            `SELECT unit_cost::text FROM inv_products WHERE org_id = $1 AND product_id = $2`,
            [authCtx.orgId, item.product_id]
          );
          if (pRes.rowCount === 0) {
            return {
              isError: true,
              content: [{ type: "text", text: `Product '${item.product_id}' not found for this company.` }],
            };
          }
          const unitCost = Number(pRes.rows[0].unit_cost);
          totalCost += unitCost * item.quantity;
          resolvedLines.push({ product_id: item.product_id, quantity: item.quantity, unit_cost: unitCost });
        }

        await client.query(
          `INSERT INTO inv_purchase_orders (org_id, po_id, supplier_id, status, notes, total_cost, created_by)
           VALUES ($1, $2, $3, 'pending_approval', $4, $5, $6)`,
          [authCtx.orgId, poId, supplier_id, notes, totalCost.toFixed(2), authCtx.userId]
        );
        for (const line of resolvedLines) {
          await client.query(
            `INSERT INTO inv_po_items (org_id, po_id, product_id, quantity, unit_cost)
             VALUES ($1, $2, $3, $4, $5)`,
            [authCtx.orgId, poId, line.product_id, line.quantity, line.unit_cost.toFixed(2)]
          );
        }

        const poSummary = {
          po_id: poId,
          supplier_name: supRes.rows[0].name,
          status: "pending_approval",
          notes,
          total_cost: totalCost.toFixed(2),
          created_by: authCtx.userId,
        };

        return {
          content: [
            {
              type: "text",
              text: `Created purchase order ${poId} for ${supRes.rows[0].name} ($${poSummary.total_cost}, status: pending_approval).`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            ...poSummary,
            po: poSummary,
          },
        };
      });
    }
  );

  server.registerTool(
    "list_purchase_orders",
    {
      description:
        "Show the Purchase Order Card widget listing purchase orders and their approval/delivery statuses.",
      inputSchema: z.object({
        status: z
          .enum(["pending_approval", "approved", "received", "cancelled"])
          .optional()
          .describe("Optional PO status filter"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom-inv/po-card.html" } },
    },
    async ({ status }) => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const params: unknown[] = [authCtx.orgId];
        const where = ["po.org_id = $1"];
        if (status) {
          params.push(status);
          where.push(`po.status = $${params.length}`);
        }
        const res = await client.query<{
          po_id: string;
          supplier_name: string;
          status: string;
          notes: string;
          total_cost: string;
          created_by: string;
          approved_by: string | null;
        }>(
          `SELECT po.po_id, s.name AS supplier_name, po.status, po.notes,
                  po.total_cost::text, po.created_by, po.approved_by
           FROM inv_purchase_orders po
           JOIN inv_suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
           WHERE ${where.join(" AND ")}
           ORDER BY po.created_at DESC`,
          params
        );
        return {
          content: [{ type: "text", text: `Purchase orders:\n${JSON.stringify(res.rows, null, 2)}` }],
          structuredContent: { organizationName: authCtx.orgName, purchase_orders: res.rows },
        };
      });
    }
  );

  server.registerTool(
    "approve_purchase_order",
    {
      description: "Manager/admin-only: approve a pending purchase order.",
      inputSchema: z.object({
        po_id: z.string().min(1).describe("Purchase Order ID"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ po_id }) => {
      const startedAt = Date.now();
      try {
        assertAdmin(authCtx);
      } catch (err) {
        logAuditEvent(authCtx, "approve_purchase_order", startedAt, "denied");
        if (err instanceof ForbiddenError) {
          return { isError: true, content: [{ type: "text", text: `Refused: ${err.message}` }] };
        }
        throw err;
      }

      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const res = await client.query<{ po_id: string; status: string }>(
          `UPDATE inv_purchase_orders
           SET status = 'approved', approved_by = $3, updated_at = NOW()
           WHERE org_id = $1 AND po_id = $2 AND status = 'pending_approval'
           RETURNING po_id, status`,
          [authCtx.orgId, po_id, authCtx.userId]
        );
        if (res.rowCount === 0) {
          return {
            isError: true,
            content: [{ type: "text", text: `PO '${po_id}' not found or not pending approval.` }],
          };
        }
        logAuditEvent(authCtx, "approve_purchase_order", startedAt, "ok");
        return {
          content: [{ type: "text", text: `Approved purchase order ${po_id}.` }],
          structuredContent: res.rows[0],
        };
      });
    }
  );

  server.registerTool(
    "receive_purchase_order",
    {
      description:
        "Mark an approved purchase order as received and atomically increment stock_on_hand for all its line items.",
      inputSchema: z.object({
        po_id: z.string().min(1).describe("Purchase Order ID"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ po_id }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;

      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const poRes = await client.query<{ status: string }>(
          `SELECT status FROM inv_purchase_orders WHERE org_id = $1 AND po_id = $2`,
          [authCtx.orgId, po_id]
        );
        if (poRes.rowCount === 0 || poRes.rows[0].status !== "approved") {
          return {
            isError: true,
            content: [{ type: "text", text: `PO '${po_id}' must be in 'approved' status to receive.` }],
          };
        }
        const itemsRes = await client.query<{ product_id: string; quantity: number }>(
          `SELECT product_id, quantity FROM inv_po_items WHERE org_id = $1 AND po_id = $2`,
          [authCtx.orgId, po_id]
        );
        for (const item of itemsRes.rows) {
          await client.query(
            `UPDATE inv_products SET stock_on_hand = stock_on_hand + $3 WHERE org_id = $1 AND product_id = $2`,
            [authCtx.orgId, item.product_id, item.quantity]
          );
          await client.query(
            `INSERT INTO inv_stock_movements (org_id, movement_id, product_id, delta_qty, reason, created_by)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              authCtx.orgId,
              `MOV-${crypto.randomUUID().slice(0, 8)}`,
              item.product_id,
              item.quantity,
              `Received ${po_id}`,
              authCtx.userId,
            ]
          );
        }
        await client.query(
          `UPDATE inv_purchase_orders SET status = 'received', updated_at = NOW() WHERE org_id = $1 AND po_id = $2`,
          [authCtx.orgId, po_id]
        );
        return {
          content: [{ type: "text", text: `Received PO ${po_id} (${itemsRes.rows.length} line items added to stock).` }],
          structuredContent: { po_id, status: "received", items_received: itemsRes.rows.length },
        };
      });
    }
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      description:
        "Admin/owner-only destructive action: cancel a purchase order. Requires two-step confirmation with confirmation_token and confirm_text='CANCEL'.",
      inputSchema: z.object({
        po_id: z.string().min(1).describe("Purchase Order ID"),
        confirm_text: z.string().max(100).optional().describe("Type CANCEL to confirm"),
        confirmation_token: z.string().max(500).optional().describe("Sealed confirmation token"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ po_id, confirm_text, confirmation_token }) => {
      const startedAt = Date.now();
      try {
        assertAdmin(authCtx);
      } catch (err) {
        logAuditEvent(authCtx, "cancel_purchase_order", startedAt, "denied");
        if (err instanceof ForbiddenError) {
          return { isError: true, content: [{ type: "text", text: `Refused: ${err.message}` }] };
        }
        throw err;
      }

      const secret = env.REQUEST_STATE_SECRET ?? env.BETTER_AUTH_SECRET;
      if (!confirmation_token || confirm_text !== "CANCEL") {
        return await mintConfirmationChallenge(
          secret,
          authCtx,
          "cancel_purchase_order",
          { po_id },
          "CANCEL",
          `Cancel purchase order ${po_id}`
        );
      }

      const valid = await verifyConfirmationChallenge(
        secret,
        authCtx,
        "cancel_purchase_order",
        { po_id },
        confirmation_token,
        confirm_text
      );
      if (!valid.ok) {
        logAuditEvent(authCtx, "cancel_purchase_order", startedAt, "denied");
        return { isError: true, content: [{ type: "text", text: `Confirmation failed: ${valid.reason}` }] };
      }

      return routeTenant(env, authCtx, async (client) => {
        const res = await client.query<{ po_id: string }>(
          `UPDATE inv_purchase_orders SET status = 'cancelled', updated_at = NOW()
           WHERE org_id = $1 AND po_id = $2 AND status IN ('pending_approval', 'approved')
           RETURNING po_id`,
          [authCtx.orgId, po_id]
        );
        if (res.rowCount === 0) {
          return { isError: true, content: [{ type: "text", text: `PO '${po_id}' cannot be cancelled.` }] };
        }
        logAuditEvent(authCtx, "cancel_purchase_order", startedAt, "ok");
        return { content: [{ type: "text", text: `Cancelled PO ${po_id}.` }], structuredContent: { po_id, status: "cancelled" } };
      });
    }
  );

  server.registerTool(
    "get_inventory_kpis",
    {
      description:
        "Show the Stockroom Inventory KPI Dashboard widget with total stock value, low-stock alerts, open POs, monthly budget utilization, and active PO draft.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom-inv/inventory-kpi.html" } },
    },
    async () => {
      const stub = getUserStateStub(env, authCtx);
      const draft = await stub.getDraft();

      return routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        const [stockRes, poRes, pbRes] = await Promise.all([
          client.query<{ total_skus: number; low_stock_count: number; total_stock_value: string }>(
            `SELECT COUNT(*)::int AS total_skus,
                    COUNT(*) FILTER (WHERE stock_on_hand <= reorder_point)::int AS low_stock_count,
                    COALESCE(ROUND(SUM(stock_on_hand * unit_cost), 2), 0)::text AS total_stock_value
             FROM inv_products WHERE org_id = $1`,
            [authCtx.orgId]
          ),
          client.query<{ open_po_count: number; open_po_value: string }>(
            `SELECT COUNT(*)::int AS open_po_count,
                    COALESCE(ROUND(SUM(total_cost), 2), 0)::text AS open_po_value
             FROM inv_purchase_orders
             WHERE org_id = $1 AND status IN ('pending_approval', 'approved')`,
            [authCtx.orgId]
          ),
          client.query<{ monthly_budget_usd: string }>(
            `SELECT monthly_budget_usd::text FROM inv_playbook WHERE org_id = $1`,
            [authCtx.orgId]
          ),
        ]);

        const budget = Number(pbRes.rows[0]?.monthly_budget_usd ?? "15000");
        const openVal = Number(poRes.rows[0]?.open_po_value ?? "0");
        const budgetPct = budget > 0 ? Math.round((openVal / budget) * 100) : 0;

        const payload = {
          organizationName: authCtx.orgName,
          total_skus: stockRes.rows[0]?.total_skus ?? 0,
          low_stock_count: stockRes.rows[0]?.low_stock_count ?? 0,
          total_stock_value: stockRes.rows[0]?.total_stock_value ?? "0.00",
          open_po_count: poRes.rows[0]?.open_po_count ?? 0,
          open_po_value: poRes.rows[0]?.open_po_value ?? "0.00",
          monthly_budget_usd: budget,
          budget_used_percent: budgetPct,
          draft_po: draft
            ? { draft_id: draft.draft_id, item_count: draft.items.length, supplier_id: draft.supplier_id }
            : null,
        };
        return {
          content: [
            {
              type: "text",
              text: `Stockroom KPIs for ${authCtx.orgName}: $${payload.total_stock_value} stock value, ${payload.low_stock_count} low-stock SKUs, ${payload.open_po_count} open POs.`,
            },
          ],
          structuredContent: payload,
        };
      });
    }
  );

  // Extra 1: Per-user Durable Object PO Drafts
  server.registerTool(
    "add_to_po_draft",
    {
      description: "Build or update a multi-turn purchase order draft in the user's Durable Object.",
      inputSchema: z.object({
        supplier_id: z.string().min(1).optional(),
        notes: z.string().max(300).optional(),
        items: z
          .array(z.object({ product_id: z.string().min(1), quantity: z.number().int().min(1) }))
          .optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ supplier_id, notes, items }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;
      const stub = getUserStateStub(env, authCtx);
      const draft = await stub.addToDraft({ supplier_id, notes, items });
      return {
        content: [{ type: "text", text: `Updated PO draft ${draft.draft_id}:\n${JSON.stringify(draft, null, 2)}` }],
        structuredContent: draft as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "view_po_draft",
    {
      description: "View the signed-in user's current purchase order draft from their Durable Object.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const stub = getUserStateStub(env, authCtx);
      const draft = await stub.getDraft();
      return {
        content: [
          {
            type: "text",
            text: draft ? `Active PO draft:\n${JSON.stringify(draft, null, 2)}` : "No active PO draft.",
          },
        ],
        structuredContent: { draft },
      };
    }
  );

  server.registerTool(
    "clear_po_draft",
    {
      description: "Clear the signed-in user's active purchase order draft.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async () => {
      const stub = getUserStateStub(env, authCtx);
      const res = await stub.clearDraft();
      return {
        content: [{ type: "text", text: res.cleared ? "PO draft cleared." : "No active PO draft." }],
        structuredContent: res,
      };
    }
  );

  // Extra 2: Plain-tool fallback for Skills over MCP
  server.registerTool(
    "get_reorder_playbook",
    {
      description:
        "Fallback for clients without Skills over MCP: return the company's reorder and approval playbook.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const md = await renderInventoryPlaybookMarkdown(env, authCtx);
      return { content: [{ type: "text", text: md }] };
    }
  );

  // Widget UI Resources
  server.registerResource(
    "stock-table-widget",
    "ui://stockroom-inv/stock-table.html",
    { description: "Stock Table MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: stockTableHtml }] })
  );
  server.registerResource(
    "reorder-form-widget",
    "ui://stockroom-inv/reorder-form.html",
    { description: "Reorder Form MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: reorderFormHtml }] })
  );
  server.registerResource(
    "po-card-widget",
    "ui://stockroom-inv/po-card.html",
    { description: "Purchase Order Card MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: poCardHtml }] })
  );
  server.registerResource(
    "inventory-kpi-widget",
    "ui://stockroom-inv/inventory-kpi.html",
    { description: "Inventory KPI Dashboard MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: inventoryKpiHtml }] })
  );

  // Extra 3: Reference Resources & Starter Prompt
  server.registerResource(
    "inventory-catalog",
    "inventory://catalog",
    { description: "Company SKU catalog", mimeType: "application/json" },
    async (uri) => {
      const rows = await routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        return (
          await client.query(
            `SELECT product_id, sku, name, category, unit_cost::text, stock_on_hand, reorder_point
             FROM inv_products WHERE org_id = $1 ORDER BY sku ASC`,
            [authCtx.orgId]
          )
        ).rows;
      });
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(rows, null, 2) }] };
    }
  );

  server.registerResource(
    "inventory-suppliers",
    "inventory://suppliers",
    { description: "Company suppliers and terms", mimeType: "application/json" },
    async (uri) => {
      const rows = await routeTenant(env, authCtx, async (client) => {
        await ensureInventorySeeded(client, authCtx.orgId);
        return (
          await client.query(
            `SELECT supplier_id, name, contact_email, lead_time_days, terms_summary
             FROM inv_suppliers WHERE org_id = $1 ORDER BY name ASC`,
            [authCtx.orgId]
          )
        ).rows;
      });
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(rows, null, 2) }] };
    }
  );

  server.registerPrompt(
    "weekly_stock_check",
    { description: "Run a weekly stock check and propose reorders for low-stock SKUs." },
    async () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: "Run our weekly stockroom check: call get_inventory_kpis, list_inventory with low_stock_only=true, and check get_reorder_playbook before proposing reorders.",
          },
        },
      ],
    })
  );

  return server;
}

function unauthorizedChallenge(origin: string, message: string): Response {
  return withCors(
    Response.json(
      { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
      {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          "Access-Control-Expose-Headers": "WWW-Authenticate",
        },
      }
    )
  );
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const arr = new Uint8Array(digest);
  let binary = "";
  for (const byte of arr) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function handleProtectedMcp(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  getAuth: () => AppAuth,
  origin: string
): Promise<Response> {
  const authHeader = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) {
    return unauthorizedChallenge(origin, "missing authorization header");
  }
  const token = match[1].trim();

  if (token.split(".").length === 3) {
    const protectedHandler = requireMcpAuth(
      getAuth(),
      async (authedReq, claims) => {
        const userId = typeof claims.sub === "string" ? claims.sub : "";
        if (!userId) {
          return unauthorizedChallenge(origin, "token missing subject");
        }
        const claimedOrgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
        const tenant = await resolveTenantContext(env.AUTH_DB, userId, claimedOrgId);
        if (!tenant) {
          return withCors(
            Response.json(
              { error: "No active organization membership found for this account." },
              { status: 403 }
            )
          );
        }
        return withSpan("tool", "mcp.request", tenant, async () => {
          const mcpHandler = createMcpHandler(() => buildServer(env, tenant), {
            route: "/mcp",
            allowedOriginHostnames: "*",
          });
          return mcpHandler(authedReq, env, ctx);
        });
      },
      { resource: `${origin}/mcp` }
    );
    return withCors(await protectedHandler(request));
  }

  const hashed = await sha256Base64Url(token);
  const tokenRow = await env.AUTH_DB.prepare(
    `SELECT t.userId, t.expiresAt, t.revoked, t.referenceId, s.activeOrganizationId
     FROM oauthAccessToken t
     LEFT JOIN session s ON s.id = t.sessionId
     WHERE (t.token = ? OR t.token = ?)
     LIMIT 1`
  )
    .bind(hashed, token)
    .first<{
      userId: string | null;
      expiresAt: string;
      revoked: string | null;
      referenceId: string | null;
      activeOrganizationId: string | null;
    }>();

  if (!tokenRow || !tokenRow.userId || tokenRow.revoked) {
    return unauthorizedChallenge(origin, "invalid or revoked access token");
  }
  if (new Date(tokenRow.expiresAt).getTime() <= Date.now()) {
    return unauthorizedChallenge(origin, "access token expired");
  }

  const claimedOrgId = tokenRow.referenceId ?? tokenRow.activeOrganizationId ?? undefined;
  const tenant = await resolveTenantContext(env.AUTH_DB, tokenRow.userId, claimedOrgId);
  if (!tenant) {
    return withCors(
      Response.json(
        { error: "No active organization membership found for this account." },
        { status: 403 }
      )
    );
  }

  return withSpan("tool", "mcp.request", tenant, async () => {
    const mcpHandler = createMcpHandler(() => buildServer(env, tenant), {
      route: "/mcp",
      allowedOriginHostnames: "*",
    });
    return withCors(await mcpHandler(request, env, ctx));
  });
}

async function handleWorkerRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return withCors(new Response(null, { status: 204 }));
  }

  const url = new URL(request.url);
  const origin = url.origin;

  if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return withCors(
      Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [`${origin}/api/auth`],
        bearer_methods_supported: ["header"],
        scopes_supported: ["openid", "profile", "email", "offline_access"],
      })
    );
  }
  if (
    url.pathname === "/.well-known/oauth-authorization-server" ||
    url.pathname === "/.well-known/oauth-authorization-server/api/auth"
  ) {
    return withCors(await oauthProviderAuthServerMetadata(createAuth(env, origin))(request));
  }
  if (
    url.pathname === "/.well-known/openid-configuration" ||
    url.pathname === "/.well-known/openid-configuration/api/auth"
  ) {
    return withCors(await oauthProviderOpenIdConfigMetadata(createAuth(env, origin))(request));
  }
  if (url.pathname === "/login") {
    return new Response(renderLoginPage(url.search.slice(1)), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  if (url.pathname === "/consent") {
    return new Response(renderConsentPage(url.search.slice(1)), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  if (url.pathname === "/accept-invite") {
    return new Response(renderAcceptInvitePage(url.searchParams.get("id") ?? ""), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  if (url.pathname.startsWith("/api/auth")) {
    const res = await createAuth(env, origin).handler(request);
    if (
      url.pathname.startsWith("/api/auth/oauth2/token") ||
      url.pathname.startsWith("/api/auth/oauth2/register") ||
      url.pathname.startsWith("/api/auth/oauth2/revoke") ||
      url.pathname.startsWith("/api/auth/oauth2/introspect") ||
      url.pathname.startsWith("/api/auth/oauth2/userinfo") ||
      url.pathname.startsWith("/api/auth/jwks") ||
      url.pathname.startsWith("/api/auth/.well-known/")
    ) {
      return withCors(res);
    }
    return res;
  }
  if (url.pathname === "/health") {
    return withCors(Response.json(buildHealthPayload("learn-mcp-step-21")));
  }

  if (url.pathname === "/mcp") {
    return handleProtectedMcp(request, env, ctx, () => createAuth(env, origin), origin);
  }

  if (url.pathname === "/") {
    return withCors(
      Response.json({
        name: "Stockroom Inventory MCP App (Step 21 Capstone)",
        mcp: `${origin}/mcp`,
        health: `${origin}/health`,
      })
    );
  }

  return withCors(new Response("Not Found", { status: 404 }));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleWorkerRequest(request, env, ctx);
  },
};
