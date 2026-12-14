import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ProtocolError, ProtocolErrorCode, ResourceTemplate } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { z } from "zod";
import { ordersTableHtml, salesChartHtml, orderFormHtml, taskStatusHtml, kpiDashboardHtml, planUsageHtml } from "./widgets-generated";
import {
  CompanyBilling,
  createCheckoutSessionForOrg,
  enforcePlanAndConsumeToolCall,
  getActiveCompanyPlan,
  getCompanyBillingStub,
  getCompanyPlanSummary,
  handleStripeWebhook,
  isChatGptListingMode,
} from "./billing";
import { createAuth, type AppAuth } from "./auth";
import { ensureOrgSeeded } from "./db";
import { embedTexts, SIMILARITY_THRESHOLD, splitPolicyRules, toPgVector } from "./embed";
import { renderAcceptInvitePage, renderConsentPage, renderLoginPage } from "./pages";
import {
  assertAdmin,
  createTenantEnvelope,
  ForbiddenError,
  resolveTenantContext,
  tenantKey,
  type TenantContext,
} from "./tenant";
import { routeTenant } from "./tenant-router";
import { createTenantSkillsExtension } from "./skills";
import { UserState, enforceWriteRateLimit, getUserStateStub } from "./user-state";
import {
  CsvValidationError,
  IMPORT_BATCH_SIZE,
  parseImportCsv,
  processImportBatch,
  type ImportQueueMessage,
} from "./imports";
import { GenerateSalesReportWorkflow } from "./workflows";
import {
  cancelTaskForTenant,
  getTaskForTenant,
  updateTaskInputForTenant,
} from "./tasks";
import {
  processEventsBatch,
  registerCompanySubscriber,
  validateWebhookUrl,
  WebhookValidationError,
  type BusinessEventPayload,
  type EventQueueMessage,
} from "./events";
import {
  frameUntrustedText,
  logAuditEvent,
  mintConfirmationChallenge,
  verifyConfirmationChallenge,
} from "./security";
import { buildHealthPayload, withSpan } from "./observability";

export { UserState, CompanyBilling, GenerateSalesReportWorkflow };

class ToolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolValidationError";
  }
}

const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products_by_revenue",
  "top_customers_by_spend",
  "revenue_by_category",
  "revenue_by_city",
  "order_count_by_status",
  "average_order_value",
  "price_history_vs_current",
  "customers_with_multiple_orders",
  "recent_orders",
] as const;

const BusinessQuestionSchema = z.enum(BUSINESS_QUESTIONS);
type BusinessQuestion = z.infer<typeof BusinessQuestionSchema>;

const DESIGN_COMPARISONS = [
  "customer_city_anomaly",
  "multi_product_1nf_violation",
  "monthly_revenue_comparison",
] as const;

const DesignComparisonSchema = z.enum(DESIGN_COMPARISONS);

const OrderStatusSchema = z.enum([
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
]);

const DateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format");

export const QUESTION_SQL: Record<BusinessQuestion, { title: string; sql: string }> = {
  monthly_revenue: {
    title: "Monthly Revenue",
    sql: `SELECT TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS month,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue,
                 COUNT(DISTINCT o.order_id)::int AS order_count
          FROM orders o
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY DATE_TRUNC('month', o.order_date)
          ORDER BY month ASC`,
  },
  top_products_by_revenue: {
    title: "Top Products by Revenue",
    sql: `SELECT p.name AS product, c.name AS category,
                 SUM(oi.quantity)::int AS units_sold,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
          FROM order_items oi
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1
          GROUP BY p.product_id, p.name, c.name
          ORDER BY revenue DESC`,
  },
  top_customers_by_spend: {
    title: "Top Customers by Total Spend",
    sql: `SELECT cu.name AS customer, cu.city,
                 COUNT(DISTINCT o.order_id)::int AS orders_count,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2) AS total_spend
          FROM customers cu
          JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city
          ORDER BY total_spend DESC`,
  },
  revenue_by_category: {
    title: "Revenue by Product Category",
    sql: `SELECT c.name AS category,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue,
                 SUM(oi.quantity)::int AS total_units
          FROM order_items oi
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1
          GROUP BY c.category_id, c.name
          ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by Customer City",
    sql: `SELECT cu.city,
                 COUNT(DISTINCT o.order_id)::int AS orders_count,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
          FROM customers cu
          JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.city
          ORDER BY revenue DESC`,
  },
  order_count_by_status: {
    title: "Order Count by Status",
    sql: `SELECT status, COUNT(*)::int AS count
          FROM orders
          WHERE org_id = $1
          GROUP BY status
          ORDER BY count DESC`,
  },
  average_order_value: {
    title: "Average Order Value",
    sql: `SELECT COUNT(*)::int AS total_orders,
                 ROUND(AVG(order_total), 2) AS average_order_value
          FROM (
            SELECT o.order_id, SUM(oi.quantity * oi.unit_price) AS order_total
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            WHERE o.org_id = $1
            GROUP BY o.order_id
          ) sub`,
  },
  price_history_vs_current: {
    title: "Historical Sale Price vs. Current Catalog Price",
    sql: `SELECT o.order_id, o.order_date::text, p.name AS product,
                 oi.unit_price AS sold_unit_price,
                 p.current_price AS current_catalog_price
          FROM order_items oi
          JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = $1 AND oi.unit_price <> p.current_price
          ORDER BY o.order_date ASC`,
  },
  customers_with_multiple_orders: {
    title: "Customers with Multiple Orders",
    sql: `SELECT cu.name AS customer, cu.city, COUNT(o.order_id)::int AS order_count
          FROM customers cu
          JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city
          HAVING COUNT(o.order_id) > 1
          ORDER BY order_count DESC`,
  },
  recent_orders: {
    title: "Most Recent Orders",
    sql: `SELECT o.order_id, o.order_date::text, cu.name AS customer, o.status,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2) AS order_total
          FROM orders o
          JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY o.order_id, o.order_date, cu.name, o.status
          ORDER BY o.order_date DESC
          LIMIT 5`,
  },
};

interface CompanySettings {
  currency: string;
  fiscal_year_start: number;
  sales_threshold: string;
}

function encodeCursor(orderDate: string, orderId: string): string {
  return btoa(JSON.stringify({ order_date: orderDate, order_id: orderId }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeCursor(cursor: string): { order_date: string; order_id: string } {
  try {
    const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(atob(padded)) as { order_date?: unknown; order_id?: unknown };
    if (
      typeof parsed.order_date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(parsed.order_date) ||
      typeof parsed.order_id !== "string" ||
      parsed.order_id.length === 0
    ) {
      throw new Error("Invalid cursor fields");
    }
    return { order_date: parsed.order_date, order_id: parsed.order_id };
  } catch {
    throw new ToolValidationError("Invalid pagination cursor. Omit cursor to start from page 1.");
  }
}

async function fetchOrInitCompanySettings(
  env: Env,
  authCtx: TenantContext
): Promise<{ settings: CompanySettings; cacheHit: boolean }> {
  const cacheKey = tenantKey(authCtx, "settings");
  const cached = await env.TENANT_KV.get<CompanySettings>(cacheKey, "json");
  if (cached) {
    return { settings: cached, cacheHit: true };
  }

  const settings = await routeTenant(env, authCtx, async (client) => {
    await client.query(
      `INSERT INTO company_settings (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`,
      [authCtx.orgId]
    );
    const res = await client.query<{
      currency: string;
      fiscal_year_start: number;
      sales_threshold: string;
    }>(
      `SELECT currency, fiscal_year_start, sales_threshold::text
       FROM company_settings
       WHERE org_id = $1`,
      [authCtx.orgId]
    );
    return res.rows[0];
  });

  await env.TENANT_KV.put(cacheKey, JSON.stringify(settings), { expirationTtl: 300 });
  return { settings, cacheHit: false };
}

async function executeCreateOrder(
  env: Env,
  authCtx: TenantContext,
  input: {
    customer_id: string;
    order_date?: string;
    status?: z.infer<typeof OrderStatusSchema>;
    items: Array<{ product_id: string; quantity: number }>;
  }
) {
  const { customer_id, order_date, status = "confirmed", items } = input;
  const seenProducts = new Set<string>();
  for (const item of items) {
    if (seenProducts.has(item.product_id)) {
      throw new ToolValidationError(
        `Duplicate product_id '${item.product_id}' in items; combine quantities into one line.`
      );
    }
    seenProducts.add(item.product_id);
  }

  const effectiveDate = order_date ?? new Date().toISOString().slice(0, 10);

  const result = await routeTenant(
    env,
    authCtx,
    async (client) => {
      await ensureOrgSeeded(client, authCtx.orgId);

      const custRes = await client.query<{ customer_id: string; name: string }>(
        `SELECT customer_id, name FROM customers WHERE org_id = $1 AND customer_id = $2`,
        [authCtx.orgId, customer_id]
      );
      if (custRes.rowCount === 0) {
        throw new ToolValidationError("Not found: customer_id does not exist.");
      }

      const productIds = items.map((i) => i.product_id);
      const prodRes = await client.query<{
        product_id: string;
        name: string;
        current_price: string;
      }>(
        `SELECT product_id, name, current_price::text FROM products WHERE org_id = $1 AND product_id = ANY($2::text[])`,
        [authCtx.orgId, productIds]
      );

      const priceMap = new Map(
        prodRes.rows.map((p) => [p.product_id, { name: p.name, price: p.current_price }])
      );
      for (const item of items) {
        if (!priceMap.has(item.product_id)) {
          throw new ToolValidationError("Not found: product_id does not exist.");
        }
      }

      const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, $2, $3, $4::date, $5)`,
        [authCtx.orgId, orderId, customer_id, effectiveDate, status]
      );

      const createdItems: Array<{
        product_id: string;
        product_name: string;
        quantity: number;
        unit_price: string;
        line_total: string;
      }> = [];
      let orderTotal = 0;

      for (const item of items) {
        const prod = priceMap.get(item.product_id)!;
        const unitPriceNum = Number(prod.price);
        const lineTotal = unitPriceNum * item.quantity;
        orderTotal += lineTotal;

        await client.query(
          `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
           VALUES ($1, $2, $3, $4, $5)`,
          [authCtx.orgId, orderId, item.product_id, item.quantity, prod.price]
        );

        createdItems.push({
          product_id: item.product_id,
          product_name: prod.name,
          quantity: item.quantity,
          unit_price: unitPriceNum.toFixed(2),
          line_total: lineTotal.toFixed(2),
        });
      }

      // Transactional outbox: record order.created in the same Neon transaction
      const outboxEvents: BusinessEventPayload[] = [];
      const orderEvent: BusinessEventPayload = {
        eventId: crypto.randomUUID(),
        eventType: "order.created",
        orgId: authCtx.orgId,
        occurredAt: new Date().toISOString(),
        data: {
          order_id: orderId,
          order_total: orderTotal.toFixed(2),
          customer_name: custRes.rows[0].name,
        },
      };
      await client.query(
        `INSERT INTO event_outbox (org_id, event_id, event_type, payload_json, status)
         VALUES ($1, $2, $3, $4::jsonb, 'pending')`,
        [authCtx.orgId, orderEvent.eventId, orderEvent.eventType, JSON.stringify(orderEvent)]
      );
      outboxEvents.push(orderEvent);

      // Check monthly threshold in the same transaction
      const settingsRes = await client.query<{ sales_threshold: string }>(
        `SELECT sales_threshold::text FROM company_settings WHERE org_id = $1`,
        [authCtx.orgId]
      );
      const threshold = Number(settingsRes.rows[0]?.sales_threshold ?? 0);
      if (threshold > 0) {
        const monthRes = await client.query<{ month_total: string }>(
          `SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS month_total
           FROM orders o
           JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1
             AND TO_CHAR(o.order_date, 'YYYY-MM') = $2`,
          [authCtx.orgId, effectiveDate.slice(0, 7)]
        );
        const monthTotal = Number(monthRes.rows[0]?.month_total ?? 0);
        if (monthTotal >= threshold) {
          const thresholdEvent: BusinessEventPayload = {
            eventId: crypto.randomUUID(),
            eventType: "sales.threshold_reached",
            orgId: authCtx.orgId,
            occurredAt: new Date().toISOString(),
            data: {
              month: effectiveDate.slice(0, 7),
              month_total: monthTotal.toFixed(2),
              threshold,
            },
          };
          await client.query(
            `INSERT INTO event_outbox (org_id, event_id, event_type, payload_json, status)
             VALUES ($1, $2, $3, $4::jsonb, 'pending')`,
            [
              authCtx.orgId,
              thresholdEvent.eventId,
              thresholdEvent.eventType,
              JSON.stringify(thresholdEvent),
            ]
          );
          outboxEvents.push(thresholdEvent);
        }
      }

      return {
        summary: {
          order_id: orderId,
          customer_id,
          customer_name: custRes.rows[0].name,
          order_date: effectiveDate,
          status,
          items: createdItems,
          order_total: orderTotal.toFixed(2),
        },
        outboxEvents,
      };
    },
    { isolationLevel: "REPEATABLE READ" }
  );

  // Publish outbox events to the Queue after commit without blocking/failing order creation
  if (env.EVENTS_QUEUE && result.outboxEvents.length > 0) {
    try {
      await withSpan("queue", "events_queue.sendBatch", authCtx, () =>
        env.EVENTS_QUEUE.sendBatch(
          result.outboxEvents.map((ev) => ({
            body: createTenantEnvelope(authCtx, ev),
          }))
        )
      );
      await routeTenant(env, authCtx, async (client) => {
        await client.query(
          `UPDATE event_outbox SET status = 'published', published_at = NOW()
           WHERE org_id = $1 AND event_id = ANY($2::text[])`,
          [authCtx.orgId, result.outboxEvents.map((e) => e.eventId)]
        );
      });
    } catch (err) {
      console.error("Failed to enqueue outbox events (kept in event_outbox):", err);
    }
  }

  return result.summary;
}

export function buildServer(env: Env, authCtx: TenantContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-20",
    version: "1.0.0",
  });

  const rawRegisterTool = server.registerTool.bind(server);
  const BILLING_EXEMPT_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);
  server.registerTool = ((name: string, config: unknown, cb: (...args: unknown[]) => Promise<unknown>) => {
    return rawRegisterTool(name, config as never, (async (...args: unknown[]) => {
      if (!BILLING_EXEMPT_TOOLS.has(name)) {
        const check = await enforcePlanAndConsumeToolCall(env, authCtx);
        if (!check.allowed) {
          return check.errorResult;
        }
      }
      return cb(...args);
    }) as never);
  }) as typeof server.registerTool;

  createTenantSkillsExtension(env, authCtx).attach(server);

  server.registerTool(
    "describe_schema",
    {
      description:
        "Inspect the Neon Postgres database schema (tables, columns, and row-level security) for the signed-in company.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      return routeTenant(env, authCtx, async (client) => {
        const colsRes = await client.query<{
          table_schema: string;
          table_name: string;
          column_name: string;
          data_type: string;
          is_nullable: string;
        }>(
          `SELECT table_schema, table_name, column_name, data_type, is_nullable
           FROM information_schema.columns
           WHERE (table_schema = 'public' AND table_name IN ('customers','categories','products','orders','order_items','company_settings'))
              OR (table_schema = 'staging' AND table_name = 'flat_sales')
           ORDER BY table_schema, table_name, ordinal_position`
        );

        const tables: Record<string, Array<{ column: string; type: string; nullable: boolean }>> = {};
        for (const r of colsRes.rows) {
          const key = `${r.table_schema}.${r.table_name}`;
          tables[key] ??= [];
          tables[key].push({
            column: r.column_name,
            type: r.data_type,
            nullable: r.is_nullable === "YES",
          });
        }

        const lines = Object.entries(tables).map(
          ([tbl, cols]) =>
            `${tbl}: ${cols.map((c) => `${c.column} (${c.type}${c.nullable ? "" : " NOT NULL"})`).join(", ")}`
        );

        return {
          content: [{ type: "text", text: lines.join("\n\n") }],
          structuredContent: {
            organization: authCtx.orgName,
            tables,
            rlsEnabled: true,
          },
        };
      });
    }
  );

  server.registerTool(
    "list_orders",
    {
      description:
        "Show an interactive Orders Table widget for the signed-in company with optional filters (status, customer_id, product_id, date_from, date_to) and keyset cursor pagination. Use when the user asks to view, list, or browse orders.",
      inputSchema: z.object({
        status: OrderStatusSchema.optional().describe("Filter by order status"),
        customer_id: z.string().min(1).optional().describe("Filter by customer_id (e.g. cust-1)"),
        product_id: z.string().min(1).optional().describe("Filter to orders containing product_id"),
        date_from: DateStringSchema.optional().describe("Inclusive start date (YYYY-MM-DD)"),
        date_to: DateStringSchema.optional().describe("Inclusive end date (YYYY-MM-DD)"),
        limit: z.number().int().min(1).max(50).optional().describe("Page size (1-50, default 10)"),
        cursor: z.string().optional().describe("Opaque cursor returned by the previous page"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom/orders-table.html" } },
    },
    async ({ status, customer_id, product_id, date_from, date_to, limit = 10, cursor }) => {
      try {
        const decodedCursor = cursor ? decodeCursor(cursor) : null;

        return await routeTenant(env, authCtx, async (client) => {
          await ensureOrgSeeded(client, authCtx.orgId);

          const params: unknown[] = [authCtx.orgId];
          const whereParts: string[] = ["o.org_id = $1"];

          if (status) {
            params.push(status);
            whereParts.push(`o.status = $${params.length}`);
          }
          if (customer_id) {
            params.push(customer_id);
            whereParts.push(`o.customer_id = $${params.length}`);
          }
          if (date_from) {
            params.push(date_from);
            whereParts.push(`o.order_date >= $${params.length}::date`);
          }
          if (date_to) {
            params.push(date_to);
            whereParts.push(`o.order_date <= $${params.length}::date`);
          }
          if (product_id) {
            params.push(product_id);
            whereParts.push(
              `EXISTS (SELECT 1 FROM order_items oi_f WHERE oi_f.org_id = o.org_id AND oi_f.order_id = o.order_id AND oi_f.product_id = $${params.length})`
            );
          }
          if (decodedCursor) {
            params.push(decodedCursor.order_date, decodedCursor.order_id);
            const dateIdx = params.length - 1;
            const idIdx = params.length;
            whereParts.push(`(o.order_date, o.order_id) < ($${dateIdx}::date, $${idIdx})`);
          }

          params.push(limit + 1);
          const limitIdx = params.length;

          const sql = `
            SELECT o.order_id,
                   o.order_date::text AS order_date,
                   o.status,
                   o.customer_id,
                   cu.name AS customer_name,
                   COALESCE(SUM(oi.quantity), 0)::int AS total_units,
                   COALESCE(ROUND(SUM(oi.quantity * oi.unit_price), 2), 0)::text AS order_total
            FROM orders o
            JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
            LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            WHERE ${whereParts.join(" AND ")}
            GROUP BY o.order_id, o.order_date, o.status, o.customer_id, cu.name
            ORDER BY o.order_date DESC, o.order_id DESC
            LIMIT $${limitIdx}
          `;

          const res = await client.query<{
            order_id: string;
            order_date: string;
            status: string;
            customer_id: string;
            customer_name: string;
            total_units: number;
            order_total: string;
          }>(sql, params);

          const hasMore = res.rows.length > limit;
          const orders = hasMore ? res.rows.slice(0, limit) : res.rows;
          const last = orders[orders.length - 1];
          const nextCursor = hasMore && last ? encodeCursor(last.order_date, last.order_id) : null;
          const pageTotal = orders.reduce((sum, r) => sum + Number(r.order_total), 0).toFixed(2);

          return {
            content: [
              {
                type: "text",
                text: `Orders for ${authCtx.orgName} (showing ${orders.length}, page total $${pageTotal}, hasMore=${hasMore}):\n${JSON.stringify(orders, null, 2)}${nextCursor ? `\n\nNext cursor: ${nextCursor}` : ""}`,
              },
            ],
            structuredContent: {
              organizationName: authCtx.orgName,
              orders,
              nextCursor,
              hasMore,
              summary: {
                pageCount: orders.length,
                pageTotalValue: pageTotal,
              },
            },
          };
        });
      } catch (err) {
        if (err instanceof ToolValidationError) {
          return {
            isError: true,
            content: [{ type: "text", text: err.message }],
          };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "get_sales_summary",
    {
      description:
        "Show an interactive Sales Chart widget summarizing revenue by month, product, or customer for the signed-in company. Use when the user asks for charts, totals, or revenue breakdowns.",
      inputSchema: z.object({
        group_by: z.enum(["month", "product", "customer"]).describe("Dimension to aggregate by"),
        date_from: DateStringSchema.optional().describe("Inclusive start date (YYYY-MM-DD)"),
        date_to: DateStringSchema.optional().describe("Inclusive end date (YYYY-MM-DD)"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom/sales-chart.html" } },
    },
    async ({ group_by, date_from, date_to }) => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId);

        const params: unknown[] = [authCtx.orgId];
        const whereParts: string[] = ["o.org_id = $1"];
        if (date_from) {
          params.push(date_from);
          whereParts.push(`o.order_date >= $${params.length}::date`);
        }
        if (date_to) {
          params.push(date_to);
          whereParts.push(`o.order_date <= $${params.length}::date`);
        }
        const whereSql = whereParts.join(" AND ");

        let sql: string;
        if (group_by === "month") {
          sql = `SELECT TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS label,
                        COUNT(DISTINCT o.order_id)::int AS order_count,
                        SUM(oi.quantity)::int AS units_sold,
                        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
                 FROM orders o
                 JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                 WHERE ${whereSql}
                 GROUP BY DATE_TRUNC('month', o.order_date)
                 ORDER BY label ASC`;
        } else if (group_by === "product") {
          sql = `SELECT p.product_id AS id,
                        p.name AS label,
                        COUNT(DISTINCT o.order_id)::int AS order_count,
                        SUM(oi.quantity)::int AS units_sold,
                        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
                 FROM orders o
                 JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                 JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
                 WHERE ${whereSql}
                 GROUP BY p.product_id, p.name
                 ORDER BY SUM(oi.quantity * oi.unit_price) DESC`;
        } else {
          sql = `SELECT cu.customer_id AS id,
                        cu.name AS label,
                        cu.city,
                        COUNT(DISTINCT o.order_id)::int AS order_count,
                        SUM(oi.quantity)::int AS units_sold,
                        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
                 FROM orders o
                 JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
                 JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                 WHERE ${whereSql}
                 GROUP BY cu.customer_id, cu.name, cu.city
                 ORDER BY SUM(oi.quantity * oi.unit_price) DESC`;
        }

        const res = await client.query<{
          id?: string;
          label: string;
          city?: string;
          order_count: number;
          units_sold: number;
          revenue: string;
        }>(sql, params);

        const grandTotal = res.rows.reduce((sum, r) => sum + Number(r.revenue), 0).toFixed(2);

        return {
          content: [
            {
              type: "text",
              text: `Sales summary by ${group_by} for ${authCtx.orgName} (Grand Total: $${grandTotal}):\n${JSON.stringify(res.rows, null, 2)}`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            group_by,
            grand_total: grandTotal,
            rows: res.rows,
          },
        };
      });
    }
  );

  server.registerTool(
    "get_dashboard_kpis",
    {
      description:
        "Show an interactive Executive KPI Dashboard widget combining live Neon sales metrics (revenue, orders, AOV, target attainment, top product), pending/failed queue imports, the signed-in user's Durable Object draft order, and the latest Workflow report run. Use when the user asks for KPIs, executive overview, 'how did we do last quarter?', or 'pending imports and my draft order'.",
      inputSchema: z.object({
        period: z
          .enum(["month", "quarter", "year", "all"])
          .default("quarter")
          .describe("Time window for revenue and order KPIs"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom/kpi-dashboard.html" } },
    },
    async ({ period }) => {
      const stub = getUserStateStub(env, authCtx);
      const draft = await stub.getDraft();

      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId, env);

        let dateFilter = "";
        if (period === "month") {
          dateFilter = "AND o.order_date >= DATE_TRUNC('month', CURRENT_DATE)";
        } else if (period === "quarter") {
          dateFilter = "AND o.order_date >= DATE_TRUNC('quarter', CURRENT_DATE) - INTERVAL '3 months'";
        } else if (period === "year") {
          dateFilter = "AND o.order_date >= DATE_TRUNC('year', CURRENT_DATE)";
        }

        const kpiRes = await client.query<{
          order_count: number;
          revenue: string;
          aov: string;
        }>(
          `SELECT COUNT(DISTINCT o.order_id)::int AS order_count,
                  COALESCE(ROUND(SUM(oi.quantity * oi.unit_price), 2), 0)::text AS revenue,
                  COALESCE(ROUND(SUM(oi.quantity * oi.unit_price) / NULLIF(COUNT(DISTINCT o.order_id), 0), 2), 0)::text AS aov
           FROM orders o
           LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1 AND o.status != 'cancelled' ${dateFilter}`,
          [authCtx.orgId]
        );

        const topProdRes = await client.query<{ name: string; revenue: string }>(
          `SELECT p.name,
                  ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
           FROM orders o
           JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
           WHERE o.org_id = $1 AND o.status != 'cancelled' ${dateFilter}
           GROUP BY p.product_id, p.name
           ORDER BY SUM(oi.quantity * oi.unit_price) DESC
           LIMIT 1`,
          [authCtx.orgId]
        );

        const settingsRes = await client.query<{ currency: string; sales_threshold: string }>(
          `SELECT currency, sales_threshold::text FROM company_settings WHERE org_id = $1`,
          [authCtx.orgId]
        );
        const currency = settingsRes.rows[0]?.currency ?? "USD";
        const salesThreshold = Number(settingsRes.rows[0]?.sales_threshold ?? "10000");

        const importsRes = await client.query<{ pending_count: number; failed_count: number }>(
          `SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'processing'))::int AS pending_count,
                  COUNT(*) FILTER (WHERE status IN ('completed_with_errors', 'refused'))::int AS failed_count
           FROM imports
           WHERE org_id = $1`,
          [authCtx.orgId]
        );

        const reportRes = await client.query<{
          run_id: string;
          year: number;
          status: string;
          progress_percent: number;
        }>(
          `SELECT run_id, year, status, progress_percent
           FROM reports
           WHERE org_id = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [authCtx.orgId]
        );

        const revenueNum = Number(kpiRes.rows[0]?.revenue ?? "0");
        const attainment = salesThreshold > 0 ? Math.round((revenueNum / salesThreshold) * 100) : 0;

        const payload = {
          organizationName: authCtx.orgName,
          period,
          currency,
          revenue: kpiRes.rows[0]?.revenue ?? "0.00",
          order_count: kpiRes.rows[0]?.order_count ?? 0,
          average_order_value: kpiRes.rows[0]?.aov ?? "0.00",
          sales_threshold: salesThreshold,
          target_attainment_percent: attainment,
          top_product: topProdRes.rows[0] ?? null,
          pending_imports: importsRes.rows[0]?.pending_count ?? 0,
          failed_imports: importsRes.rows[0]?.failed_count ?? 0,
          draft_order: draft
            ? {
                draft_id: draft.draft_id,
                item_count: draft.items.length,
                status: draft.status,
              }
            : null,
          latest_report: reportRes.rows[0] ?? null,
        };

        return {
          content: [
            {
              type: "text",
              text: `Executive KPIs (${period}) for ${authCtx.orgName}: Revenue ${currency} $${payload.revenue}, ${payload.order_count} orders (AOV $${payload.average_order_value}), ${payload.target_attainment_percent}% of $${salesThreshold} target, ${payload.pending_imports} pending imports.`,
            },
          ],
          structuredContent: payload,
        };
      });
    }
  );

  server.registerTool(
    "get_sales_forecast",
    {
      description:
        "Show an interactive Sales Forecast chart widget projecting the next 1-12 months of revenue from historical Neon monthly sales for the signed-in company. Use when the user asks for a sales forecast, revenue projection, or next quarter outlook.",
      inputSchema: z.object({
        horizon_months: z
          .number()
          .int()
          .min(1)
          .max(12)
          .default(3)
          .describe("Number of future months to project (1-12)"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom/sales-chart.html" } },
    },
    async ({ horizon_months }) => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId, env);
        const histRes = await client.query<{
          label: string;
          order_count: number;
          units_sold: number;
          revenue: string;
        }>(
          `SELECT TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS label,
                  COUNT(DISTINCT o.order_id)::int AS order_count,
                  SUM(oi.quantity)::int AS units_sold,
                  ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
           FROM orders o
           JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1 AND o.status != 'cancelled'
           GROUP BY DATE_TRUNC('month', o.order_date)
           ORDER BY label ASC`,
          [authCtx.orgId]
        );

        const histRows = histRes.rows.map((r) => ({ ...r, is_forecast: false }));
        const recent = histRows.slice(-3);
        const avgRevenue =
          recent.length > 0
            ? recent.reduce((sum, r) => sum + Number(r.revenue), 0) / recent.length
            : 0;
        const avgOrders =
          recent.length > 0
            ? Math.round(recent.reduce((sum, r) => sum + r.order_count, 0) / recent.length)
            : 0;
        const avgUnits =
          recent.length > 0
            ? Math.round(recent.reduce((sum, r) => sum + r.units_sold, 0) / recent.length)
            : 0;

        const lastLabel = histRows.length > 0 ? histRows[histRows.length - 1].label : new Date().toISOString().slice(0, 7);
        const [startYearStr, startMonthStr] = lastLabel.split("-");
        let year = Number(startYearStr);
        let month = Number(startMonthStr);

        const forecastRows = [];
        for (let i = 1; i <= horizon_months; i++) {
          month += 1;
          if (month > 12) {
            month = 1;
            year += 1;
          }
          const projected = (avgRevenue * (1 + 0.03 * i)).toFixed(2);
          forecastRows.push({
            label: `${year}-${String(month).padStart(2, "0")}`,
            order_count: avgOrders,
            units_sold: avgUnits,
            revenue: projected,
            is_forecast: true,
          });
        }

        const grandTotal = histRows.reduce((s, r) => s + Number(r.revenue), 0).toFixed(2);
        const forecastTotal = forecastRows.reduce((s, r) => s + Number(r.revenue), 0).toFixed(2);

        return {
          content: [
            {
              type: "text",
              text: `Sales forecast for ${authCtx.orgName}: ${horizon_months}-month projected revenue $${forecastTotal} (historical $${grandTotal}).`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            group_by: "month",
            is_forecast: true,
            grand_total: grandTotal,
            forecast_total: forecastTotal,
            rows: [...histRows, ...forecastRows],
          },
        };
      });
    }
  );

  server.registerTool(
    "create_order",
    {
      description:
        "Create a new order and its line items in a single atomic transaction, copying each product's current catalog price into unit_price.",
      inputSchema: z.object({
        customer_id: z.string().min(1).describe("Existing customer_id for this company (e.g. cust-1)"),
        order_date: DateStringSchema.optional().describe("Order date YYYY-MM-DD (defaults to today)"),
        status: OrderStatusSchema.optional().describe("Order status (defaults to confirmed)"),
        items: z
          .array(
            z.object({
              product_id: z.string().min(1).describe("Existing product_id (e.g. prod-1)"),
              quantity: z.number().int().min(1).max(10000).describe("Positive integer quantity"),
            })
          )
          .min(1)
          .max(50)
          .describe("At least one product line item"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customer_id, order_date, status = "confirmed", items }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;

        const summary = await executeCreateOrder(env, authCtx, {
          customer_id,
          order_date,
          status,
          items,
        });
        return {
          content: [
            {
              type: "text",
              text: `Created order ${summary.order_id} for ${summary.customer_name} (Total: $${summary.order_total}):\n${JSON.stringify(summary, null, 2)}`,
            },
          ],
          structuredContent: summary,
        };
      } catch (err) {
        if (err instanceof ToolValidationError) {
          return {
            isError: true,
            content: [{ type: "text", text: err.message }],
          };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "add_to_draft",
    {
      description:
        "Build or update the signed-in user's draft order across multiple tool calls (stored in their UserState Durable Object with a 24-hour inactivity expiry).",
      inputSchema: z.object({
        customer_id: z.string().min(1).optional().describe("Customer ID (e.g. cust-1)"),
        order_date: DateStringSchema.optional().describe("Order date YYYY-MM-DD"),
        status: OrderStatusSchema.optional().describe("Order status (defaults to confirmed)"),
        items: z
          .array(
            z.object({
              product_id: z.string().min(1).describe("Product ID (e.g. prod-1)"),
              quantity: z.number().int().min(1).max(10000).describe("Positive integer quantity to add"),
            })
          )
          .min(1)
          .max(50)
          .optional()
          .describe("Line items to add to the draft (quantities add to existing lines)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customer_id, order_date, status, items }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;

      if (
        customer_id === undefined &&
        order_date === undefined &&
        status === undefined &&
        (!items || items.length === 0)
      ) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Provide at least one field to add to the draft: customer_id, order_date, status, or items.",
            },
          ],
        };
      }

      const stub = getUserStateStub(env, authCtx);
      const draft = await stub.addToDraft({ customer_id, order_date, status, items });
      return {
        content: [
          {
            type: "text",
            text: `Updated draft order ${draft.draft_id}:\n${JSON.stringify(draft, null, 2)}`,
          },
        ],
        structuredContent: draft as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "view_draft",
    {
      description: "View the signed-in user's current draft order from their UserState Durable Object.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const stub = getUserStateStub(env, authCtx);
      const draft = await stub.getDraft();
      if (!draft) {
        return {
          content: [{ type: "text", text: "No active draft order. Use add_to_draft to start one." }],
          structuredContent: { draft: null },
        };
      }
      return {
        content: [{ type: "text", text: `Current draft order:\n${JSON.stringify(draft, null, 2)}` }],
        structuredContent: { draft },
      };
    }
  );

  server.registerTool(
    "clear_draft",
    {
      description:
        "Discard the signed-in user's current draft order. Destructive: first call returns an elicitation / sealed confirmation_token; re-call with confirm_text='CLEAR' and confirmation_token.",
      inputSchema: z.object({
        confirm_text: z.string().max(100).optional().describe("Type CLEAR to confirm discarding the draft"),
        confirmation_token: z.string().max(2048).optional().describe("Sealed confirmation_token from step 1"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ confirm_text, confirmation_token }) => {
      const startedAt = Date.now();
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) {
        logAuditEvent(authCtx, "clear_draft", startedAt, "denied");
        return limited;
      }

      const secret = env.REQUEST_STATE_SECRET ?? env.BETTER_AUTH_SECRET ?? "dev-fallback-secret-at-least-32-bytes-long";
      if (!confirmation_token || !confirm_text) {
        logAuditEvent(authCtx, "clear_draft", startedAt, "ok");
        return await mintConfirmationChallenge(
          secret,
          authCtx,
          "clear_draft",
          {},
          "CLEAR",
          "Discard your active draft order"
        );
      }

      const check = await verifyConfirmationChallenge(
        secret,
        authCtx,
        "clear_draft",
        {},
        confirmation_token,
        confirm_text
      );
      if (!check.ok) {
        logAuditEvent(authCtx, "clear_draft", startedAt, "denied");
        return { isError: true, content: [{ type: "text", text: check.reason }] };
      }

      const stub = getUserStateStub(env, authCtx);
      const result = await stub.clearDraft();
      logAuditEvent(authCtx, "clear_draft", startedAt, "ok");
      return {
        content: [
          {
            type: "text",
            text: result.cleared ? "Draft order cleared." : "No active draft order to clear.",
          },
        ],
        structuredContent: result,
      };
    }
  );

  server.registerTool(
    "submit_draft",
    {
      description:
        "Validate the signed-in user's draft order, save it to Neon using create_order logic, and clear the draft only after the order is saved.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;

        const stub = getUserStateStub(env, authCtx);
        const draft = await stub.getDraft();
        if (!draft) {
          throw new ToolValidationError("No active draft order to submit. Use add_to_draft first.");
        }

        const alreadySubmitted = await stub.getSubmittedOrder(draft.draft_id);
        if (alreadySubmitted) {
          const parsed = JSON.parse(alreadySubmitted) as Record<string, unknown>;
          await stub.clearDraft();
          return {
            content: [
              {
                type: "text",
                text: `Draft ${draft.draft_id} was already submitted:\n${alreadySubmitted}`,
              },
            ],
            structuredContent: parsed,
          };
        }

        if (!draft.customer_id) {
          throw new ToolValidationError(
            "Draft order is missing customer_id. Call add_to_draft with customer_id before submitting."
          );
        }
        if (draft.items.length === 0) {
          throw new ToolValidationError(
            "Draft order has no items. Call add_to_draft with at least one item before submitting."
          );
        }

        const parsedStatus = OrderStatusSchema.safeParse(draft.status);
        const status = parsedStatus.success ? parsedStatus.data : "confirmed";

        const summary = await executeCreateOrder(env, authCtx, {
          customer_id: draft.customer_id,
          order_date: draft.order_date ?? undefined,
          status,
          items: draft.items,
        });

        await stub.markDraftSubmitted(draft.draft_id, JSON.stringify(summary, null, 2));
        await stub.clearDraft();

        return {
          content: [
            {
              type: "text",
              text: `Submitted draft ${draft.draft_id} as order ${summary.order_id} for ${summary.customer_name} (Total: $${summary.order_total}):\n${JSON.stringify(summary, null, 2)}`,
            },
          ],
          structuredContent: summary,
        };
      } catch (err) {
        if (err instanceof ToolValidationError) {
          return {
            isError: true,
            content: [{ type: "text", text: err.message }],
          };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "bulk_import_orders",
    {
      description:
        "Queue a CSV bulk order import (columns: customer_id,product_id,quantity[,order_date,status]) for background processing via Cloudflare Queues and return an import_id immediately.",
      inputSchema: z.object({
        csv: z
          .string()
          .min(10)
          .describe("CSV text with header customer_id,product_id,quantity[,order_date,status] (max 50,000 chars / 500 rows)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ csv }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;

        const rows = parseImportCsv(csv);
        const importId = crypto.randomUUID();

        await routeTenant(env, authCtx, async (client) => {
          await ensureOrgSeeded(client, authCtx.orgId);
          await client.query(
            `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
             VALUES ($1, $2, $3, 'queued', $4)`,
            [authCtx.orgId, importId, authCtx.userId, rows.length]
          );
        });

        const batches: Array<{ body: ImportQueueMessage }> = [];
        for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
          const slice = rows.slice(i, i + IMPORT_BATCH_SIZE);
          batches.push({
            body: createTenantEnvelope(authCtx, { importId, rows: slice }),
          });
        }

        await withSpan("queue", "order_imports_queue.sendBatch", authCtx, () =>
          env.ORDER_IMPORTS_QUEUE.sendBatch(batches)
        );

        const result = {
          import_id: importId,
          status: "queued",
          total_rows: rows.length,
          batches_queued: batches.length,
        };
        return {
          content: [
            {
              type: "text",
              text: `Queued bulk order import ${importId} (${rows.length} rows in ${batches.length} batch(es)). Call get_import_status with import_id="${importId}" to check progress.`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        if (err instanceof CsvValidationError || err instanceof ToolValidationError) {
          return {
            isError: true,
            content: [{ type: "text", text: err.message }],
          };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "get_import_status",
    {
      description:
        "Check the status of one of your company's bulk order imports started by you (rows done, rows failed with reasons, and whether it is finished).",
      inputSchema: z.object({
        import_id: z.string().min(1).describe("The import_id returned by bulk_import_orders"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ import_id }) => {
      const result = await routeTenant(env, authCtx, async (client) => {
        const impRes = await client.query<{
          import_id: string;
          status: string;
          total_rows: number;
          processed_rows: number;
          failed_rows: number;
          refused_reason: string | null;
        }>(
          `SELECT import_id, status, total_rows, processed_rows, failed_rows, refused_reason
           FROM imports
           WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
          [authCtx.orgId, import_id, authCtx.userId]
        );
        if (impRes.rowCount === 0) return null;

        const imp = impRes.rows[0];
        const failRes = await client.query<{ row_number: number; error_reason: string }>(
          `SELECT row_number, error_reason
           FROM import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
           ORDER BY row_number ASC
           LIMIT 20`,
          [authCtx.orgId, import_id]
        );

        const finished =
          imp.status === "completed" ||
          imp.status === "completed_with_errors" ||
          imp.status === "refused";

        return {
          import_id: imp.import_id,
          status: imp.status,
          finished,
          total_rows: imp.total_rows,
          processed_rows: imp.processed_rows,
          failed_rows: imp.failed_rows,
          refused_reason: imp.refused_reason,
          failed_row_samples: failRes.rows,
          truncated_failures: imp.failed_rows > failRes.rows.length,
        };
      });

      if (!result) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Import '${import_id}' was not found for your user in ${authCtx.orgName}.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Import ${result.import_id}: ${result.status} (${result.processed_rows}/${result.total_rows} inserted, ${result.failed_rows} failed):\n${JSON.stringify(result, null, 2)}`,
          },
        ],
        structuredContent: result,
      };
    }
  );

  server.registerTool(
    "start_sales_report",
    {
      description:
        "Start a durable GenerateSalesReportWorkflow for the given year. Returns a run_id immediately; check progress with get_report_status and publish with approve_report.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("Calendar year for the sales report (e.g. 2026)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ year }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;

      const runId = crypto.randomUUID();
      await routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId);
        await client.query(
          `INSERT INTO reports (org_id, run_id, user_id, year, status, current_step)
           VALUES ($1, $2, $3, $4, 'running', 'queued')`,
          [authCtx.orgId, runId, authCtx.userId, year]
        );
      });

      await withSpan("workflow", "generate_sales_report.create", authCtx, () =>
        env.GENERATE_SALES_REPORT.create({
          id: runId,
          params: createTenantEnvelope(authCtx, { year }),
        })
      );

      const result = { run_id: runId, year, status: "running" };
      return {
        content: [
          {
            type: "text",
            text: `Started sales report workflow ${runId} for ${year}. Call get_report_status with run_id="${runId}" to check progress.`,
          },
        ],
        structuredContent: result,
      };
    }
  );

  server.registerTool(
    "get_report_status",
    {
      description:
        "Check the status and summary of a sales report Workflow run owned by your company.",
      inputSchema: z.object({
        run_id: z.string().min(1).describe("The run_id returned by start_sales_report"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ run_id }) => {
      const report = await routeTenant(env, authCtx, async (client) => {
        const res = await client.query<{
          run_id: string;
          year: number;
          status: string;
          current_step: string;
          summary_json: Record<string, unknown> | null;
          approved_by: string | null;
          refused_reason: string | null;
        }>(
          `SELECT run_id, year, status, current_step, summary_json, approved_by, refused_reason
           FROM reports
           WHERE org_id = $1 AND run_id = $2`,
          [authCtx.orgId, run_id]
        );
        return res.rows[0] ?? null;
      });

      if (!report) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Report run '${run_id}' was not found for ${authCtx.orgName}.`,
            },
          ],
        };
      }

      let workflowStatus: string | undefined;
      let workflowError: string | undefined;
      try {
        const instance = await env.GENERATE_SALES_REPORT.get(run_id);
        const st = await instance.status();
        workflowStatus = st.status;
        if (st.error) {
          workflowError = st.error.message;
        }
      } catch {
        // Instance may not exist in unit tests that insert directly or when expired
      }

      const payload = {
        run_id: report.run_id,
        year: report.year,
        status: report.status,
        current_step: report.current_step,
        workflow_status: workflowStatus ?? report.status,
        error: workflowError ?? null,
        approved_by: report.approved_by,
        refused_reason: report.refused_reason,
        summary: report.summary_json,
      };

      return {
        content: [
          {
            type: "text",
            text: `Report ${report.run_id} (${report.year}): status=${report.status}, step=${report.current_step}\n${JSON.stringify(payload, null, 2)}`,
          },
        ],
        structuredContent: payload,
      };
    }
  );

  server.registerTool(
    "approve_report",
    {
      description:
        "Admin-only: send the approval event to a waiting GenerateSalesReportWorkflow run so it can publish the report.",
      inputSchema: z.object({
        run_id: z.string().min(1).describe("The run_id of the awaiting_approval report"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ run_id }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;
        assertAdmin(authCtx);

        const report = await routeTenant(env, authCtx, async (client) => {
          const res = await client.query<{ run_id: string; status: string }>(
            `SELECT run_id, status FROM reports WHERE org_id = $1 AND run_id = $2`,
            [authCtx.orgId, run_id]
          );
          return res.rows[0] ?? null;
        });

        if (!report) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Report run '${run_id}' was not found for ${authCtx.orgName}.`,
              },
            ],
          };
        }

        const instance = await env.GENERATE_SALES_REPORT.get(run_id);
        await instance.sendEvent({
          type: "report-approval",
          payload: { approverUserId: authCtx.userId },
        });

        return {
          content: [
            {
              type: "text",
              text: `Sent approval event for report ${run_id} by admin ${authCtx.userId}. Call get_report_status to confirm publication.`,
            },
          ],
          structuredContent: { run_id, approval_sent: true, approver_user_id: authCtx.userId },
        };
      } catch (err) {
        if (err instanceof ForbiddenError) {
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of ten fixed, parameterized sales questions from the normalized 3NF Neon Postgres tables, scoped to the signed-in company.",
      inputSchema: z.object({
        question: BusinessQuestionSchema.describe("Named business question to run"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ question }) => {
      const def = QUESTION_SQL[question];
      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId);
        const result = await client.query(def.sql, [authCtx.orgId]);
        return {
          content: [
            {
              type: "text",
              text: `${def.title} (${authCtx.orgName}):\n${JSON.stringify(result.rows, null, 2)}`,
            },
          ],
          structuredContent: {
            question,
            title: def.title,
            organizationName: authCtx.orgName,
            rows: result.rows,
          },
        };
      });
    }
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Compare staging.flat_sales against the 3NF normalized tables for the signed-in company to surface data anomalies.",
      inputSchema: z.object({
        comparison: DesignComparisonSchema.describe("Which design anomaly comparison to run"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ comparison }) => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId);

        if (comparison === "customer_city_anomaly") {
          const flat = await client.query(
            `SELECT customer_name, ARRAY_AGG(DISTINCT customer_city ORDER BY customer_city) AS flat_cities
             FROM staging.flat_sales
             WHERE org_id = $1
             GROUP BY customer_name
             HAVING COUNT(DISTINCT customer_city) > 1`,
            [authCtx.orgId]
          );
          const norm = await client.query(
            `SELECT name AS customer_name, city AS authoritative_city
             FROM customers
             WHERE org_id = $1 AND name = ANY($2::text[])`,
            [authCtx.orgId, flat.rows.map((r: { customer_name: string }) => r.customer_name)]
          );
          return {
            content: [
              {
                type: "text",
                text: `Customer city update anomaly in staging.flat_sales vs. 3NF customers:\nFlat conflicting cities: ${JSON.stringify(flat.rows)}\nNormalized 3NF: ${JSON.stringify(norm.rows)}`,
              },
            ],
            structuredContent: {
              comparison,
              flatAnomalies: flat.rows,
              normalizedRows: norm.rows,
            },
          };
        }

        if (comparison === "multi_product_1nf_violation") {
          const flat = await client.query(
            `SELECT DISTINCT order_ref, product_items
             FROM staging.flat_sales
             WHERE org_id = $1 AND product_items LIKE '%,%'
             ORDER BY order_ref`,
            [authCtx.orgId]
          );
          const norm = await client.query(
            `SELECT oi.order_id, COUNT(*)::int AS item_rows
             FROM order_items oi
             WHERE oi.org_id = $1
             GROUP BY oi.order_id
             HAVING COUNT(*) > 1
             ORDER BY oi.order_id`,
            [authCtx.orgId]
          );
          return {
            content: [
              {
                type: "text",
                text: `1NF violation (multiple products in one cell) in staging.flat_sales vs. atomic order_items rows:\nFlat: ${JSON.stringify(flat.rows)}\nNormalized: ${JSON.stringify(norm.rows)}`,
              },
            ],
            structuredContent: {
              comparison,
              flatMultiValueCells: flat.rows,
              normalizedAtomicCounts: norm.rows,
            },
          };
        }

        const flatRev = await client.query(
          `SELECT ROUND(SUM(unit_price * quantity), 2) AS total_revenue FROM staging.flat_sales WHERE org_id = $1`,
          [authCtx.orgId]
        );
        const normRev = await client.query(
          `SELECT ROUND(SUM(unit_price * quantity), 2) AS total_revenue FROM order_items WHERE org_id = $1`,
          [authCtx.orgId]
        );
        return {
          content: [
            {
              type: "text",
              text: `Revenue parity check — staging.flat_sales: ${flatRev.rows[0]?.total_revenue}, 3NF order_items: ${normRev.rows[0]?.total_revenue}`,
            },
          ],
          structuredContent: {
            comparison,
            flatRevenue: flatRev.rows[0]?.total_revenue,
            normalizedRevenue: normRev.rows[0]?.total_revenue,
          },
        };
      });
    }
  );

  server.registerTool(
    "list_my_companies",
    {
      description:
        "List all companies the signed-in user belongs to. To work in a different company, reconnect the MCP server and pick that company during consent.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const rows = await env.AUTH_DB.prepare(
        `SELECT o.name AS companyName, m.role AS role, COALESCE(t.tier, 'shared') AS tier, o.id AS orgId
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         LEFT JOIN tenants t ON t.org_id = o.id
         WHERE m.userId = ?
         ORDER BY m.createdAt ASC`
      )
        .bind(authCtx.userId)
        .all<{ companyName: string; role: string; tier: string; orgId: string }>();

      const companies = (rows.results ?? []).map((r) => ({
        name: r.companyName,
        role: r.role,
        tier: r.tier,
        isActive: r.orgId === authCtx.orgId,
      }));

      return {
        content: [
          {
            type: "text",
            text: `Active company: ${authCtx.orgName} (role: ${authCtx.role}).\nYour companies:\n${JSON.stringify(companies, null, 2)}\n\nNote: Each connection is bound to one company by its verified token. To work in another company, reconnect this MCP server and select it on the consent screen.`,
          },
        ],
        structuredContent: {
          activeCompany: authCtx.orgName,
          companies,
        },
      };
    }
  );

  server.registerTool(
    "get_company_settings",
    {
      description:
        "Get the signed-in company's settings (currency, fiscal year start month, sales threshold), cached in Workers KV under a tenant-scoped key.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const { settings, cacheHit } = await fetchOrInitCompanySettings(env, authCtx);
      return {
        content: [
          {
            type: "text",
            text: `Settings for ${authCtx.orgName} (cacheHit=${cacheHit}):\n${JSON.stringify(settings, null, 2)}`,
          },
        ],
        structuredContent: {
          organizationName: authCtx.orgName,
          cacheHit,
          settings,
        },
      };
    }
  );

  server.registerTool(
    "update_company_settings",
    {
      description:
        "Admin-only: update the signed-in company's currency, fiscal year start month (1-12), or sales threshold, and invalidate its KV cache.",
      inputSchema: z.object({
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code (e.g. PKR, USD)")
          .optional(),
        fiscal_year_start: z.number().int().min(1).max(12).optional(),
        sales_threshold: z.number().min(0).max(100000000).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ currency, fiscal_year_start, sales_threshold }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;
        assertAdmin(authCtx);
        if (currency === undefined && fiscal_year_start === undefined && sales_threshold === undefined) {
          throw new ToolValidationError(
            "Provide at least one setting to update: currency, fiscal_year_start, or sales_threshold."
          );
        }

        const updated = await routeTenant(env, authCtx, async (client) => {
          await client.query(
            `INSERT INTO company_settings (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`,
            [authCtx.orgId]
          );
          const res = await client.query<CompanySettings>(
            `UPDATE company_settings
             SET currency = COALESCE($2, currency),
                 fiscal_year_start = COALESCE($3, fiscal_year_start),
                 sales_threshold = COALESCE($4, sales_threshold),
                 updated_at = NOW()
             WHERE org_id = $1
             RETURNING currency, fiscal_year_start, sales_threshold::text`,
            [
              authCtx.orgId,
              currency ?? null,
              fiscal_year_start ?? null,
              sales_threshold ?? null,
            ]
          );
          return res.rows[0];
        });

        await env.TENANT_KV.delete(tenantKey(authCtx, "settings"));

        return {
          content: [
            {
              type: "text",
              text: `Updated settings for ${authCtx.orgName}:\n${JSON.stringify(updated, null, 2)}`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            settings: updated,
          },
        };
      } catch (err) {
        if (err instanceof ForbiddenError || err instanceof ToolValidationError) {
          return {
            isError: true,
            content: [{ type: "text", text: err.message }],
          };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "invite_member",
    {
      description:
        "Admin-only: invite a colleague by email to join the signed-in company with role 'member' or 'admin'.",
      inputSchema: z.object({
        email: z.string().email().describe("Invitee work email"),
        role: z.enum(["member", "admin"]).default("member").describe("Role to grant on acceptance"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ email, role }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;
        assertAdmin(authCtx);
        const normalizedEmail = email.trim().toLowerCase();
        const invitationId = crypto.randomUUID();
        const now = Date.now();
        const expiresAt = now + 7 * 24 * 60 * 60 * 1000;

        await env.AUTH_DB.prepare(
          `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId, createdAt)
           VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
        )
          .bind(invitationId, authCtx.orgId, normalizedEmail, role, expiresAt, authCtx.userId, now)
          .run();

        return {
          content: [
            {
              type: "text",
              text: `Created invitation ${invitationId} for ${normalizedEmail} (role: ${role}) in ${authCtx.orgName}. Share /accept-invite?id=${invitationId} with them (no email is sent automatically; their signed-in email must match).`,
            },
          ],
          structuredContent: {
            invitationId,
            email: normalizedEmail,
            role,
            organizationName: authCtx.orgName,
            acceptPath: `/accept-invite?id=${invitationId}`,
          },
        };
      } catch (err) {
        if (err instanceof ForbiddenError) {
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "remove_member",
    {
      description:
        "Admin-only: remove a member from the signed-in company by email. Destructive: first call returns an elicitation / sealed confirmation_token; re-call with confirm_text=<email> and confirmation_token.",
      inputSchema: z.object({
        email: z.string().email().max(254).describe("Work email of the member to remove"),
        confirm_text: z.string().max(254).optional().describe("Target member email to confirm removal"),
        confirmation_token: z.string().max(2048).optional().describe("Sealed confirmation_token from step 1"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ email, confirm_text, confirmation_token }) => {
      const startedAt = Date.now();
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) {
          logAuditEvent(authCtx, "remove_member", startedAt, "denied");
          return limited;
        }
        assertAdmin(authCtx);
        const normalizedEmail = email.trim().toLowerCase();

        const secret = env.REQUEST_STATE_SECRET ?? env.BETTER_AUTH_SECRET ?? "dev-fallback-secret-at-least-32-bytes-long";
        if (!confirmation_token || !confirm_text) {
          logAuditEvent(authCtx, "remove_member", startedAt, "ok");
          return await mintConfirmationChallenge(
            secret,
            authCtx,
            "remove_member",
            { email: normalizedEmail },
            normalizedEmail,
            `Remove member ${normalizedEmail} from ${authCtx.orgName}`
          );
        }

        const check = await verifyConfirmationChallenge(
          secret,
          authCtx,
          "remove_member",
          { email: normalizedEmail },
          confirmation_token,
          confirm_text
        );
        if (!check.ok) {
          logAuditEvent(authCtx, "remove_member", startedAt, "denied");
          return { isError: true, content: [{ type: "text", text: check.reason }] };
        }

        const target = await env.AUTH_DB.prepare(
          `SELECT m.id AS memberId, m.userId AS userId
           FROM member m
           JOIN user u ON u.id = m.userId
           WHERE m.organizationId = ? AND LOWER(u.email) = ?
           LIMIT 1`
        )
          .bind(authCtx.orgId, normalizedEmail)
          .first<{ memberId: string; userId: string }>();

        if (!target) {
          throw new ToolValidationError("Not found: member does not exist.");
        }
        if (target.userId === authCtx.userId) {
          throw new ToolValidationError("Cannot remove yourself from your active company.");
        }

        await env.AUTH_DB.prepare(
          `DELETE FROM member WHERE id = ? AND organizationId = ?`
        )
          .bind(target.memberId, authCtx.orgId)
          .run();

        return {
          content: [
            {
              type: "text",
              text: `Removed ${normalizedEmail} from ${authCtx.orgName}. Their next MCP request will be denied.`,
            },
          ],
          structuredContent: {
            removedEmail: normalizedEmail,
            organizationName: authCtx.orgName,
          },
        };
      } catch (err) {
        if (err instanceof ForbiddenError || err instanceof ToolValidationError) {
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
        throw err;
      }
    }
  );

  server.registerResource(
    "company-settings",
    "stockroom://company/settings",
    {
      description: "Current settings for the signed-in company",
      mimeType: "application/json",
    },
    async (uri) => {
      const { settings } = await fetchOrInitCompanySettings(env, authCtx);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ organization: authCtx.orgName, settings }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "order-detail",
    new ResourceTemplate("stockroom://orders/{orderId}", { list: undefined }),
    {
      description: "Single order and line items scoped strictly to the signed-in company",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const orderId = String(variables.orderId ?? "");
      const data = await routeTenant(env, authCtx, async (client) => {
        const orderRes = await client.query<{
          order_id: string;
          customer_id: string;
          order_date: string;
          status: string;
        }>(
          `SELECT order_id, customer_id, order_date::text AS order_date, status
           FROM orders
           WHERE org_id = $1 AND order_id = $2`,
          [authCtx.orgId, orderId]
        );
        if (orderRes.rowCount === 0) {
          throw new ToolValidationError("Not found: order does not exist.");
        }
        const itemsRes = await client.query<{
          product_id: string;
          quantity: number;
          unit_price: string;
        }>(
          `SELECT product_id, quantity, unit_price::text
           FROM order_items
           WHERE org_id = $1 AND order_id = $2
           ORDER BY product_id`,
          [authCtx.orgId, orderId]
        );
        return { order: orderRes.rows[0], items: itemsRes.rows };
      });

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "sales_review",
    {
      description: "Prepare a multi-tenant sales review for the signed-in company",
      argsSchema: {
        focus: z.string().optional().describe("Optional focus area (e.g. top_products, overdue)"),
      },
    },
    async ({ focus }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Review sales performance for ${authCtx.orgName}. Call get_sales_summary and list_orders${focus ? ` with emphasis on ${focus}` : ""}.`,
          },
        },
      ],
    })
  );

  server.registerTool(
    "search_sales_policy",
    {
      description:
        "Search the signed-in company's sales policy documents by meaning. Always cite document_id and line for every rule used. If abstained=true, tell the user plainly that the policies do not cover this question.",
      inputSchema: z.object({
        question: z.string().min(3).max(500).describe("Policy question in the user's own words"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ question }) => {
      const [qVec] = await embedTexts(env, [question]);
      const vecStr = toPgVector(qVec);

      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId, env);
        const res = await client.query<{
          document_id: string;
          line: number;
          content: string;
          similarity: number;
        }>(
          `SELECT document_id, line, content, (1 - (embedding <=> $2::vector))::float AS similarity
           FROM policy_passages
           WHERE org_id = $1
           ORDER BY embedding <=> $2::vector ASC
           LIMIT 3`,
          [authCtx.orgId, vecStr]
        );

        const matches = res.rows.filter((r) => r.similarity >= SIMILARITY_THRESHOLD);
        if (matches.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: `No policy passage for ${authCtx.orgName} met the similarity threshold (${SIMILARITY_THRESHOLD}). Inform the user plainly that the company's policies do not cover this question.`,
              },
            ],
            structuredContent: {
              organizationName: authCtx.orgName,
              abstained: true,
              threshold: SIMILARITY_THRESHOLD,
              passages: [],
            },
          };
        }

        const formatted = matches
          .map((m) => `[${m.document_id}:${m.line}] (sim=${m.similarity.toFixed(3)}) ${m.content}`)
          .join("\n");

        return {
          content: [
            {
              type: "text",
              text: `Policy passages for ${authCtx.orgName} (cite document_id and line):\n${formatted}`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            abstained: false,
            threshold: SIMILARITY_THRESHOLD,
            passages: matches,
          },
        };
      });
    }
  );

  server.registerTool(
    "find_products",
    {
      description:
        "Find products in the signed-in company's catalog by meaning from their descriptions. Cite product_id and name.",
      inputSchema: z.object({
        query: z.string().min(2).max(300).describe("What the user is looking for in plain words"),
        limit: z.number().int().min(1).max(10).optional().describe("Max products to return (default 3)"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ query, limit = 3 }) => {
      const [qVec] = await embedTexts(env, [query]);
      const vecStr = toPgVector(qVec);

      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId, env);
        const res = await client.query<{
          product_id: string;
          name: string;
          description: string | null;
          current_price: string;
          similarity: number;
        }>(
          `SELECT product_id, name, description, current_price::text,
                  (1 - (description_embedding <=> $2::vector))::float AS similarity
           FROM products
           WHERE org_id = $1 AND description_embedding IS NOT NULL
           ORDER BY description_embedding <=> $2::vector ASC
           LIMIT $3`,
          [authCtx.orgId, vecStr, limit]
        );

        return {
          content: [
            {
              type: "text",
              text: `Matching products for ${authCtx.orgName}:\n${JSON.stringify(res.rows, null, 2)}`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            products: res.rows,
          },
        };
      });
    }
  );

  server.registerTool(
    "add_policy_document",
    {
      description:
        "Admin-only: split a sales policy document into one passage per rule, embed each rule, and replace the previous version of that document in one transaction.",
      inputSchema: z.object({
        document_id: z.string().min(2).max(100).describe("Document identifier (e.g. shipping.md)"),
        title: z.string().min(2).max(150).describe("Human-readable document title"),
        content: z.string().min(5).max(10000).describe("Policy text with one rule per line"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ document_id, title, content }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;
        assertAdmin(authCtx);
        const rules = splitPolicyRules(content);
        if (rules.length === 0) {
          throw new ToolValidationError("Document must contain at least one non-empty rule line.");
        }
        if (rules.length > 100) {
          throw new ToolValidationError("Document too large: maximum 100 rule lines per document.");
        }

        const vectors = await embedTexts(
          env,
          rules.map((r) => r.content)
        );

        await routeTenant(env, authCtx, async (client) => {
          await client.query(
            `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
             VALUES ($1, $2, $3, NOW())
             ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()`,
            [authCtx.orgId, document_id, title]
          );
          await client.query(
            `DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`,
            [authCtx.orgId, document_id]
          );
          for (let i = 0; i < rules.length; i++) {
            await client.query(
              `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
               VALUES ($1, $2, $3, $4, $5::vector)`,
              [authCtx.orgId, document_id, rules[i].line, rules[i].content, toPgVector(vectors[i])]
            );
          }
        });

        return {
          content: [
            {
              type: "text",
              text: `Saved policy document '${document_id}' (${rules.length} rules embedded) for ${authCtx.orgName}.`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            document_id,
            title,
            ruleCount: rules.length,
          },
        };
      } catch (err) {
        if (err instanceof ForbiddenError || err instanceof ToolValidationError) {
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "open_order_form",
    {
      description:
        "Open an interactive Order Entry Form widget pre-populated with the signed-in company's customers and products so the user can place a new order in chat.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom/order-form.html" } },
    },
    async () => {
      return routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId, env);
        const custRes = await client.query<{ customer_id: string; name: string; city: string }>(
          `SELECT customer_id, name, city FROM customers WHERE org_id = $1 ORDER BY name ASC`,
          [authCtx.orgId]
        );
        const prodRes = await client.query<{
          product_id: string;
          name: string;
          current_price: string;
        }>(
          `SELECT product_id, name, current_price::text FROM products WHERE org_id = $1 ORDER BY name ASC`,
          [authCtx.orgId]
        );
        return {
          content: [
            {
              type: "text",
              text: `Order form ready for ${authCtx.orgName} (${custRes.rows.length} customers, ${prodRes.rows.length} products).`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            customers: custRes.rows,
            products: prodRes.rows,
          },
        };
      });
    }
  );

  server.registerResource(
    "orders-table-widget",
    "ui://stockroom/orders-table.html",
    { description: "Interactive Orders Table MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }],
    })
  );

  server.registerResource(
    "sales-chart-widget",
    "ui://stockroom/sales-chart.html",
    { description: "Interactive Sales Chart MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: salesChartHtml }],
    })
  );

  server.registerResource(
    "order-form-widget",
    "ui://stockroom/order-form.html",
    { description: "Interactive Order Entry Form MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: orderFormHtml }],
    })
  );

  server.registerResource(
    "kpi-dashboard-widget",
    "ui://stockroom/kpi-dashboard.html",
    { description: "Interactive Executive KPI Dashboard MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: kpiDashboardHtml }],
    })
  );

  server.registerResource(
    "plan-usage-widget",
    "ui://stockroom/plan-usage.html",
    { description: "Interactive Plan & Usage MCP App", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: planUsageHtml }],
    })
  );

  server.registerTool(
    "get_my_plan",
    {
      description:
        "Show the signed-in company's current subscription plan, monthly tool & report usage, and (outside ChatGPT listing mode) an external Stripe upgrade link.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: "ui://stockroom/plan-usage.html" } },
    },
    async () => {
      const summary = await getCompanyPlanSummary(env, authCtx);
      const upgradeText = summary.upgrade_url ? ` Upgrade outside chat: ${summary.upgrade_url}` : "";
      return {
        content: [
          {
            type: "text",
            text: `Company ${summary.organizationName} is on ${summary.display_name} (${summary.status}). Usage for ${summary.period}: ${summary.tool_calls_used}/${summary.monthly_tool_limit} tool calls, ${summary.report_runs_used}/${summary.monthly_report_limit} report runs.${upgradeText}`,
          },
        ],
        structuredContent: summary as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "upgrade_plan",
    {
      description:
        "Owner/admin-only: start a Stripe Checkout session outside the chat via URL-mode elicitation to upgrade the signed-in company's plan to Pro or Team.",
      inputSchema: z.object({
        plan: z.enum(["pro", "team"]).default("pro").describe("Target subscription plan"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ plan }) => {
      const startedAt = Date.now();
      try {
        assertAdmin(authCtx);
      } catch (err) {
        logAuditEvent(authCtx, "upgrade_plan", startedAt, "denied");
        if (err instanceof ForbiddenError) {
          return {
            isError: true,
            content: [{ type: "text", text: `Refused: ${err.message}` }],
          };
        }
        throw err;
      }

      if (isChatGptListingMode(env)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "In-chat upgrade links and checkout promotions are disabled in ChatGPT listing mode.",
            },
          ],
        };
      }

      const origin = env.BETTER_AUTH_URL ?? "https://learn-mcp-step-20.hashmi-ali2288.workers.dev";
      const session = await createCheckoutSessionForOrg(env, authCtx, plan, origin);
      logAuditEvent(authCtx, "upgrade_plan", startedAt, "ok");

      return {
        content: [
          {
            type: "text",
            text: `To upgrade ${authCtx.orgName} to ${plan.toUpperCase()}, complete payment on Stripe Checkout outside the chat: ${session.checkout_url}`,
          },
        ],
        structuredContent: {
          status: "input_required",
          session_id: session.session_id,
          target_plan: session.target_plan,
          checkout_url: session.checkout_url,
          elicitation: {
            mode: "url",
            elicitationId: session.session_id,
            url: session.checkout_url,
            message: `Open Stripe Checkout to upgrade ${authCtx.orgName} to the ${plan.toUpperCase()} plan.`,
          },
        },
      };
    }
  );

  server.registerTool(
    "update_company_playbook",
    {
      description:
        "Admin-only: update the signed-in company's playbook data (sales target, product terms, sign-off steps), stored as plain data with tight length limits.",
      inputSchema: z.object({
        sales_target: z.string().min(3).max(300).optional().describe("Sales target summary (max 300 chars)"),
        product_terms: z.string().min(3).max(300).optional().describe("Product terms summary (max 300 chars)"),
        signoff_steps: z.string().min(3).max(300).optional().describe("Sign-off steps summary (max 300 chars)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ sales_target, product_terms, signoff_steps }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;
        assertAdmin(authCtx);
        if (sales_target === undefined && product_terms === undefined && signoff_steps === undefined) {
          throw new ToolValidationError(
            "Provide at least one playbook field: sales_target, product_terms, or signoff_steps."
          );
        }

        const updated = await routeTenant(env, authCtx, async (client) => {
          await client.query(
            `INSERT INTO company_playbooks (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`,
            [authCtx.orgId]
          );
          const res = await client.query<{
            sales_target: string;
            product_terms: string;
            signoff_steps: string;
          }>(
            `UPDATE company_playbooks
             SET sales_target = COALESCE($2, sales_target),
                 product_terms = COALESCE($3, product_terms),
                 signoff_steps = COALESCE($4, signoff_steps),
                 updated_at = NOW()
             WHERE org_id = $1
             RETURNING sales_target, product_terms, signoff_steps`,
            [authCtx.orgId, sales_target ?? null, product_terms ?? null, signoff_steps ?? null]
          );
          return res.rows[0];
        });

        return {
          content: [
            {
              type: "text",
              text: `Updated company playbook for ${authCtx.orgName}. Clients will see the updated digest and re-prompt for approval on next skill load.`,
            },
          ],
          structuredContent: {
            organizationName: authCtx.orgName,
            playbook: updated,
          },
        };
      } catch (err) {
        if (err instanceof ForbiddenError || err instanceof ToolValidationError) {
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
        throw err;
      }
    }
  );

  server.server.registerCapabilities({
    experimental: {
      "io.modelcontextprotocol/tasks": {
        list: {},
        cancel: {},
        requests: { tools: { call: {} } },
      },
      "io.modelcontextprotocol/events": {
        subscribe: {},
        poll: {},
        webhook: {},
      },
    },
  });

  server.registerTool(
    "subscribe_events",
    {
      description:
        "Subscribe the signed-in user to Stockroom business events (order.created, sales.threshold_reached, or *) via poll, push, or HTTPS webhook.",
      inputSchema: z.object({
        event_type: z
          .enum(["order.created", "sales.threshold_reached", "*"])
          .default("*")
          .describe("Event type to subscribe to"),
        delivery_mode: z
          .enum(["poll", "push", "webhook"])
          .default("poll")
          .describe("Delivery mechanism (poll, push, or webhook)"),
        webhook_url: z
          .string()
          .optional()
          .describe("HTTPS webhook URL (required when delivery_mode is 'webhook'; private/local addresses blocked)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ event_type, delivery_mode, webhook_url }) => {
      try {
        const limited = await enforceWriteRateLimit(env, authCtx);
        if (limited) return limited;

        let validatedUrl: string | null = null;
        if (delivery_mode === "webhook") {
          if (!webhook_url) {
            throw new WebhookValidationError("webhook_url is required when delivery_mode is 'webhook'.");
          }
          validatedUrl = validateWebhookUrl(webhook_url);
        }

        const stub = getUserStateStub(env, authCtx);
        const subscription = await stub.subscribeEvent({
          eventType: event_type,
          deliveryMode: delivery_mode,
          webhookUrl: validatedUrl,
        });
        await registerCompanySubscriber(env, authCtx);

        return {
          content: [
            {
              type: "text",
              text: `Subscribed to '${event_type}' (${delivery_mode}) in ${authCtx.orgName}. Subscription ID: ${subscription.id}`,
            },
          ],
          structuredContent: subscription as unknown as Record<string, unknown>,
        };
      } catch (err) {
        if (err instanceof WebhookValidationError) {
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
        throw err;
      }
    }
  );

  server.registerTool(
    "list_recent_events",
    {
      description:
        "Fallback tool for clients without MCP Events support: list recent deduplicated business events (order.created, sales.threshold_reached) for your company.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum number of events to return"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ limit }) => {
      const stub = getUserStateStub(env, authCtx);
      const delivered = await stub.listRecentEvents(limit);

      const outbox = await routeTenant(env, authCtx, async (client) => {
        const res = await client.query<{
          event_id: string;
          event_type: string;
          payload_json: Record<string, unknown>;
        }>(
          `SELECT event_id, event_type, payload_json
           FROM event_outbox
           WHERE org_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [authCtx.orgId, limit]
        );
        return res.rows;
      });

      const seen = new Set<string>();
      const events: Array<Record<string, unknown>> = [];
      for (const d of delivered) {
        if (!seen.has(d.event_id)) {
          seen.add(d.event_id);
          events.push(JSON.parse(d.payload_json) as Record<string, unknown>);
        }
      }
      for (const o of outbox) {
        if (!seen.has(o.event_id)) {
          seen.add(o.event_id);
          events.push(o.payload_json);
        }
      }

      const recentSlice = events.slice(0, limit);
      return {
        content: [
          {
            type: "text",
            text:
              recentSlice.length === 0
                ? "No recent events for your company."
                : frameUntrustedText(
                    "recent_events",
                    JSON.stringify(recentSlice, null, 2)
                  ),
          },
        ],
        structuredContent: { events: recentSlice },
      };
    }
  );

  const registerExtensionMethod = server.server.setRequestHandler.bind(server.server) as unknown as (
    method: string,
    schemas: { params: z.ZodTypeAny },
    handler: (params: Record<string, unknown>) => Promise<Record<string, unknown>>
  ) => void;

  registerExtensionMethod(
    "events/subscribe",
    {
      params: z.object({
        eventType: z.enum(["order.created", "sales.threshold_reached", "*"]).default("*"),
        deliveryMode: z.enum(["poll", "push", "webhook"]).default("poll"),
        webhookUrl: z.string().optional(),
      }),
    },
    async (params) => {
      const eventType = String(params.eventType ?? "*");
      const deliveryMode = String(params.deliveryMode ?? "poll");
      const webhookUrl = typeof params.webhookUrl === "string" ? params.webhookUrl : undefined;
      let validatedUrl: string | null = null;
      if (deliveryMode === "webhook") {
        if (!webhookUrl) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, "webhookUrl is required");
        }
        try {
          validatedUrl = validateWebhookUrl(webhookUrl);
        } catch (err) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            err instanceof Error ? err.message : "Invalid webhook URL"
          );
        }
      }
      const stub = getUserStateStub(env, authCtx);
      const sub = await stub.subscribeEvent({ eventType, deliveryMode, webhookUrl: validatedUrl });
      await registerCompanySubscriber(env, authCtx);
      return sub as unknown as Record<string, unknown>;
    }
  );

  registerExtensionMethod(
    "events/unsubscribe",
    {
      params: z.object({ subscriptionId: z.string().min(1) }),
    },
    async (params) => {
      const stub = getUserStateStub(env, authCtx);
      return (await stub.unsubscribeEvent(String(params.subscriptionId))) as unknown as Record<
        string,
        unknown
      >;
    }
  );

  registerExtensionMethod(
    "events/poll",
    {
      params: z.object({ limit: z.number().int().min(1).max(50).optional() }).optional() as z.ZodTypeAny,
    },
    async (params) => {
      const limit = typeof params?.limit === "number" ? params.limit : 20;
      const stub = getUserStateStub(env, authCtx);
      const events = await stub.listRecentEvents(limit);
      return { events: events.map((e) => JSON.parse(e.payload_json) as Record<string, unknown>) };
    }
  );

  server.registerResource(
    "task-status-widget",
    "ui://stockroom/task-status.html",
    {
      title: "Stockroom Task Status",
      description: "Displays progress and results for long-running sales report tasks.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://stockroom/task-status.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: taskStatusHtml,
        },
      ],
    })
  );

  server.registerTool(
    "generate_sales_report",
    {
      description:
        "Task-backed year-end sales report backed by GenerateSalesReportWorkflow. Returns a task handle immediately; track with tasks/get, update confirmations with tasks/update, or cancel with tasks/cancel. If months > 12, pauses in input_required for confirmation.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).default(2026).describe("Calendar year for the report"),
        months: z
          .number()
          .int()
          .min(1)
          .max(36)
          .default(12)
          .describe("Number of months to include (1-36; >12 requires user confirmation)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/task-status.html" } },
    },
    async ({ year, months }) => {
      const limited = await enforceWriteRateLimit(env, authCtx);
      if (limited) return limited;

      const plan = await getActiveCompanyPlan(env, authCtx);
      const billingStub = getCompanyBillingStub(env, authCtx.orgId);
      const reportCheck = await billingStub.consumeReportRun(plan.monthly_report_limit, 1);
      if (!reportCheck.allowed) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Monthly report run limit reached (${reportCheck.used}/${reportCheck.limit} on ${plan.display_name} plan for ${reportCheck.period}).`,
            },
          ],
        };
      }

      const taskId = crypto.randomUUID();
      const initialStatus = months > 12 ? "input_required" : "running";
      const initialStep = months > 12 ? "input_required" : "queued";
      const initialPercent = months > 12 ? 20 : 10;

      await routeTenant(env, authCtx, async (client) => {
        await ensureOrgSeeded(client, authCtx.orgId);
        await client.query(
          `INSERT INTO reports (org_id, run_id, user_id, year, months, status, current_step, progress_percent)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [authCtx.orgId, taskId, authCtx.userId, year, months, initialStatus, initialStep, initialPercent]
        );
      });

      await withSpan("workflow", "generate_sales_report_task.create", authCtx, () =>
        env.GENERATE_SALES_REPORT.create({
          id: taskId,
          params: createTenantEnvelope(authCtx, { year, months }),
        })
      );

      const taskStatus = months > 12 ? "input_required" : "working";
      const statusMessage =
        months > 12
          ? `Report spans ${months} months (>12 months) and uses 1 of ${plan.monthly_report_limit} monthly report runs on ${plan.display_name} (${reportCheck.used}/${reportCheck.limit} used). Confirm execution via tasks/update with { taskId: "${taskId}", confirm: true }.`
          : `Sales report task ${taskId} started for ${year} (${months} months). Track with tasks/get.`;

      const payload = {
        taskId,
        run_id: taskId,
        year,
        months,
        status: taskStatus,
        current_step: initialStep,
        progress_percent: initialPercent,
        pollInterval: 2000,
        statusMessage,
        ...(months > 12
          ? {
              elicitation: {
                message: `This report covers ${months} months of orders. Confirm you want to run it?`,
                requestedSchema: {
                  type: "object",
                  properties: {
                    confirm: { type: "boolean", title: "Confirm large report" },
                  },
                  required: ["confirm"],
                },
              },
            }
          : {}),
      };

      return {
        content: [{ type: "text", text: `${statusMessage}\n${JSON.stringify(payload, null, 2)}` }],
        structuredContent: payload,
      };
    }
  );

  server.server.setRequestHandler("tasks/get" as "ping", async (req) => {
    const params = req.params as { taskId?: string } | undefined;
    const taskId = params?.taskId;
    if (!taskId) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Missing taskId");
    }
    const task = await getTaskForTenant(env, authCtx, taskId);
    if (!task) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
    }
    return task as unknown as Record<string, unknown>;
  });

  server.server.setRequestHandler("tasks/result" as "ping", async (req) => {
    const params = req.params as { taskId?: string } | undefined;
    const taskId = params?.taskId;
    if (!taskId) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Missing taskId");
    }
    const task = await getTaskForTenant(env, authCtx, taskId);
    if (!task) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
    }
    if (task.status === "completed" && task.summary) {
      return {
        taskId: task.taskId,
        status: task.status,
        content: [{ type: "text", text: JSON.stringify(task.summary, null, 2) }],
        structuredContent: task.summary,
      } as unknown as Record<string, unknown>;
    }
    return {
      taskId: task.taskId,
      status: task.status,
      statusMessage: task.statusMessage,
      progress: task.progress,
    } as unknown as Record<string, unknown>;
  });

  server.server.setRequestHandler("tasks/cancel" as "ping", async (req) => {
    const params = req.params as { taskId?: string } | undefined;
    const taskId = params?.taskId;
    if (!taskId) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Missing taskId");
    }
    const cancelled = await cancelTaskForTenant(env, authCtx, taskId);
    if (!cancelled) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
    }
    return cancelled as unknown as Record<string, unknown>;
  });

  (server.server.setRequestHandler as unknown as (
    method: string,
    schemas: { params: z.ZodTypeAny },
    handler: (params: { taskId: string; confirm?: boolean }) => Promise<Record<string, unknown>>
  ) => void)(
    "tasks/update",
    {
      params: z.object({
        taskId: z.string().min(1),
        confirm: z.boolean().optional(),
      }),
    },
    async (params) => {
      const updated = await updateTaskInputForTenant(env, authCtx, {
        taskId: params.taskId,
        confirm: params.confirm ?? true,
      });
      if (!updated.ok) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }
      return {
        taskId: updated.taskId,
        status: updated.status,
        statusMessage: updated.statusMessage,
      };
    }
  );

  return server;
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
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
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function sha256Base64Url(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let binary = "";
  for (const byte of arr) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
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
              { error: "Forbidden: user is not a member of any active company" },
              { status: 403 }
            )
          );
        }
        const mcpHandler = createMcpHandler(() => buildServer(env, tenant), {
          route: "/mcp",
          allowedOriginHostnames: "*",
        });
        return mcpHandler(authedReq, env, ctx);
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
        { error: "Forbidden: user is not a member of any active company" },
        { status: 403 }
      )
    );
  }

  const mcpHandler = createMcpHandler(() => buildServer(env, tenant), {
          route: "/mcp",
          allowedOriginHostnames: "*",
        });
  return withCors(await mcpHandler(request, env, ctx));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }

    const url = new URL(request.url);
    const origin = url.origin;

    if (url.pathname === "/webhooks/stripe" && request.method === "POST") {
      return handleStripeWebhook(request, env);
    }

    if (url.pathname === "/privacy") {
      return new Response(
        `<!doctype html><html><body style="font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px"><h1>Stockroom MCP Privacy Policy</h1><p>Stockroom processes only authenticated company sales, order, and billing metadata scoped by OAuth 2.1 and Postgres Row-Level Security. Payment card details are handled exclusively on Stripe Checkout and never pass through chat or MCP tools.</p></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }

    if (url.pathname === "/terms") {
      return new Response(
        `<!doctype html><html><body style="font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px"><h1>Stockroom MCP Terms of Service</h1><p>Subscriptions (Free, Pro, Team) are billed monthly via Stripe. Usage limits are enforced per company per calendar month.</p></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }

    if (url.pathname === "/billing/upgrade" || url.pathname === "/billing/test-checkout") {
      return new Response(
        `<!doctype html><html><body style="font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px"><h1>Stockroom Stripe Checkout (Test Mode)</h1><p>Use the <code>upgrade_plan</code> MCP tool from Claude as a workspace owner or admin to generate an authenticated Stripe Checkout URL.</p></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }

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

    if (url.pathname === "/mcp") {
      return handleProtectedMcp(request, env, ctx, () => createAuth(env, origin), origin);
    }

    if (url.pathname === "/health") {
      return withCors(
        Response.json({
          ...buildHealthPayload("learn-mcp-step-18"),
          environment: (env as { ENVIRONMENT?: string }).ENVIRONMENT ?? "production",
        })
      );
    }

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-18",
        environment: (env as { ENVIRONMENT?: string }).ENVIRONMENT ?? "production",
        status: "ok",
        mcpEndpoint: "/mcp",
        healthEndpoint: "/health",
      });
    }

    return new Response("Not Found", { status: 404 });
  },

  async queue(batch: MessageBatch<unknown>, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (batch.queue.includes("-events")) {
      await processEventsBatch(env, batch as MessageBatch<EventQueueMessage>);
      return;
    }
    await processImportBatch(env, batch as MessageBatch<ImportQueueMessage>);
  },
} satisfies ExportedHandler<Env>;
