/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer, resolveTenantContext } from "../src/index";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

beforeAll(async () => {
  const statements = migrationSql
    .split(";")
    .map((s: string) => s.trim())
    .filter((s: string) => s.length > 0);
  for (const stmt of statements) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  const now = Date.now();
  await env.AUTH_DB.prepare(
    `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  ).bind("u-step05", "Ali Step05", "ali5@stockroom.test", now, now).run();
  await env.AUTH_DB.prepare(
    `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  ).bind("demo-org", "Stockroom Demo Co", "stockroom-demo", now).run();
  await env.AUTH_DB.prepare(
    `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  ).bind("m-step05", "demo-org", "u-step05", "admin", now).run();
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

describe("learn-mcp-step-05 Neon 3NF relational tools", () => {
  it("describes both staging.flat_sales and the 5 normalized 3NF tables", async () => {
    const res = await callAuthedTool("u-step05", "demo-org", "describe_schema", {});
    const result = res.result as {
      isError?: boolean;
      structuredContent: { tables: Record<string, unknown[]> };
    };
    expect(result.isError).not.toBe(true);
    expect(Object.keys(result.structuredContent.tables)).toContain("staging.flat_sales");
    expect(Object.keys(result.structuredContent.tables)).toContain("public.customers");
    expect(Object.keys(result.structuredContent.tables)).toContain("public.order_items");
  });

  it("answers parameterized business questions (monthly_revenue & price_history_vs_current)", async () => {
    const rev = await callAuthedTool("u-step05", "demo-org", "answer_business_question", {
      question: "monthly_revenue",
    });
    const revResult = rev.result as {
      isError?: boolean;
      structuredContent: { rows: Array<{ month: string; revenue: string }> };
    };
    expect(revResult.isError).not.toBe(true);
    expect(revResult.structuredContent.rows.length).toBeGreaterThan(0);

    const priceDiff = await callAuthedTool("u-step05", "demo-org", "answer_business_question", {
      question: "price_history_vs_current",
    });
    const diffRows = (priceDiff.result as { structuredContent: { rows: unknown[] } }).structuredContent.rows;
    expect(diffRows.length).toBeGreaterThan(0);
  });

  it("compares flat_sales vs 3NF to expose the customer city update anomaly", async () => {
    const res = await callAuthedTool("u-step05", "demo-org", "compare_designs", {
      comparison: "customer_city_anomaly",
    });
    const result = res.result as {
      isError?: boolean;
      structuredContent: {
        flatAnomalies: Array<{ customer_name: string; flat_cities: string[] }>;
        normalizedRows: Array<{ customer_name: string; authoritative_city: string }>;
      };
    };
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.flatAnomalies[0]?.customer_name).toBe("Karachi Foods");
    expect(result.structuredContent.flatAnomalies[0]?.flat_cities).toEqual(["Karachi", "Lahore"]);
    expect(result.structuredContent.normalizedRows[0]?.authoritative_city).toBe("Karachi");
  });
});
