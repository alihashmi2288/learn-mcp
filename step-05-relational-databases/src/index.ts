import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { z } from "zod";
import { createAuth, type AppAuth } from "./auth";
import { createPgClient, ensureOrgSeeded } from "./db";
import { renderConsentPage, renderLoginPage } from "./pages";

export interface TenantAuthContext {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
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

const QUESTION_SQL: Record<BusinessQuestion, { title: string; sql: string }> = {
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

export function buildServer(env: Env, authCtx: TenantAuthContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  server.registerTool(
    "describe_schema",
    {
      description:
        "Inspect the Neon Postgres database schema (tables, columns, primary keys, and foreign keys) for both the staging.flat_sales table and the 3NF normalized sales tables.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const client = createPgClient(env.DATABASE_URL);
      await client.connect();
      try {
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
            normalizationSummary: {
              staging: "staging.flat_sales (unnormalized spreadsheet with repeating product_items & duplicated customer/product facts)",
              normalized3NF: [
                "customers (PK: org_id, customer_id)",
                "categories (PK: org_id, category_id)",
                "products (PK: org_id, product_id; FK: org_id, category_id)",
                "orders (PK: org_id, order_id; FK: org_id, customer_id)",
                "order_items (PK: org_id, order_id, product_id; keeps unit_price as intentional historical copy)",
              ],
            },
          },
        };
      } finally {
        await client.end();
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
      const client = createPgClient(env.DATABASE_URL);
      await client.connect();
      try {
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
      } finally {
        await client.end();
      }
    }
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Compare staging.flat_sales against the 3NF normalized tables for the signed-in company to surface data anomalies (e.g., conflicting customer cities, 1NF multi-value cells).",
      inputSchema: z.object({
        comparison: DesignComparisonSchema.describe("Which design anomaly comparison to run"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ comparison }) => {
      const client = createPgClient(env.DATABASE_URL);
      await client.connect();
      try {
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
      } finally {
        await client.end();
      }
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
        name: "learn-mcp-step-05",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
