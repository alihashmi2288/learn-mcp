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
