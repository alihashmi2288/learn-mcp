import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

export const WRITE_RATE_LIMIT = 20;
export const WRITE_RATE_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface DraftOrderItem {
  product_id: string;
  quantity: number;
}

export interface DraftOrder {
  draft_id: string;
  customer_id: string | null;
  order_date: string | null;
  status: string;
  items: DraftOrderItem[];
  updated_at: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
  resetAtIso: string;
}

export interface EventSubscription {
  id: string;
  event_type: string;
  delivery_mode: string;
  webhook_url: string | null;
  created_at: number;
}

export interface DeliveredEventRecord {
  event_id: string;
  event_type: string;
  payload_json: string;
  received_at: number;
}

interface DraftRow {
  [key: string]: SqlStorageValue;
  draft_id: string;
  customer_id: string | null;
  order_date: string | null;
  status: string;
  items_json: string;
  updated_at: number;
  submitted_order_json: string | null;
}

/**
 * Per-user Durable Object storing a multi-call draft order and an exact
 * per-user sliding-window write rate limit. Named from the verified
 * company and user IDs (`org:<orgId>:user_<userId>`), never from tool input.
 */
export class UserState extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_order (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          draft_id TEXT NOT NULL,
          customer_id TEXT,
          order_date TEXT,
          status TEXT NOT NULL DEFAULT 'confirmed',
          items_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL,
          submitted_order_json TEXT
        );
        CREATE TABLE IF NOT EXISTS rate_limit_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rate_limit_ts ON rate_limit_events(ts);
        CREATE TABLE IF NOT EXISTS event_subscriptions (
          id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          delivery_mode TEXT NOT NULL,
          webhook_url TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sent_thresholds (
          month TEXT PRIMARY KEY,
          threshold_amount REAL NOT NULL,
          sent_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS delivered_events (
          event_id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          received_at INTEGER NOT NULL
        );
      `);
    });
  }

  /**
   * Sliding-window rate limit: at most 20 write-tool calls per user per minute.
   * Because each Durable Object processes requests sequentially, simultaneous
   * calls cannot both read a stale count.
   */
  async checkAndConsumeWriteRateLimit(nowMs: number = Date.now()): Promise<RateLimitResult> {
    const windowStart = nowMs - WRITE_RATE_WINDOW_MS;
    this.ctx.storage.sql.exec(`DELETE FROM rate_limit_events WHERE ts <= ?`, windowStart);

    const countRow = this.ctx.storage.sql
      .exec<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM rate_limit_events`)
      .one();
    const count = Number(countRow.cnt ?? 0);

    if (count >= WRITE_RATE_LIMIT) {
      const oldestRow = this.ctx.storage.sql
        .exec<{ oldest: number | null }>(`SELECT MIN(ts) AS oldest FROM rate_limit_events`)
        .one();
      const oldestTs = Number(oldestRow.oldest ?? nowMs);
      const resetAtMs = oldestTs + WRITE_RATE_WINDOW_MS;
      const retryAfterMs = Math.max(1000, resetAtMs - nowMs);
      return {
        allowed: false,
        count,
        limit: WRITE_RATE_LIMIT,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        resetAtIso: new Date(resetAtMs).toISOString(),
      };
    }

    this.ctx.storage.sql.exec(`INSERT INTO rate_limit_events (ts) VALUES (?)`, nowMs);
    return {
      allowed: true,
      count: count + 1,
      limit: WRITE_RATE_LIMIT,
      retryAfterSeconds: 0,
      resetAtIso: new Date(nowMs + WRITE_RATE_WINDOW_MS).toISOString(),
    };
  }

  async getDraft(): Promise<DraftOrder | null> {
    const rows = this.ctx.storage.sql
      .exec<DraftRow>(`SELECT * FROM draft_order WHERE id = 1`)
      .toArray();
    if (rows.length === 0) return null;
    const row = rows[0];
    const items = JSON.parse(row.items_json) as DraftOrderItem[];
    return {
      draft_id: row.draft_id,
      customer_id: row.customer_id,
      order_date: row.order_date,
      status: row.status,
      items,
      updated_at: Number(row.updated_at),
    };
  }

  async addToDraft(input: {
    customer_id?: string;
    order_date?: string;
    status?: string;
    items?: DraftOrderItem[];
    nowMs?: number;
  }): Promise<DraftOrder> {
    const now = input.nowMs ?? Date.now();
    const rows = this.ctx.storage.sql
      .exec<DraftRow>(`SELECT * FROM draft_order WHERE id = 1`)
      .toArray();

    const existing = rows[0];
    const draftId = existing?.draft_id ?? crypto.randomUUID();
    const customerId = input.customer_id ?? existing?.customer_id ?? null;
    const orderDate = input.order_date ?? existing?.order_date ?? null;
    const status = input.status ?? existing?.status ?? "confirmed";
    const items: DraftOrderItem[] = existing ? (JSON.parse(existing.items_json) as DraftOrderItem[]) : [];

    if (input.items) {
      for (const incoming of input.items) {
        const found = items.find((i) => i.product_id === incoming.product_id);
        if (found) {
          found.quantity += incoming.quantity;
        } else {
          items.push({ product_id: incoming.product_id, quantity: incoming.quantity });
        }
      }
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO draft_order (id, draft_id, customer_id, order_date, status, items_json, updated_at, submitted_order_json)
       VALUES (1, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET
         draft_id = excluded.draft_id,
         customer_id = excluded.customer_id,
         order_date = excluded.order_date,
         status = excluded.status,
         items_json = excluded.items_json,
         updated_at = excluded.updated_at,
         submitted_order_json = NULL`,
      draftId,
      customerId,
      orderDate,
      status,
      JSON.stringify(items),
      now
    );

    await this.ctx.storage.setAlarm(Math.max(Date.now() + 5000, now + DRAFT_TTL_MS));

    return {
      draft_id: draftId,
      customer_id: customerId,
      order_date: orderDate,
      status,
      items,
      updated_at: now,
    };
  }

  async getSubmittedOrder(draftId: string): Promise<string | null> {
    const rows = this.ctx.storage.sql
      .exec<{ draft_id: string; submitted_order_json: string | null }>(
        `SELECT draft_id, submitted_order_json FROM draft_order WHERE id = 1`
      )
      .toArray();
    if (rows.length === 0) return null;
    if (rows[0].draft_id !== draftId) return null;
    return rows[0].submitted_order_json;
  }

  async markDraftSubmitted(draftId: string, orderSummaryJson: string): Promise<void> {
    this.ctx.storage.sql.exec(
      `UPDATE draft_order SET submitted_order_json = ? WHERE id = 1 AND draft_id = ?`,
      orderSummaryJson,
      draftId
    );
  }

  async clearDraft(): Promise<{ cleared: boolean }> {
    const existing = this.ctx.storage.sql
      .exec<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM draft_order WHERE id = 1`)
      .one();
    this.ctx.storage.sql.exec(`DELETE FROM draft_order WHERE id = 1`);
    await this.ctx.storage.deleteAlarm();
    return { cleared: Number(existing.cnt ?? 0) > 0 };
  }

  async alarm(): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<{ updated_at: number }>(`SELECT updated_at FROM draft_order WHERE id = 1`)
      .toArray();
    if (rows.length === 0) return;

    const updatedAt = Number(rows[0].updated_at);
    const expireAt = updatedAt + DRAFT_TTL_MS;
    if (Date.now() >= expireAt) {
      this.ctx.storage.sql.exec(`DELETE FROM draft_order WHERE id = 1`);
    } else {
      await this.ctx.storage.setAlarm(expireAt);
    }
  }

  async subscribeEvent(input: {
    eventType: string;
    deliveryMode: string;
    webhookUrl?: string | null;
  }): Promise<EventSubscription> {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO event_subscriptions (id, event_type, delivery_mode, webhook_url, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      id,
      input.eventType,
      input.deliveryMode,
      input.webhookUrl ?? null,
      now
    );
    return {
      id,
      event_type: input.eventType,
      delivery_mode: input.deliveryMode,
      webhook_url: input.webhookUrl ?? null,
      created_at: now,
    };
  }

  async unsubscribeEvent(subscriptionId: string): Promise<{ removed: boolean }> {
    const existing = this.ctx.storage.sql
      .exec<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM event_subscriptions WHERE id = ?`, subscriptionId)
      .one();
    this.ctx.storage.sql.exec(`DELETE FROM event_subscriptions WHERE id = ?`, subscriptionId);
    return { removed: Number(existing.cnt ?? 0) > 0 };
  }

  async getSubscriptions(): Promise<EventSubscription[]> {
    return this.ctx.storage.sql
      .exec<{
        [key: string]: SqlStorageValue;
        id: string;
        event_type: string;
        delivery_mode: string;
        webhook_url: string | null;
        created_at: number;
      }>(`SELECT id, event_type, delivery_mode, webhook_url, created_at FROM event_subscriptions ORDER BY created_at DESC`)
      .toArray()
      .map((r) => ({
        id: r.id,
        event_type: r.event_type,
        delivery_mode: r.delivery_mode,
        webhook_url: r.webhook_url,
        created_at: Number(r.created_at),
      }));
  }

  async recordDeliveredEvent(input: {
    eventId: string;
    eventType: string;
    payloadJson: string;
    month?: string;
    threshold?: number;
  }): Promise<{ inserted: boolean; skippedDuplicateThreshold: boolean }> {
    if (input.eventType === "sales.threshold_reached" && input.month) {
      const existingMonth = this.ctx.storage.sql
        .exec<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM sent_thresholds WHERE month = ?`, input.month)
        .one();
      if (Number(existingMonth.cnt ?? 0) > 0) {
        // Still record eventId if not already seen? No, suppress duplicate threshold alert for this month
        return { inserted: false, skippedDuplicateThreshold: true };
      }
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO sent_thresholds (month, threshold_amount, sent_at) VALUES (?, ?, ?)`,
        input.month,
        input.threshold ?? 0,
        Date.now()
      );
    }

    const before = this.ctx.storage.sql
      .exec<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM delivered_events WHERE event_id = ?`, input.eventId)
      .one();
    if (Number(before.cnt ?? 0) > 0) {
      return { inserted: false, skippedDuplicateThreshold: false };
    }

    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO delivered_events (event_id, event_type, payload_json, received_at)
       VALUES (?, ?, ?, ?)`,
      input.eventId,
      input.eventType,
      input.payloadJson,
      Date.now()
    );
    return { inserted: true, skippedDuplicateThreshold: false };
  }

  async listRecentEvents(limit = 20): Promise<DeliveredEventRecord[]> {
    const safeLimit = Math.max(1, Math.min(50, limit));
    return this.ctx.storage.sql
      .exec<{
        [key: string]: SqlStorageValue;
        event_id: string;
        event_type: string;
        payload_json: string;
        received_at: number;
      }>(`SELECT event_id, event_type, payload_json, received_at FROM delivered_events ORDER BY received_at DESC LIMIT ?`, safeLimit)
      .toArray()
      .map((r) => ({
        event_id: r.event_id,
        event_type: r.event_type,
        payload_json: r.payload_json,
        received_at: Number(r.received_at),
      }));
  }
}

export function getUserStateObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantObjectName(ctx, `user:${ctx.userId}`);
}

export function getUserStateStub(
  env: { USER_STATE: DurableObjectNamespace<UserState> },
  ctx: Pick<TenantContext, "orgId" | "userId">
): DurableObjectStub<UserState> {
  const objectName = getUserStateObjectName(ctx);
  const id = env.USER_STATE.idFromName(objectName);
  return env.USER_STATE.get(id);
}

export async function enforceWriteRateLimit(
  env: { USER_STATE?: DurableObjectNamespace<UserState> },
  ctx: Pick<TenantContext, "orgId" | "userId">
): Promise<{ isError: true; content: Array<{ type: "text"; text: string }> } | null> {
  if (!env.USER_STATE) return null;
  const stub = getUserStateStub(
    env as { USER_STATE: DurableObjectNamespace<UserState> },
    ctx
  );
  const result = await stub.checkAndConsumeWriteRateLimit();
  if (result.allowed) return null;

  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `Rate limit exceeded: you have used ${result.count}/${result.limit} write-tool calls in the last minute. Retrying immediately will fail — please wait ${result.retryAfterSeconds} second(s) and try again after ${result.resetAtIso}.`,
      },
    ],
  };
}
