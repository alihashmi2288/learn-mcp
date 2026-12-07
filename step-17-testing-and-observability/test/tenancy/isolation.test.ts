/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../../src/index";
import {
  createTenantEnvelope,
  resolveTenantContext,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant";
import { routeTenant } from "../../src/tenant-router";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";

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
  const users = [
    ["u-shared-admin", "Shared Admin", "admin@shared.test"],
    ["u-shared-member", "Shared Member", "member@shared.test"],
    ["u-ent-admin", "Enterprise Admin", "admin@enterprise.test"],
  ];
  for (const [id, name, email] of users) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
    )
      .bind(id, name, email, now, now)
      .run();
  }

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-shared", "Shared Distributor Co", "shared-co", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "enterprise-co", now)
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

  const members = [
    ["m-sa", "org-shared", "u-shared-admin", "admin"],
    ["m-sm", "org-shared", "u-shared-member", "member"],
    ["m-ea", "org-enterprise", "u-ent-admin", "admin"],
  ];
  for (const [id, orgId, userId, role] of members) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callMcp(
  userId: string,
  orgId: string,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error(`Forbidden: no tenant access for ${userId} in ${orgId}`);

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

describe("Step 07 cross-tenant isolation suite", () => {
  it("builds tenant-scoped KV keys, DO names, and TenantEnvelope", () => {
    const ctx = { orgId: "org-shared", userId: "u-shared-admin" };
    expect(tenantKey(ctx, "settings")).toBe("org:org-shared:settings");
    expect(tenantKey(ctx, "a:b", "c")).toBe("org:org-shared:a_b:c");
    expect(tenantObjectName(ctx, "sync")).toBe("org:org-shared:sync");

    const envelope = createTenantEnvelope(ctx, { job: "import" }, "req-123");
    expect(envelope).toEqual({
      orgId: "org-shared",
      userId: "u-shared-admin",
      requestId: "req-123",
      payload: { job: "import" },
    });
  });

  it("routes shared-tier and dedicated-tier companies to separate Neon databases", async () => {
    const entOrder = await callMcp("u-ent-admin", "org-enterprise", "tools/call", {
      name: "create_order",
      arguments: {
        customer_id: "cust-1",
        order_date: "2026-12-07",
        items: [{ product_id: "prod-1", quantity: 1 }],
      },
    });
    const entOrderId = (
      entOrder.result as { structuredContent: { order_id: string } }
    ).structuredContent.order_id;

    // Shared-tier tenant reading guessed enterprise order_id via resource gets identical Not found
    const crossResource = await callMcp("u-shared-admin", "org-shared", "resources/read", {
      uri: `stockroom://orders/${entOrderId}`,
    });
    const missingResource = await callMcp("u-shared-admin", "org-shared", "resources/read", {
      uri: "stockroom://orders/ORD-DOES-NOT-EXIST",
    });
    expect(JSON.stringify(crossResource.error)).toBe(JSON.stringify(missingResource.error));

    // Also verify the enterprise order is NOT in the shared DB even via direct query
    const sharedCtx = await resolveTenantContext(env.AUTH_DB, "u-shared-admin", "org-shared");
    const foundInShared = await routeTenant(env, sharedCtx!, async (client) => {
      const r = await client.query(`SELECT order_id FROM orders WHERE order_id = $1`, [entOrderId]);
      return r.rowCount;
    });
    expect(foundInShared).toBe(0);
  });

  it("isolates KV settings cache per tenant and invalidates on admin update", async () => {
    await callMcp("u-shared-admin", "org-shared", "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "USD", sales_threshold: 50000 },
    });

    const sharedSettings = await callMcp("u-shared-admin", "org-shared", "tools/call", {
      name: "get_company_settings",
      arguments: {},
    });
    expect(
      (sharedSettings.result as { structuredContent: { settings: { currency: string } } })
        .structuredContent.settings.currency
    ).toBe("USD");

    const entSettings = await callMcp("u-ent-admin", "org-enterprise", "tools/call", {
      name: "get_company_settings",
      arguments: {},
    });
    expect(
      (entSettings.result as { structuredContent: { settings: { currency: string } } })
        .structuredContent.settings.currency
    ).toBe("PKR");
  });

  it("blocks members from admin tools, blocks cross-company switching, and revokes removed members immediately", async () => {
    const memberUpdate = await callMcp("u-shared-member", "org-shared", "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "EUR" },
    });
    expect((memberUpdate.result as { isError?: boolean }).isError).toBe(true);
    expect((memberUpdate.result as { content: Array<{ text: string }> }).content[0].text).toMatch(
      /Forbidden/i
    );

    const memberInvite = await callMcp("u-shared-member", "org-shared", "tools/call", {
      name: "invite_member",
      arguments: { email: "new@shared.test", role: "member" },
    });
    expect((memberInvite.result as { isError?: boolean }).isError).toBe(true);

    // Switching to a company the user does not belong to returns null
    const unauthorizedSwitch = await resolveTenantContext(
      env.AUTH_DB,
      "u-shared-member",
      "org-enterprise"
    );
    expect(unauthorizedSwitch).toBeNull();

    // Admin removes member (two-step sealed confirmation) -> next resolveTenantContext call immediately returns null
    const challengeRes = await callMcp("u-shared-admin", "org-shared", "tools/call", {
      name: "remove_member",
      arguments: { email: "member@shared.test" },
    });
    const confirmationToken = (
      challengeRes.result as { structuredContent: { confirmation_token: string } }
    ).structuredContent.confirmation_token;

    const removeRes = await callMcp("u-shared-admin", "org-shared", "tools/call", {
      name: "remove_member",
      arguments: {
        email: "member@shared.test",
        confirm_text: "member@shared.test",
        confirmation_token: confirmationToken,
      },
    });
    expect((removeRes.result as { isError?: boolean }).isError).not.toBe(true);

    const afterRemoval = await resolveTenantContext(env.AUTH_DB, "u-shared-member", "org-shared");
    expect(afterRemoval).toBeNull();
  });

  it("ensures no MCP tool input schema accepts org_id or user_id", async () => {
    const toolsRes = await callMcp("u-shared-admin", "org-shared", "tools/list", {});
    const tools = (
      toolsRes.result as { tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }> }
    ).tools;
    expect(tools.length).toBeGreaterThanOrEqual(10);
    for (const t of tools) {
      const props = Object.keys(t.inputSchema.properties ?? {});
      expect(props, `Tool ${t.name} must not accept org_id`).not.toContain("org_id");
      expect(props, `Tool ${t.name} must not accept user_id`).not.toContain("user_id");
    }
  });
});
