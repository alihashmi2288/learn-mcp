import { resolveTenantContext, tenantKey, type TenantContext, type TenantEnvelope } from "./tenant";
import { getUserStateStub } from "./user-state";

export type BusinessEventType = "order.created" | "sales.threshold_reached";

/**
 * Small, actionable event payload:
 * - `order.created`: { order_id, order_total, customer_name } (never full PII)
 * - `sales.threshold_reached`: { month, month_total, threshold }
 */
export interface BusinessEventPayload {
  eventId: string;
  eventType: BusinessEventType;
  orgId: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

export type EventQueueMessage = TenantEnvelope<BusinessEventPayload>;

export class WebhookValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookValidationError";
  }
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Strict SSRF guard for webhook URLs:
 * - HTTPS only
 * - No private, loopback, link-local, or internal hostnames/IPs
 */
export function validateWebhookUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WebhookValidationError("Invalid webhook URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new WebhookValidationError("Webhook URL must use HTTPS.");
  }
  if (!parsed.hostname || isPrivateOrLocalHost(parsed.hostname)) {
    throw new WebhookValidationError(
      "Webhook URL cannot target localhost, private networks, or internal addresses."
    );
  }
  return parsed.toString();
}

export async function registerCompanySubscriber(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "userId">
): Promise<void> {
  const key = tenantKey(ctx, "event_subscribers");
  const existing = (await env.TENANT_KV.get<string[]>(key, "json")) ?? [];
  if (!existing.includes(ctx.userId)) {
    existing.push(ctx.userId);
    await env.TENANT_KV.put(key, JSON.stringify(existing));
  }
}

export async function getCompanySubscribers(env: Env, orgId: string): Promise<string[]> {
  const key = tenantKey({ orgId }, "event_subscribers");
  return (await env.TENANT_KV.get<string[]>(key, "json")) ?? [];
}

export async function deliverEventToCompanySubscribers(
  env: Env,
  envelope: EventQueueMessage,
  fetchImpl: typeof fetch = fetch
): Promise<{ deliveredTo: number; deduplicated: number }> {
  const { orgId, payload } = envelope;
  if (payload.orgId !== orgId) {
    return { deliveredTo: 0, deduplicated: 0 };
  }

  const subscriberUserIds = await getCompanySubscribers(env, orgId);
  let deliveredTo = 0;
  let deduplicated = 0;

  for (const userId of subscriberUserIds) {
    // Re-check membership so removed users or other-company users never receive events
    const liveMember = await resolveTenantContext(env.AUTH_DB, userId, orgId);
    if (!liveMember) continue;

    const stub = getUserStateStub(env, { orgId, userId });
    const subs = await stub.getSubscriptions();
    const matching = subs.filter(
      (s) => s.event_type === "*" || s.event_type === payload.eventType
    );
    if (matching.length === 0) continue;

    const recordRes = await stub.recordDeliveredEvent({
      eventId: payload.eventId,
      eventType: payload.eventType,
      payloadJson: JSON.stringify(payload),
      month: typeof payload.data.month === "string" ? payload.data.month : undefined,
      threshold: typeof payload.data.threshold === "number" ? payload.data.threshold : undefined,
    });

    if (!recordRes.inserted) {
      deduplicated++;
      continue;
    }

    deliveredTo++;

    for (const sub of matching) {
      if (sub.delivery_mode === "webhook" && sub.webhook_url) {
        try {
          const safeUrl = validateWebhookUrl(sub.webhook_url);
          await fetchImpl(safeUrl, {
            method: "POST",
            redirect: "manual",
            headers: {
              "Content-Type": "application/json",
              "X-Stockroom-Event-Id": payload.eventId,
              "X-Stockroom-Event-Type": payload.eventType,
            },
            body: JSON.stringify(payload),
          });
        } catch (err) {
          console.error(`Webhook delivery failed for ${userId}:`, err);
        }
      }
    }
  }

  return { deliveredTo, deduplicated };
}

export async function processEventsBatch(
  env: Env,
  batch: MessageBatch<EventQueueMessage>
): Promise<void> {
  if (batch.queue.endsWith("-dlq")) {
    for (const msg of batch.messages) {
      console.error("Event DLQ message:", msg.body.payload?.eventId);
      msg.ack();
    }
    return;
  }

  for (const msg of batch.messages) {
    try {
      await deliverEventToCompanySubscribers(env, msg.body);
      msg.ack();
    } catch (err) {
      console.error("Event batch error:", err);
      msg.retry();
    }
  }
}
