import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { z } from "zod";
import { createAuth, type AppAuth } from "./auth";
import { ensureOrgSeeded, forTenant, resolveConnectionString } from "./db";
import { renderConsentPage, renderLoginPage } from "./pages";

export interface TenantAuthContext {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
}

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

export async function resolveTenantContext(
  db: D1Database,
  userId: string,
  claimedOrgId?: string
): Promise<TenantAuthContext | null> {
  const query = claimedOrgId
    ? `SELECT m.organizationId AS orgId, m.role AS role, o.name AS orgName
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`
    : `SELECT m.organizationId AS orgId, m.role AS role, o.name AS orgName
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC
       LIMIT 1`;

  const stmt = claimedOrgId
    ? db.prepare(query).bind(userId, claimedOrgId)
    : db.prepare(query).bind(userId);

  const row = await stmt.first<{ orgId: string; role: string; orgName: string }>();
  if (!row) return null;

  return {
    userId,
    orgId: row.orgId,
    orgName: row.orgName,
    role: row.role,
  };
}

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

export function buildServer(env: Env, authCtx: TenantAuthContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "1.0.0",
  });

  const connStr = resolveConnectionString(env);

  server.registerTool(
    "describe_schema",
    {
      description:
        "Inspect the Neon Postgres database schema (tables, columns, and row-level security policies) for the sales tables.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      return forTenant(connStr, authCtx.orgId, async (client) => {
        const colsRes = await client.query<{
          table_schema: string;
          table_name: string;
          column_name: string;
          data_type: string;
          is_nullable: string;
        }>(
          `SELECT table_schema, table_name, column_name, data_type, is_nullable
           FROM information_schema.columns
           WHERE (table_schema = 'public' AND table_name IN ('customers','categories','products','orders','order_items'))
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
        "List orders for the signed-in company with optional filters (status, customer_id, product_id, date_from, date_to) and keyset cursor pagination.",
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
    },
    async ({ status, customer_id, product_id, date_from, date_to, limit = 10, cursor }) => {
      try {
        const decodedCursor = cursor ? decodeCursor(cursor) : null;

        return await forTenant(connStr, authCtx.orgId, async (client) => {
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
        "Summarize sales totals by month, product, or customer for the signed-in company with optional date range filters.",
      inputSchema: z.object({
        group_by: z.enum(["month", "product", "customer"]).describe("Dimension to aggregate by"),
        date_from: DateStringSchema.optional().describe("Inclusive start date (YYYY-MM-DD)"),
        date_to: DateStringSchema.optional().describe("Inclusive end date (YYYY-MM-DD)"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ group_by, date_from, date_to }) => {
      return forTenant(connStr, authCtx.orgId, async (client) => {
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

        return await forTenant(
          connStr,
          authCtx.orgId,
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

            const summary = {
              order_id: orderId,
              customer_id,
              customer_name: custRes.rows[0].name,
              order_date: effectiveDate,
              status,
              items: createdItems,
              order_total: orderTotal.toFixed(2),
            };

            return {
              content: [
                {
                  type: "text",
                  text: `Created order ${orderId} for ${custRes.rows[0].name} (Total: $${summary.order_total}):\n${JSON.stringify(summary, null, 2)}`,
                },
              ],
              structuredContent: summary,
            };
          },
          { isolationLevel: "REPEATABLE READ" }
        );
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
      return forTenant(connStr, authCtx.orgId, async (client) => {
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
      return forTenant(connStr, authCtx.orgId, async (client) => {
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
    `SELECT userId, expiresAt, revoked FROM oauthAccessToken WHERE (token = ? OR token = ?) LIMIT 1`
  )
    .bind(hashed, token)
    .first<{ userId: string | null; expiresAt: string; revoked: string | null }>();

  if (!tokenRow || !tokenRow.userId || tokenRow.revoked) {
    return unauthorizedChallenge(origin, "invalid or revoked access token");
  }
  if (new Date(tokenRow.expiresAt).getTime() <= Date.now()) {
    return unauthorizedChallenge(origin, "access token expired");
  }

  const tenant = await resolveTenantContext(env.AUTH_DB, tokenRow.userId);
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

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-06",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
