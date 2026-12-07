/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { getCompanyBillingStub, handleStripeWebhook } from "../src/billing";
import { processImportBatch } from "../src/imports";
import { publishReportWithAuthorityCheck } from "../src/workflows";
import { createTenantEnvelope, resolveTenantContext } from "../src/tenant";
import { routeTenant } from "../src/tenant-router";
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

async function signStripePayload(payload: string, secret: string): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  const hex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${ts},v1=${hex}`;
}

async function callMcpForUser(
  userId: string,
  orgId: string,
  method: string,
  params: Record<string, unknown>,
  overrideEnv: Env = env
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(overrideEnv.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error(`Missing tenant for ${userId} in ${orgId}`);

  const handler = createMcpHandler(() => buildServer(overrideEnv, tenant), { route: "/mcp" });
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
    overrideEnv,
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

const WEBHOOK_SECRET = "whsec_test_billing_secret_step20";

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
    .bind("u-s20-admin-a", "Admin A", "admina@s20.test", now, now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-s20-member-a", "Member A", "membera@s20.test", now, now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-s20-admin-b", "Admin B", "adminb@s20.test", now, now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-s20-a", "Billing Co A", "billing-co-a", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-s20-b", "Billing Co B", "billing-co-b", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-s20-a", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-s20-b", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-s20-aa", "org-s20-a", "u-s20-admin-a", "admin", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-s20-ma", "org-s20-a", "u-s20-member-a", "member", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-s20-ab", "org-s20-b", "u-s20-admin-b", "admin", now)
    .run();
});

describe("Step 20: Billing, Stripe Webhooks, Concurrency & Distribution", () => {
  it("refuses upgrade_plan when called by a non-admin member", async () => {
    const res = await callMcpForUser("u-s20-member-a", "org-s20-a", "tools/call", {
      name: "upgrade_plan",
      arguments: { plan: "pro" },
    });
    const out = res.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toContain("Refused:");
  });

  it("binds checkout session strictly to recorded org, handles duplicates idempotently, and ignores stale out-of-order events", async () => {
    const testEnv = { ...env, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET } as Env;

    // 1. Admin A starts a checkout session for org-s20-a -> Pro
    const upRes = await callMcpForUser(
      "u-s20-admin-a",
      "org-s20-a",
      "tools/call",
      { name: "upgrade_plan", arguments: { plan: "pro" } },
      testEnv
    );
    const upOut = upRes.result as {
      isError?: boolean;
      structuredContent: {
        status: string;
        session_id: string;
        elicitation: { mode: string; url: string };
      };
    };
    expect(upOut.isError).not.toBe(true);
    expect(upOut.structuredContent.status).toBe("input_required");
    expect(upOut.structuredContent.elicitation.mode).toBe("url");

    const sessionId = upOut.structuredContent.session_id;
    const subId = `sub_test_${crypto.randomUUID().slice(0, 8)}`;

    // 2. Spoofed metadata naming org-s20-b must NOT change org-s20-b's plan!
    const completedBody = JSON.stringify({
      id: `evt_completed_${crypto.randomUUID().slice(0, 8)}`,
      type: "checkout.session.completed",
      created: 2000,
      data: {
        object: {
          id: sessionId,
          customer: "cus_test_a",
          subscription: subId,
          metadata: { org_id: "org-s20-b" },
        },
      },
    });
    const sig1 = await signStripePayload(completedBody, WEBHOOK_SECRET);
    const wh1 = await handleStripeWebhook(
      new Request("https://example.com/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": sig1 },
        body: completedBody,
      }),
      testEnv
    );
    expect(wh1.status).toBe(200);
    const wh1Json = (await wh1.json()) as { plan_id?: string };
    expect(wh1Json.plan_id).toBe("pro");

    // Verify org-s20-a is Pro while org-s20-b remains Free
    const planA = await callMcpForUser("u-s20-admin-a", "org-s20-a", "tools/call", {
      name: "get_my_plan",
      arguments: {},
    });
    const planB = await callMcpForUser("u-s20-admin-b", "org-s20-b", "tools/call", {
      name: "get_my_plan",
      arguments: {},
    });
    expect((planA.result as { structuredContent: { plan_id: string } }).structuredContent.plan_id).toBe("pro");
    expect((planB.result as { structuredContent: { plan_id: string } }).structuredContent.plan_id).toBe("free");

    // 3. Duplicate delivery of the exact same event_id does nothing
    const sigDup = await signStripePayload(completedBody, WEBHOOK_SECRET);
    const whDup = await handleStripeWebhook(
      new Request("https://example.com/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": sigDup },
        body: completedBody,
      }),
      testEnv
    );
    expect(((await whDup.json()) as { duplicate?: boolean }).duplicate).toBe(true);

    // 4. Older event (created: 1000 < 2000) arriving late does NOT downgrade org-s20-a
    const staleBody = JSON.stringify({
      id: `evt_stale_${crypto.randomUUID().slice(0, 8)}`,
      type: "customer.subscription.deleted",
      created: 1000,
      data: { object: { id: subId } },
    });
    const sigStale = await signStripePayload(staleBody, WEBHOOK_SECRET);
    const whStale = await handleStripeWebhook(
      new Request("https://example.com/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": sigStale },
        body: staleBody,
      }),
      testEnv
    );
    expect(((await whStale.json()) as { ignored_stale?: boolean }).ignored_stale).toBe(true);
    const planAAfterStale = await callMcpForUser("u-s20-admin-a", "org-s20-a", "tools/call", {
      name: "get_my_plan",
      arguments: {},
    });
    expect((planAAfterStale.result as { structuredContent: { plan_id: string } }).structuredContent.plan_id).toBe("pro");
  });

  it("prevents 20 concurrent calls from exceeding the Durable Object usage limit", async () => {
    const stub = getCompanyBillingStub(env, "org-s20-concurrency-test");
    const results = await Promise.all(
      Array.from({ length: 20 }, () => stub.consumeToolCall(7, 1))
    );
    const allowedCount = results.filter((r) => r.allowed).length;
    const deniedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(7);
    expect(deniedCount).toBe(13);
  });

  it("stops queued imports and reports at runtime check when subscription is canceled", async () => {
    const testEnv = { ...env, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET } as Env;
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s20-admin-b", "org-s20-b");
    if (!adminCtx) throw new Error("Missing adminCtx");

    const importId = `imp-cancel-${crypto.randomUUID().slice(0, 8)}`;
    const reportId = `rep-cancel-${crypto.randomUUID().slice(0, 8)}`;
    const subId = `sub_cancel_${crypto.randomUUID().slice(0, 8)}`;

    await routeTenant(env, adminCtx, async (client) => {
      await client.query(
        `INSERT INTO company_subscriptions (org_id, plan_id, status, stripe_subscription_id, last_event_created)
         VALUES ($1, 'pro', 'active', $2, 100)
         ON CONFLICT (org_id) DO UPDATE SET plan_id = 'pro', status = 'active', stripe_subscription_id = $2, last_event_created = 100`,
        ["org-s20-b", subId]
      );
      await client.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 1)`,
        ["org-s20-b", importId, "u-s20-admin-b"]
      );
      await client.query(
        `INSERT INTO reports (org_id, run_id, user_id, year, months, status, current_step, progress_percent)
         VALUES ($1, $2, $3, 2026, 12, 'awaiting_approval', 'awaiting_approval', 60)`,
        ["org-s20-b", reportId, "u-s20-admin-b"]
      );
    });

    // Deliver subscription cancellation webhook
    const cancelBody = JSON.stringify({
      id: `evt_cancel_${crypto.randomUUID().slice(0, 8)}`,
      type: "customer.subscription.deleted",
      created: 500,
      data: { object: { id: subId } },
    });
    const sigCancel = await signStripePayload(cancelBody, WEBHOOK_SECRET);
    const whCancel = await handleStripeWebhook(
      new Request("https://example.com/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": sigCancel },
        body: cancelBody,
      }),
      testEnv
    );
    expect(whCancel.status).toBe(200);

    // Queued import stops at runtime check
    let acked = false;
    await processImportBatch(env, {
      queue: "learn-mcp-step-20-order-imports",
      messages: [
        {
          id: "m1",
          timestamp: new Date(),
          attempts: 1,
          body: createTenantEnvelope(adminCtx, {
            importId,
            rows: [{ rowNumber: 1, customer_id: "cust-1", product_id: "prod-1", quantity: 2 }],
          }),
          ack() {
            acked = true;
          },
          retry() {},
        },
      ],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<never>);
    expect(acked).toBe(true);

    // Queued report approval stops at runtime check
    const repOutcome = await publishReportWithAuthorityCheck(env, {
      orgId: "org-s20-b",
      starterUserId: "u-s20-admin-b",
      approverUserId: "u-s20-admin-b",
      runId: reportId,
    });
    expect(repOutcome.published).toBe(false);
    expect(repOutcome.refused_reason).toContain("Subscription canceled");
  });

  it("hides upgrade links when CHATGPT_LISTING_MODE=true", async () => {
    const cgEnv = { ...env, CHATGPT_LISTING_MODE: "true" } as unknown as Env;
    const res = await callMcpForUser("u-s20-admin-b", "org-s20-b", "tools/call", {
      name: "get_my_plan",
      arguments: {},
    }, cgEnv);
    const sc = (res.result as { structuredContent: { chatgpt_listing_mode: boolean; upgrade_url: string | null } })
      .structuredContent;
    expect(sc.chatgpt_listing_mode).toBe(true);
    expect(sc.upgrade_url).toBeNull();
  });
});
