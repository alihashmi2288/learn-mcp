import type { TenantContext } from "./tenant";

export type SpanTarget = "tool" | "db" | "queue" | "workflow" | "kv" | "do" | "ai";

export interface SpanRecord {
  ts: string;
  event: "span";
  target: SpanTarget;
  name: string;
  orgId: string;
  userId: string;
  durationMs: number;
  status: "ok" | "error";
  errorType?: string;
}

/**
 * Wraps an async operation (tool call, DB query, queue send, workflow trigger)
 * with a structured JSON span log. Never logs secrets, tokens, or PII.
 */
export async function withSpan<T>(
  target: SpanTarget,
  name: string,
  ctx: Pick<TenantContext, "orgId" | "userId"> | { orgId: string; userId: string },
  fn: () => Promise<T>
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await fn();
    const record: SpanRecord = {
      ts: new Date().toISOString(),
      event: "span",
      target,
      name,
      orgId: ctx.orgId,
      userId: ctx.userId,
      durationMs: Date.now() - startedAt,
      status: "ok",
    };
    console.log(JSON.stringify(record));
    return result;
  } catch (err) {
    const errorType = err instanceof Error ? err.name : "UnknownError";
    const record: SpanRecord = {
      ts: new Date().toISOString(),
      event: "span",
      target,
      name,
      orgId: ctx.orgId,
      userId: ctx.userId,
      durationMs: Date.now() - startedAt,
      status: "error",
      errorType,
    };
    console.error(JSON.stringify(record));
    throw err;
  }
}

export function buildHealthPayload(serviceName: string) {
  return {
    service: serviceName,
    status: "ok",
    timestamp: new Date().toISOString(),
    checks: {
      observability: "enabled",
      structuredLogging: true,
    },
  };
}
