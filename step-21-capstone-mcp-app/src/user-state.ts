import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

export interface PoDraftLine {
  product_id: string;
  quantity: number;
}

export interface PoDraft {
  draft_id: string;
  supplier_id: string | null;
  notes: string;
  items: PoDraftLine[];
  updated_at: string;
}

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 20;

/**
 * Per-company, per-user Durable Object (`org:<orgId>:user:<userId>`) for
 * multi-turn purchase-order drafts and atomic 20/min write rate limiting.
 */
export class UserState extends DurableObject {
  private pending: Promise<unknown> = Promise.resolve();

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.pending.then(() => this.ctx.blockConcurrencyWhile(fn));
    this.pending = next.catch(() => {});
    return next;
  }

  async checkWriteRateLimit(): Promise<{ allowed: boolean; remaining: number }> {
    return this.serialize(async () => {
      const now = Date.now();
      const timestamps = ((await this.ctx.storage.get<number[]>("write_timestamps")) ?? []).filter(
        (t) => now - t < RATE_LIMIT_WINDOW_MS
      );
      if (timestamps.length >= RATE_LIMIT_MAX) {
        await this.ctx.storage.put("write_timestamps", timestamps);
        return { allowed: false, remaining: 0 };
      }
      timestamps.push(now);
      await this.ctx.storage.put("write_timestamps", timestamps);
      return { allowed: true, remaining: RATE_LIMIT_MAX - timestamps.length };
    });
  }

  async getDraft(): Promise<PoDraft | null> {
    return this.serialize(async () => {
      const draft = await this.ctx.storage.get<PoDraft>("po_draft");
      if (!draft) return null;
      if (Date.now() - Date.parse(draft.updated_at) > DRAFT_TTL_MS) {
        await this.ctx.storage.delete("po_draft");
        return null;
      }
      return draft;
    });
  }

  async addToDraft(input: {
    supplier_id?: string;
    notes?: string;
    items?: PoDraftLine[];
  }): Promise<PoDraft> {
    return this.serialize(async () => {
      const existing = await this.ctx.storage.get<PoDraft>("po_draft");
      const draft: PoDraft = existing ?? {
        draft_id: `PO-DRAFT-${crypto.randomUUID().slice(0, 8)}`,
        supplier_id: null,
        notes: "",
        items: [],
        updated_at: new Date().toISOString(),
      };
      if (input.supplier_id !== undefined) draft.supplier_id = input.supplier_id;
      if (input.notes !== undefined) draft.notes = input.notes;
      if (input.items) {
        for (const item of input.items) {
          const found = draft.items.find((l) => l.product_id === item.product_id);
          if (found) {
            found.quantity += item.quantity;
          } else {
            draft.items.push({ product_id: item.product_id, quantity: item.quantity });
          }
        }
      }
      draft.updated_at = new Date().toISOString();
      await this.ctx.storage.put("po_draft", draft);
      return draft;
    });
  }

  async clearDraft(): Promise<{ cleared: boolean }> {
    return this.serialize(async () => {
      const existed = (await this.ctx.storage.get("po_draft")) !== undefined;
      await this.ctx.storage.delete("po_draft");
      return { cleared: existed };
    });
  }
}

export function getUserStateStub(env: Env, authCtx: Pick<TenantContext, "orgId" | "userId">) {
  const id = env.USER_STATE.idFromName(tenantObjectName(authCtx, authCtx.userId));
  return env.USER_STATE.get(id);
}

export async function enforceWriteRateLimit(
  env: Env,
  authCtx: Pick<TenantContext, "orgId" | "userId">
): Promise<{ isError: true; content: Array<{ type: "text"; text: string }> } | null> {
  const stub = getUserStateStub(env, authCtx);
  const res = await stub.checkWriteRateLimit();
  if (!res.allowed) {
    return {
      isError: true,
      content: [{ type: "text", text: "Rate limit exceeded (max 20 write calls per minute per user)." }],
    };
  }
  return null;
}
