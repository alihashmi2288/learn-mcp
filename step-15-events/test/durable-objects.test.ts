/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { resolveTenantContext, type TenantContext } from "../src/tenant";
import {
  DRAFT_TTL_MS,
  getUserStateObjectName,
  getUserStateStub,
  WRITE_RATE_LIMIT,
} from "../src/user-state";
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
  for (const [id, name, email] of [
    ["u-s11-a", "Shared User A", "s11a@stockroom.test"],
    ["u-s11-b", "Shared User B", "s11b@stockroom.test"],
    ["u-s11-rl", "Rate Limit User", "s11rl@stockroom.test"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
    )
      .bind(id, name, email, now, now)
      .run();
  }

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-shared", "Shared Distributor Co", "shared-co-11", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-11", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-shared", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'dedicated', 'HYPERDRIVE_ENTERPRISE', ?)`
  )
    .bind("org-enterprise", now)
    .run();

  for (const [id, orgId, userId, role] of [
    ["m-s11-a-shared", "org-shared", "u-s11-a", "admin"],
    ["m-s11-a-ent", "org-enterprise", "u-s11-a", "admin"],
    ["m-s11-b-shared", "org-shared", "u-s11-b", "member"],
    ["m-s11-rl-shared", "org-shared", "u-s11-rl", "member"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callMcpTool(
  tenant: TenantContext,
  toolName: string,
  args: Record<string, unknown> = {}
) {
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
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  const res = await handler(req, env, ctx);
  expect(res.status).toBe(200);
  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream") || text.includes("data:")) {
    const dataLine = text
      .split(/\r?\n/)
      .find((l) => l.startsWith("data:"));
    if (dataLine) {
      return JSON.parse(dataLine.slice(5).trim());
    }
  }
  return JSON.parse(text);
}

describe("Step 11: UserState Durable Objects", () => {
  it("isolates Durable Objects by verified company AND user ID", async () => {
    const sharedCtx = await resolveTenantContext(env.AUTH_DB, "u-s11-a", "org-shared");
    const entCtx = await resolveTenantContext(env.AUTH_DB, "u-s11-a", "org-enterprise");
    expect(sharedCtx).not.toBeNull();
    expect(entCtx).not.toBeNull();

    const sharedName = getUserStateObjectName(sharedCtx!);
    const entName = getUserStateObjectName(entCtx!);
    expect(sharedName).toBe("org:org-shared:user_u-s11-a");
    expect(entName).toBe("org:org-enterprise:user_u-s11-a");
    expect(sharedName).not.toBe(entName);

    // Same userId in org-shared writes a draft; org-enterprise must NOT see it
    await callMcpTool(sharedCtx!, "add_to_draft", {
      customer_id: "cust-1",
      items: [{ product_id: "prod-1", quantity: 2 }],
    });

    const entView = await callMcpTool(entCtx!, "view_draft", {});
    expect(entView.result.structuredContent.draft).toBeNull();

    // Clean up shared draft
    await callMcpTool(sharedCtx!, "clear_draft", {});
  });

  it("builds a draft order across multiple calls, views it, submits to Neon, and clears it", async () => {
    const userBCtx = await resolveTenantContext(env.AUTH_DB, "u-s11-b", "org-shared");
    expect(userBCtx).not.toBeNull();

    const step1 = await callMcpTool(userBCtx!, "add_to_draft", {
      customer_id: "cust-1",
      items: [{ product_id: "prod-1", quantity: 2 }],
    });
    expect(step1.result.isError).not.toBe(true);
    expect(step1.result.structuredContent.customer_id).toBe("cust-1");

    const step2 = await callMcpTool(userBCtx!, "add_to_draft", {
      items: [
        { product_id: "prod-1", quantity: 1 },
        { product_id: "prod-2", quantity: 3 },
      ],
    });
    expect(step2.result.isError).not.toBe(true);

    const viewed = await callMcpTool(userBCtx!, "view_draft", {});
    expect(viewed.result.structuredContent.draft.items).toEqual([
      { product_id: "prod-1", quantity: 3 },
      { product_id: "prod-2", quantity: 3 },
    ]);

    const submitted = await callMcpTool(userBCtx!, "submit_draft", {});
    expect(submitted.result.isError).not.toBe(true);
    expect(submitted.result.structuredContent.order_id).toMatch(/^ORD-/);
    expect(submitted.result.structuredContent.items).toHaveLength(2);

    const afterSubmit = await callMcpTool(userBCtx!, "view_draft", {});
    expect(afterSubmit.result.structuredContent.draft).toBeNull();
  });

  it("enforces an exact 20/minute per-user write rate limit even under truly simultaneous calls", async () => {
    const rlCtx = await resolveTenantContext(env.AUTH_DB, "u-s11-rl", "org-shared");
    expect(rlCtx).not.toBeNull();

    const stub = getUserStateStub(env, rlCtx!);
    const fixedNow = Date.now();

    // Fire 25 truly simultaneous calls
    const results = await Promise.all(
      Array.from({ length: 25 }, () => stub.checkAndConsumeWriteRateLimit(fixedNow))
    );

    const allowedCount = results.filter((r) => r.allowed).length;
    const blockedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(WRITE_RATE_LIMIT);
    expect(blockedCount).toBe(5);

    // Next MCP write tool call must return a clear recoverable error
    const limitedRes = await callMcpTool(rlCtx!, "add_to_draft", {
      customer_id: "cust-1",
      items: [{ product_id: "prod-1", quantity: 1 }],
    });
    expect(limitedRes.result.isError).toBe(true);
    expect(limitedRes.result.content[0].text).toContain("Rate limit exceeded");
    expect(limitedRes.result.content[0].text).toContain("20/20");

    // Read-only view_draft is NOT blocked by write rate limit
    const readRes = await callMcpTool(rlCtx!, "view_draft", {});
    expect(readRes.result.isError).not.toBe(true);
  });

  it("expires stale drafts after 24 hours via Durable Object alarm", async () => {
    const alarmCtx: TenantContext = {
      userId: "u-s11-alarm-test",
      orgId: "org-shared",
      orgName: "Shared Distributor Co",
      role: "member",
      tier: "shared",
      hyperdriveBinding: "HYPERDRIVE",
    };

    const stub = getUserStateStub(env, alarmCtx);
    const staleNow = Date.now() - DRAFT_TTL_MS - 5000;
    await stub.addToDraft({
      customer_id: "cust-1",
      items: [{ product_id: "prod-1", quantity: 1 }],
      nowMs: staleNow,
    });

    expect(await stub.getDraft()).not.toBeNull();
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    expect(await stub.getDraft()).toBeNull();
  });
});
