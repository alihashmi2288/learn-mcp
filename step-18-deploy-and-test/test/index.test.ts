/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer, QUESTION_SQL } from "../src/index";
import { resolveTenantContext } from "../src/tenant";
import { createPgClient, forTenant, resolveConnectionString } from "../src/db";
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsSql from "../migrations/0002_tenants.sql?raw";
import indexSource from "../src/index.ts?raw";

beforeAll(async () => {
  for (const rawSql of [migrationSql, tenantsSql]) {
    const cleaned = rawSql
      .split("\n")
      .filter((l: string) => !l.trim().startsWith("--"))
      .join("\n");
    const statements = cleaned
      .split(";")
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    for (const stmt of statements) {
      await env.AUTH_DB.prepare(stmt).run();
    }
  }

  const now = Date.now();
  await env.AUTH_DB.prepare(
    `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-alpha", "Alpha User", "alpha@stockroom.test", now, now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-beta", "Beta User", "beta@stockroom.test", now, now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-alpha", "Alpha Stockroom Co", "alpha-co", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-beta", "Beta Stockroom Co", "beta-co", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-alpha", "org-alpha", "u-alpha", "admin", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-beta", "org-beta", "u-beta", "admin", now)
    .run();
});

async function callAuthedTool(
  userId: string,
  orgId: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error("Missing tenant");

  const handler = createMcpHandler(() => buildServer(env, tenant), { route: "/mcp" });
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  const res = await handler(
    req,
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  );
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as Record<string, unknown>;
  }
  const raw = await res.text();
  const dataLine = raw.split("\n").find((l: string) => l.startsWith("data: "));
  return dataLine ? (JSON.parse(dataLine.slice(6)) as Record<string, unknown>) : {};
}

describe("learn-mcp-step-06 production Neon + Hyperdrive + RLS", () => {
  it("verifies connector role stockroom_app has NOBYPASSRLS and no superuser/DDL privileges", async () => {
    const connStr = resolveConnectionString(env);
    const client = createPgClient(connStr);
    await client.connect();
    try {
      const res = await client.query<{
        rolname: string;
        rolbypassrls: boolean;
        rolsuper: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
      }>(
        `SELECT rolname, rolbypassrls, rolsuper, rolcreatedb, rolcreaterole
         FROM pg_roles
         WHERE rolname = 'stockroom_app'`
      );
      expect(res.rowCount).toBe(1);
      expect(res.rows[0].rolbypassrls).toBe(false);
      expect(res.rows[0].rolsuper).toBe(false);
      expect(res.rows[0].rolcreatedb).toBe(false);
      expect(res.rows[0].rolcreaterole).toBe(false);
    } finally {
      await client.end();
    }
  });

  it("pages through orders with keyset cursor pagination and filters", async () => {
    const page1Res = await callAuthedTool("u-alpha", "org-alpha", "list_orders", { limit: 3 });
    const page1 = page1Res.result as {
      isError?: boolean;
      structuredContent: {
        orders: Array<{ order_id: string; order_date: string }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
    };
    expect(page1.isError).not.toBe(true);
    expect(page1.structuredContent.orders).toHaveLength(3);
    expect(page1.structuredContent.hasMore).toBe(true);
    expect(page1.structuredContent.nextCursor).toBeTruthy();

    const page2Res = await callAuthedTool("u-alpha", "org-alpha", "list_orders", {
      limit: 3,
      cursor: page1.structuredContent.nextCursor!,
    });
    const page2 = page2Res.result as {
      isError?: boolean;
      structuredContent: {
        orders: Array<{ order_id: string; order_date: string }>;
      };
    };
    expect(page2.isError).not.toBe(true);
    expect(page2.structuredContent.orders).toHaveLength(3);

    const p1Ids = new Set(page1.structuredContent.orders.map((o) => o.order_id));
    for (const o of page2.structuredContent.orders) {
      expect(p1Ids.has(o.order_id)).toBe(false);
    }
  });

  it("summarizes sales by month, product, and customer", async () => {
    for (const groupBy of ["month", "product", "customer"] as const) {
      const res = await callAuthedTool("u-alpha", "org-alpha", "get_sales_summary", {
        group_by: groupBy,
      });
      const result = res.result as {
        isError?: boolean;
        structuredContent: { group_by: string; grand_total: string; rows: unknown[] };
      };
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent.group_by).toBe(groupBy);
      expect(Number(result.structuredContent.grand_total)).toBeGreaterThan(0);
      expect(result.structuredContent.rows.length).toBeGreaterThan(0);
    }
  });

  it("creates an order atomically in a transaction and rolls back on invalid product", async () => {
    const createRes = await callAuthedTool("u-alpha", "org-alpha", "create_order", {
      customer_id: "cust-1",
      order_date: "2026-12-05",
      items: [
        { product_id: "prod-1", quantity: 2 },
        { product_id: "prod-4", quantity: 3 },
      ],
    });
    const created = createRes.result as {
      isError?: boolean;
      structuredContent: { order_id: string; order_total: string; items: Array<{ unit_price: string }> };
    };
    expect(created.isError).not.toBe(true);
    expect(created.structuredContent.order_id).toMatch(/^ORD-/);
    // 2 * 19.50 + 3 * 9.50 = 39.00 + 28.50 = 67.50
    expect(created.structuredContent.order_total).toBe("67.50");

    // Failed write must roll back and return identical not-found error
    const badProdRes = await callAuthedTool("u-alpha", "org-alpha", "create_order", {
      customer_id: "cust-1",
      order_date: "2026-12-06",
      items: [{ product_id: "prod-nonexistent", quantity: 1 }],
    });
    const badProd = badProdRes.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(badProd.isError).toBe(true);
    expect(badProd.content[0].text).toBe("Not found: product_id does not exist.");

    // Verify no orphan order was left for 2026-12-06
    const connStr = resolveConnectionString(env);
    const orphanCount = await forTenant(connStr, "org-alpha", async (client) => {
      const r = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM orders WHERE org_id = $1 AND order_date = '2026-12-06'::date`,
        ["org-alpha"]
      );
      return Number(r.rows[0].cnt);
    });
    expect(orphanCount).toBe(0);
  });

  it("data matrix: enforces RLS across every table, blocks cross-tenant writes, and fails closed when unset", async () => {
    const connStr = resolveConnectionString(env);

    // Seed org-beta with a beta-only customer and order
    await forTenant(connStr, "org-beta", async (client) => {
      await client.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city)
         VALUES ('org-beta', 'cust-beta-only', 'Beta Exclusive', 'beta@exclusive.pk', 'Quetta')
         ON CONFLICT DO NOTHING`
      );
      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
         VALUES ('org-beta', 'ORD-BETA-999', 'cust-beta-only', '2026-11-01'::date, 'confirmed')
         ON CONFLICT DO NOTHING`
      );
    });

    // 1. Acting as org-alpha without WHERE org_id filter: RLS still hides all org-beta rows across every table
    const tables = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"];
    await forTenant(connStr, "org-alpha", async (client) => {
      for (const tbl of tables) {
        const res = await client.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${tbl}`);
        for (const row of res.rows) {
          expect(row.org_id).toBe("org-alpha");
        }
      }

      // 2. WITH CHECK blocks inserting a row for org-beta while app.tenant_id = 'org-alpha'
      await expect(
        client.query(
          `INSERT INTO categories (org_id, category_id, name) VALUES ('org-beta', 'cat-leak', 'Leak')`
        )
      ).rejects.toThrow(/row-level security/i);
    });

    // 3. Identical "Not found" error when org-alpha tries to create an order for org-beta's customer
    const crossCustRes = await callAuthedTool("u-alpha", "org-alpha", "create_order", {
      customer_id: "cust-beta-only",
      items: [{ product_id: "prod-1", quantity: 1 }],
    });
    const missingCustRes = await callAuthedTool("u-alpha", "org-alpha", "create_order", {
      customer_id: "cust-never-existed",
      items: [{ product_id: "prod-1", quantity: 1 }],
    });
    expect((crossCustRes.result as { content: Array<{ text: string }> }).content[0].text).toBe(
      (missingCustRes.result as { content: Array<{ text: string }> }).content[0].text
    );

    // 4. Fail-closed: querying without setting app.tenant_id sees 0 rows
    const bareClient = createPgClient(connStr);
    await bareClient.connect();
    try {
      for (const tbl of tables) {
        const res = await bareClient.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
        expect(res.rows[0].cnt).toBe(0);
      }

      // 5. TRUNCATE is blocked
      await expect(bareClient.query(`TRUNCATE TABLE orders`)).rejects.toThrow();
    } finally {
      await bareClient.end();
    }
  });

  it("query check: every business query explicitly filters by org_id (catches missing WHERE org_id even if RLS were off)", () => {
    for (const [key, def] of Object.entries(QUESTION_SQL)) {
      expect(def.sql, `QUESTION_SQL.${key} must filter by org_id`).toMatch(/\.?org_id\s*=\s*\$1/i);
    }
    expect(indexSource).toContain("routeTenant(");
    expect(indexSource).not.toContain("createPgClient(");
  });
});
