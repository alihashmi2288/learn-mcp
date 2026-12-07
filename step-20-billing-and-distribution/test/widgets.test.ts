/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { resolveTenantContext } from "../src/tenant";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../migrations/0002_tenants.sql?raw";

function execSqlStatements(sql: string) {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

beforeAll(async () => {
  for (const stmt of execSqlStatements(authMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }
  for (const stmt of execSqlStatements(tenantsMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  const now = Date.now();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-s9", "Step09 User", "s9@stockroom.test", now, now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-s9", "Step09 Co", "step09-co", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-s9", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-s9", "org-s9", "u-s9", "admin", now)
    .run();
});

async function callMcp(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, "u-s9", "org-s9");
  if (!tenant) throw new Error("Missing tenant");

  const handler = createMcpHandler(() => buildServer(env, tenant), { route: "/mcp" });
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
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

describe("Step 09 MCP Apps Generative UI widgets", () => {
  it("links list_orders, get_sales_summary, and open_order_form to ui:// resources", async () => {
    const res = await callMcp("tools/list", {});
    const tools = (
      res.result as { tools: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }> }
    ).tools;

    const byName = new Map(tools.map((t) => [t.name, t._meta?.ui?.resourceUri]));
    expect(byName.get("list_orders")).toBe("ui://stockroom/orders-table.html");
    expect(byName.get("get_sales_summary")).toBe("ui://stockroom/sales-chart.html");
    expect(byName.get("get_sales_forecast")).toBe("ui://stockroom/sales-chart.html");
    expect(byName.get("open_order_form")).toBe("ui://stockroom/order-form.html");
    expect(byName.get("get_dashboard_kpis")).toBe("ui://stockroom/kpi-dashboard.html");
    expect(byName.get("generate_sales_report")).toBe("ui://stockroom/task-status.html");
  });

  it("serves self-contained React HTML bundles with mcp-app MIME type for all 5 widgets", async () => {
    for (const uri of [
      "ui://stockroom/orders-table.html",
      "ui://stockroom/sales-chart.html",
      "ui://stockroom/order-form.html",
      "ui://stockroom/kpi-dashboard.html",
      "ui://stockroom/task-status.html",
    ]) {
      const res = await callMcp("resources/read", { uri });
      const contents = (
        res.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }
      ).contents;
      expect(contents).toHaveLength(1);
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(contents[0].text).toContain('<div id="root"></div>');
      expect(contents[0].text.length).toBeGreaterThan(1000);
    }
  });

  it("open_order_form returns tenant-scoped customers and products", async () => {
    const res = await callMcp("tools/call", { name: "open_order_form", arguments: {} });
    const out = res.result as {
      isError?: boolean;
      structuredContent: {
        organizationName: string;
        customers: unknown[];
        products: unknown[];
      };
    };
    expect(out.isError).not.toBe(true);
    expect(out.structuredContent.organizationName).toBe("Step09 Co");
    expect(out.structuredContent.customers.length).toBeGreaterThan(0);
    expect(out.structuredContent.products.length).toBeGreaterThan(0);
  });

  it("get_dashboard_kpis aggregates Neon, DO draft, imports, and report status for tenant", async () => {
    const res = await callMcp("tools/call", {
      name: "get_dashboard_kpis",
      arguments: { period: "all" },
    });
    const out = res.result as {
      isError?: boolean;
      structuredContent: {
        organizationName: string;
        period: string;
        order_count: number;
        revenue: string;
        pending_imports: number;
        draft_order: unknown;
      };
    };
    expect(out.isError).not.toBe(true);
    expect(out.structuredContent.organizationName).toBe("Step09 Co");
    expect(out.structuredContent.period).toBe("all");
    expect(out.structuredContent.order_count).toBeGreaterThanOrEqual(0);
    expect(typeof out.structuredContent.revenue).toBe("string");
    expect(out.structuredContent.pending_imports).toBeGreaterThanOrEqual(0);
    expect(out.structuredContent.draft_order).toBeNull();
  });

  it("get_sales_forecast returns historical and projected forecast rows", async () => {
    const res = await callMcp("tools/call", {
      name: "get_sales_forecast",
      arguments: { horizon_months: 3 },
    });
    const out = res.result as {
      isError?: boolean;
      structuredContent: {
        organizationName: string;
        is_forecast: boolean;
        rows: Array<{ label: string; is_forecast?: boolean }>;
      };
    };
    expect(out.isError).not.toBe(true);
    expect(out.structuredContent.organizationName).toBe("Step09 Co");
    expect(out.structuredContent.is_forecast).toBe(true);
    const forecastRows = out.structuredContent.rows.filter((r) => r.is_forecast);
    expect(forecastRows).toHaveLength(3);
  });
});
