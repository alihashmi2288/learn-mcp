/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import {
  deliverEventToCompanySubscribers,
  validateWebhookUrl,
  type EventQueueMessage,
} from "../src/events";
import { createTenantEnvelope, resolveTenantContext, type TenantContext } from "../src/tenant";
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
    ["u-s15-shared", "Shared User 15", "s15shared@stockroom.test"],
    ["u-s15-ent", "Enterprise User 15", "s15ent@stockroom.test"],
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
    .bind("org-shared", "Shared Distributor Co", "shared-co-15", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-15", now)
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
    ["m-s15-shared", "org-shared", "u-s15-shared", "admin"],
    ["m-s15-ent", "org-enterprise", "u-s15-ent", "admin"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callJsonRpc(
  customEnv: Env,
  tenant: TenantContext,
  method: string,
  params: Record<string, unknown> = {}
) {
  const handler = createMcpHandler(() => buildServer(customEnv, tenant), { route: "/mcp" });
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  const res = await handler(req, customEnv, ctx);
  const text = await res.text();
  if (res.status !== 200) {
    buildServer(customEnv, tenant);
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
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

describe("Step 15: MCP Events & Transactional Outbox", () => {
  it("blocks non-HTTPS, localhost, and private/internal webhook URLs (SSRF guard)", () => {
    expect(validateWebhookUrl("https://hooks.example.com/stockroom")).toBe(
      "https://hooks.example.com/stockroom"
    );
    for (const bad of [
      "http://hooks.example.com/stockroom",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://10.0.0.5/hook",
      "https://192.168.1.10/hook",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/hook",
    ]) {
      expect(() => validateWebhookUrl(bad)).toThrow();
    }
  });

  it("emits order.created via outbox + queue, deduplicates duplicate delivery, and isolates companies", async () => {
    const sharedCtx = await resolveTenantContext(env.AUTH_DB, "u-s15-shared", "org-shared");
    const entCtx = await resolveTenantContext(env.AUTH_DB, "u-s15-ent", "org-enterprise");
    expect(sharedCtx).not.toBeNull();
    expect(entCtx).not.toBeNull();

    const queuedEvents: EventQueueMessage[] = [];
    const customEnv = {
      ...env,
      EVENTS_QUEUE: {
        send: async (body: EventQueueMessage) => queuedEvents.push(body),
        sendBatch: async (items: Array<{ body: EventQueueMessage }>) => {
          for (const item of items) queuedEvents.push(item.body);
        },
      } as unknown as Queue,
    } as Env;

    // Subscribe shared user via webhook, enterprise user via poll
    const subShared = await callJsonRpc(customEnv, sharedCtx!, "tools/call", {
      name: "subscribe_events",
      arguments: {
        event_type: "*",
        delivery_mode: "webhook",
        webhook_url: "https://hooks.example.com/stockroom",
      },
    });
    expect(subShared.result.isError).not.toBe(true);

    const subEnt = await callJsonRpc(customEnv, entCtx!, "tools/call", {
      name: "subscribe_events",
      arguments: { event_type: "*", delivery_mode: "poll" },
    });
    expect(subEnt.result.isError).not.toBe(true);

    // Create order in org-shared -> emits order.created into outbox + EVENTS_QUEUE
    const created = await callJsonRpc(customEnv, sharedCtx!, "tools/call", {
      name: "create_order",
      arguments: {
        customer_id: "cust-1",
        order_date: "2026-12-05",
        items: [{ product_id: "prod-1", quantity: 1 }],
      },
    });
    expect(created.result.isError).not.toBe(true);
    const orderEvent = queuedEvents.find((e) => e.payload.eventType === "order.created");
    expect(orderEvent).toBeDefined();
    expect(orderEvent!.orgId).toBe("org-shared");

    const webhookCalls: Array<{ url: string; redirect?: RequestRedirect; eventId: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      webhookCalls.push({
        url: String(input),
        redirect: init?.redirect,
        eventId: (init?.headers as Record<string, string>)["X-Stockroom-Event-Id"],
      });
      return new Response("ok", { status: 200 });
    };

    // Deliver twice (at-least-once): second delivery must be deduplicated
    const d1 = await deliverEventToCompanySubscribers(env, orderEvent!, mockFetch);
    expect(d1.deliveredTo).toBe(1);
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0].redirect).toBe("manual");

    const d2 = await deliverEventToCompanySubscribers(env, orderEvent!, mockFetch);
    expect(d2.deliveredTo).toBe(0);
    expect(d2.deduplicated).toBe(1);
    expect(webhookCalls).toHaveLength(1);

    // Fallback list_recent_events shows event for org-shared, NOT org-enterprise
    const sharedRecent = await callJsonRpc(customEnv, sharedCtx!, "tools/call", {
      name: "list_recent_events",
      arguments: { limit: 10 },
    });
    expect(
      sharedRecent.result.structuredContent.events.some(
        (e: { eventId: string }) => e.eventId === orderEvent!.payload.eventId
      )
    ).toBe(true);

    const entRecent = await callJsonRpc(customEnv, entCtx!, "tools/call", {
      name: "list_recent_events",
      arguments: { limit: 10 },
    });
    expect(
      entRecent.result.structuredContent.events.some(
        (e: { eventId: string }) => e.eventId === orderEvent!.payload.eventId
      )
    ).toBe(false);
  });

  it("suppresses duplicate sales.threshold_reached alerts within the same month", async () => {
    const sharedCtx = await resolveTenantContext(env.AUTH_DB, "u-s15-shared", "org-shared");
    expect(sharedCtx).not.toBeNull();

    const mockFetch: typeof fetch = async () => new Response("ok", { status: 200 });
    const ev1 = createTenantEnvelope(sharedCtx!, {
      eventId: crypto.randomUUID(),
      eventType: "sales.threshold_reached" as const,
      orgId: "org-shared",
      occurredAt: new Date().toISOString(),
      data: { month: "2026-12", month_total: "55000.00", threshold: 50000 },
    });
    const ev2 = createTenantEnvelope(sharedCtx!, {
      eventId: crypto.randomUUID(),
      eventType: "sales.threshold_reached" as const,
      orgId: "org-shared",
      occurredAt: new Date().toISOString(),
      data: { month: "2026-12", month_total: "58000.00", threshold: 50000 },
    });

    const first = await deliverEventToCompanySubscribers(env, ev1, mockFetch);
    const second = await deliverEventToCompanySubscribers(env, ev2, mockFetch);
    expect(first.deliveredTo).toBe(1);
    expect(second.deliveredTo).toBe(0);
    expect(second.deduplicated).toBe(1);
  });
});
