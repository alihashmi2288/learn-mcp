import { DurableObject } from "cloudflare:workers";
import { resolveWebhookOrg } from "./db";
import { tenantObjectName, type TenantContext } from "./tenant";
import { routeTenant } from "./tenant-router";

export type PlanId = "free" | "pro" | "team";

export interface PlanSummary {
  orgId: string;
  organizationName: string;
  plan_id: PlanId;
  display_name: string;
  status: string;
  monthly_price_usd: number;
  monthly_tool_limit: number;
  monthly_report_limit: number;
  tool_calls_used: number;
  report_runs_used: number;
  period: string;
  chatgpt_listing_mode: boolean;
  upgrade_url: string | null;
}

interface UsageRecord {
  period: string;
  tool_calls: number;
  report_runs: number;
}

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

/**
 * Single-threaded per-company usage meter (named from org:<orgId>).
 * Guarantees concurrent requests cannot exceed the company's monthly limit.
 */
export class CompanyBilling extends DurableObject {
  private pending: Promise<unknown> = Promise.resolve();

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.pending.then(() => this.ctx.blockConcurrencyWhile(fn));
    this.pending = next.catch(() => {});
    return next;
  }

  private async loadUsage(): Promise<UsageRecord> {
    const period = currentPeriod();
    const stored = await this.ctx.storage.get<UsageRecord>("usage");
    if (!stored || stored.period !== period) {
      const fresh: UsageRecord = { period, tool_calls: 0, report_runs: 0 };
      await this.ctx.storage.put("usage", fresh);
      return fresh;
    }
    return stored;
  }

  async getUsage(): Promise<UsageRecord> {
    return this.serialize(() => this.loadUsage());
  }

  async consumeToolCall(
    limit: number,
    cost = 1
  ): Promise<{ allowed: boolean; used: number; limit: number; remaining: number; period: string }> {
    return this.serialize(async () => {
      const usage = await this.loadUsage();
      if (usage.tool_calls + cost > limit) {
        return {
          allowed: false,
          used: usage.tool_calls,
          limit,
          remaining: Math.max(0, limit - usage.tool_calls),
          period: usage.period,
        };
      }
      usage.tool_calls += cost;
      await this.ctx.storage.put("usage", usage);
      return {
        allowed: true,
        used: usage.tool_calls,
        limit,
        remaining: Math.max(0, limit - usage.tool_calls),
        period: usage.period,
      };
    });
  }

  async consumeReportRun(
    limit: number,
    cost = 1
  ): Promise<{ allowed: boolean; used: number; limit: number; remaining: number; period: string }> {
    return this.serialize(async () => {
      const usage = await this.loadUsage();
      if (usage.report_runs + cost > limit) {
        return {
          allowed: false,
          used: usage.report_runs,
          limit,
          remaining: Math.max(0, limit - usage.report_runs),
          period: usage.period,
        };
      }
      usage.report_runs += cost;
      await this.ctx.storage.put("usage", usage);
      return {
        allowed: true,
        used: usage.report_runs,
        limit,
        remaining: Math.max(0, limit - usage.report_runs),
        period: usage.period,
      };
    });
  }
}

export function getCompanyBillingStub(env: Env, orgId: string) {
  const id = env.COMPANY_BILLING.idFromName(tenantObjectName({ orgId }));
  return env.COMPANY_BILLING.get(id);
}

export function isChatGptListingMode(env: Env): boolean {
  return String((env as unknown as Record<string, unknown>).CHATGPT_LISTING_MODE ?? "false").toLowerCase() === "true";
}

export async function getActiveCompanyPlan(
  env: Env,
  authCtx: Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding" | "userId">
): Promise<{
  plan_id: PlanId;
  display_name: string;
  status: string;
  monthly_price_usd: number;
  monthly_tool_limit: number;
  monthly_report_limit: number;
}> {
  return routeTenant(env, authCtx, async (client) => {
    const res = await client.query<{
      plan_id: PlanId;
      display_name: string;
      status: string;
      monthly_price_usd: string;
      monthly_tool_limit: number;
      monthly_report_limit: number;
    }>(
      `SELECT bp.plan_id, bp.display_name, COALESCE(cs.status, 'active') AS status,
              bp.monthly_price_usd::text, bp.monthly_tool_limit, bp.monthly_report_limit
       FROM billing_plans bp
       LEFT JOIN company_subscriptions cs
         ON cs.org_id = $1 AND cs.plan_id = bp.plan_id
       WHERE bp.plan_id = COALESCE(
         (SELECT CASE WHEN status = 'active' THEN plan_id ELSE 'free' END
          FROM company_subscriptions WHERE org_id = $1),
         'free'
       )
       LIMIT 1`,
      [authCtx.orgId]
    );
    const row = res.rows[0];
    if (!row) {
      return {
        plan_id: "free",
        display_name: "Free Starter",
        status: "active",
        monthly_price_usd: 0,
        monthly_tool_limit: 100,
        monthly_report_limit: 5,
      };
    }
    return {
      plan_id: row.plan_id,
      display_name: row.display_name,
      status: row.status,
      monthly_price_usd: Number(row.monthly_price_usd),
      monthly_tool_limit: row.monthly_tool_limit,
      monthly_report_limit: row.monthly_report_limit,
    };
  });
}

export async function getCompanyPlanSummary(
  env: Env,
  authCtx: TenantContext,
  baseUrl?: string
): Promise<PlanSummary> {
  const plan = await getActiveCompanyPlan(env, authCtx);
  const stub = getCompanyBillingStub(env, authCtx.orgId);
  const usage = await stub.getUsage();
  const chatgptMode = isChatGptListingMode(env);
  const origin = baseUrl ?? env.BETTER_AUTH_URL ?? "https://learn-mcp-step-20.hashmi-ali2288.workers.dev";
  return {
    orgId: authCtx.orgId,
    organizationName: authCtx.orgName,
    plan_id: plan.plan_id,
    display_name: plan.display_name,
    status: plan.status,
    monthly_price_usd: plan.monthly_price_usd,
    monthly_tool_limit: plan.monthly_tool_limit,
    monthly_report_limit: plan.monthly_report_limit,
    tool_calls_used: usage.tool_calls,
    report_runs_used: usage.report_runs,
    period: usage.period,
    chatgpt_listing_mode: chatgptMode,
    upgrade_url: chatgptMode ? null : `${origin.replace(/\/$/, "")}/billing/upgrade?plan=pro`,
  };
}

export async function enforcePlanAndConsumeToolCall(
  env: Env,
  authCtx: TenantContext,
  cost = 1
): Promise<
  | { allowed: true; remaining: number; limit: number }
  | { allowed: false; errorResult: { isError: true; content: Array<{ type: "text"; text: string }> } }
> {
  const plan = await getActiveCompanyPlan(env, authCtx);
  const stub = getCompanyBillingStub(env, authCtx.orgId);
  const check = await stub.consumeToolCall(plan.monthly_tool_limit, cost);
  if (check.allowed) {
    return { allowed: true, remaining: check.remaining, limit: check.limit };
  }

  const chatgptMode = isChatGptListingMode(env);
  const upgradeNote = chatgptMode
    ? "Please contact your workspace administrator regarding your plan limits."
    : `Upgrade your plan outside the chat using upgrade_plan or visit ${(env.BETTER_AUTH_URL ?? "https://learn-mcp-step-20.hashmi-ali2288.workers.dev").replace(/\/$/, "")}/billing/upgrade?plan=pro`;

  return {
    allowed: false,
    errorResult: {
      isError: true,
      content: [
        {
          type: "text",
          text: `Monthly tool call limit reached (${check.used}/${check.limit} on ${plan.display_name} plan for ${check.period}). ${upgradeNote}`,
        },
      ],
    },
  };
}

export async function createCheckoutSessionForOrg(
  env: Env,
  authCtx: TenantContext,
  targetPlan: "pro" | "team",
  origin: string
): Promise<{ session_id: string; checkout_url: string; target_plan: "pro" | "team" }> {
  const stripeKey = (env as unknown as Record<string, string | undefined>).STRIPE_SECRET_KEY;
  const priceId =
    targetPlan === "team"
      ? ((env as unknown as Record<string, string | undefined>).STRIPE_PRICE_TEAM ?? "price_test_team")
      : ((env as unknown as Record<string, string | undefined>).STRIPE_PRICE_PRO ?? "price_test_pro");

  let sessionId = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;
  let checkoutUrl = `${origin.replace(/\/$/, "")}/billing/test-checkout?session_id=${encodeURIComponent(sessionId)}&plan=${targetPlan}`;

  if (stripeKey && stripeKey.startsWith("sk_test_") && !stripeKey.includes("replace_with")) {
    const body = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: `${origin.replace(/\/$/, "")}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin.replace(/\/$/, "")}/billing/cancel`,
      client_reference_id: authCtx.orgId,
    });
    const resp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { id?: string; url?: string };
      if (data.id && data.url) {
        sessionId = data.id;
        checkoutUrl = data.url;
      }
    }
  }

  await routeTenant(env, authCtx, async (client) => {
    await client.query(
      `INSERT INTO checkout_sessions (session_id, org_id, target_plan_id, created_by_user_id, status)
       VALUES ($1, $2, $3, $4, 'open')`,
      [sessionId, authCtx.orgId, targetPlan, authCtx.userId]
    );
  });

  return { session_id: sessionId, checkout_url: checkoutUrl, target_plan: targetPlan };
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyStripeSignature(
  payload: string,
  sigHeader: string | null,
  secret: string
): Promise<boolean> {
  if (!sigHeader || !secret) return false;
  const parts = sigHeader.split(",").map((p) => p.trim());
  const timestamp = parts.find((p) => p.startsWith("t="))?.slice(2);
  const v1Sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!timestamp || v1Sigs.length === 0) return false;

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - tsNum);
  if (ageSeconds > 300) return false;

  const signedPayload = `${timestamp}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedPayload));
  const expectedHex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return v1Sigs.some((sig) => timingSafeEqualHex(sig.toLowerCase(), expectedHex));
}

export interface StripeEventPayload {
  id: string;
  type: string;
  created: number;
  data: {
    object: {
      id?: string;
      customer?: string;
      subscription?: string;
      status?: string;
      metadata?: Record<string, string>;
    };
  };
}

export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  const secret = (env as unknown as Record<string, string | undefined>).STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return new Response(JSON.stringify({ error: "STRIPE_WEBHOOK_SECRET not configured" }), { status: 500 });
  }
  const rawBody = await request.text();
  const sigHeader = request.headers.get("stripe-signature");
  const valid = await verifyStripeSignature(rawBody, sigHeader, secret);
  if (!valid) {
    return new Response(JSON.stringify({ error: "Invalid Stripe signature" }), { status: 400 });
  }

  let event: StripeEventPayload;
  try {
    event = JSON.parse(rawBody) as StripeEventPayload;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON payload" }), { status: 400 });
  }

  const obj = event.data?.object ?? {};
  const sessionId = event.type === "checkout.session.completed" ? (obj.id ?? null) : null;
  const subscriptionId =
    event.type === "checkout.session.completed" ? (obj.subscription ?? null) : (obj.id ?? null);

  // Resolve org_id strictly from server-recorded session/subscription (never from metadata)
  const sharedConn = env.HYPERDRIVE?.connectionString ?? (env as unknown as Record<string, string | undefined>).DATABASE_URL;
  const entConn =
    env.HYPERDRIVE_ENTERPRISE?.connectionString ??
    (env as unknown as Record<string, string | undefined>).ENTERPRISE_DATABASE_URL;

  let orgId: string | null = null;
  if (sharedConn) {
    orgId = await resolveWebhookOrg(sharedConn, { sessionId, subscriptionId });
  }
  if (!orgId && entConn) {
    orgId = await resolveWebhookOrg(entConn, { sessionId, subscriptionId });
  }
  if (!orgId) {
    return new Response(JSON.stringify({ received: true, ignored_unknown_org: true }), { status: 200 });
  }

  const tenantRow = await env.AUTH_DB.prepare(
    `SELECT tier, hyperdrive_binding FROM tenants WHERE org_id = ? LIMIT 1`
  )
    .bind(orgId)
    .first<{ tier: "shared" | "dedicated"; hyperdrive_binding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE" }>();

  const tenantCtx = {
    orgId,
    tier: tenantRow?.tier ?? "shared",
    hyperdriveBinding: (tenantRow?.hyperdrive_binding ?? "HYPERDRIVE") as "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE",
    userId: "stripe-webhook",
  };

  const outcome = await routeTenant(env, tenantCtx, async (client) => {
    const insEvent = await client.query(
      `INSERT INTO stripe_webhook_events (event_id, org_id, event_type, event_created)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (event_id) DO NOTHING`,
      [event.id, orgId, event.type, event.created]
    );
    if (insEvent.rowCount === 0) {
      return { received: true, duplicate: true };
    }

    const existingSub = await client.query<{ last_event_created: number; plan_id: PlanId }>(
      `SELECT last_event_created, plan_id FROM company_subscriptions WHERE org_id = $1`,
      [orgId]
    );
    const lastCreated = existingSub.rows[0]?.last_event_created ?? 0;
    if (event.created < lastCreated) {
      return { received: true, ignored_stale: true };
    }

    if (event.type === "checkout.session.completed" && sessionId) {
      const sessRes = await client.query<{ target_plan_id: PlanId }>(
        `UPDATE checkout_sessions SET status = 'completed'
         WHERE org_id = $1 AND session_id = $2
         RETURNING target_plan_id`,
        [orgId, sessionId]
      );
      const targetPlan = sessRes.rows[0]?.target_plan_id ?? "pro";
      await client.query(
        `INSERT INTO company_subscriptions (org_id, plan_id, status, stripe_customer_id, stripe_subscription_id, last_event_created, updated_at)
         VALUES ($1, $2, 'active', $3, $4, $5, NOW())
         ON CONFLICT (org_id) DO UPDATE SET
           plan_id = EXCLUDED.plan_id,
           status = 'active',
           stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, company_subscriptions.stripe_customer_id),
           stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, company_subscriptions.stripe_subscription_id),
           last_event_created = EXCLUDED.last_event_created,
           updated_at = NOW()`,
        [orgId, targetPlan, obj.customer ?? null, obj.subscription ?? null, event.created]
      );
      return { received: true, plan_id: targetPlan, status: "active" };
    }

    if (event.type === "customer.subscription.deleted") {
      await client.query(
        `UPDATE company_subscriptions
         SET plan_id = 'free', status = 'canceled', last_event_created = $2, updated_at = NOW()
         WHERE org_id = $1`,
        [orgId, event.created]
      );
      return { received: true, plan_id: "free", status: "canceled" };
    }

    if (event.type === "customer.subscription.updated") {
      const nextStatus = obj.status === "past_due" ? "past_due" : obj.status === "canceled" ? "canceled" : "active";
      await client.query(
        `UPDATE company_subscriptions
         SET status = $2, last_event_created = $3, updated_at = NOW()
         WHERE org_id = $1`,
        [orgId, nextStatus, event.created]
      );
      return { received: true, status: nextStatus };
    }

    return { received: true };
  });

  return new Response(JSON.stringify(outcome), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
