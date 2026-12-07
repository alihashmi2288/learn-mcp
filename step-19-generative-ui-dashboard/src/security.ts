import { createRequestStateCodec, requireScopes } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";

export interface TokenClaims {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  sub?: string;
  scope?: string;
}

export class TokenValidationError extends Error {
  status: 401 | 403;
  constructor(message: string, status: 401 | 403 = 401) {
    super(message);
    this.name = "TokenValidationError";
    this.status = status;
  }
}

/**
 * Verifies issuer, audience (must match this MCP server's `/mcp` resource URL),
 * and expiry on a decoded bearer token payload.
 */
export function verifyTokenClaims(
  claims: TokenClaims,
  expectedIssuer: string,
  expectedAudience: string,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): void {
  if (!claims.iss || claims.iss !== expectedIssuer) {
    throw new TokenValidationError(`Invalid token issuer: expected ${expectedIssuer}.`, 401);
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!audiences.includes(expectedAudience)) {
    throw new TokenValidationError(
      `Invalid token audience: token was not issued for ${expectedAudience}.`,
      403
    );
  }
  if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) {
    throw new TokenValidationError("Token has expired.", 401);
  }
}

/**
 * Wraps MCP SDK v2's `requireScopes` for per-tool scope enforcement.
 * Returns null if authorized, or a clear 403-equivalent error string if missing scopes.
 */
export async function checkRequiredScopes(
  activeScopes: string[],
  ...needed: string[]
): Promise<{ allowed: true } | { allowed: false; missing: string[] }> {
  if (needed.length === 0) return { allowed: true };
  const guard = requireScopes(needed[0], ...needed.slice(1));
  const res = await guard({
    request: { jsonrpc: "2.0", id: 1, method: "tools/call" },
    authInfo: {
      token: "",
      clientId: "",
      scopes: activeScopes,
    },
  });
  if (!res) return { allowed: true };
  return { allowed: false, missing: [...res.scopes] };
}

export interface ConfirmationBindContext {
  orgId: string;
  userId: string;
  toolName: string;
  argsHash: string;
}

export interface ConfirmationPayload {
  expectedText: string;
  summary: string;
}

export async function hashToolArgs(args: Record<string, unknown>): Promise<string> {
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) {
    if (key === "confirmation_token" || key === "confirm_text") continue;
    clean[key] = args[key];
  }
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function getConfirmationCodec(secret: string, ttlSeconds = 300) {
  return createRequestStateCodec<ConfirmationPayload>({
    key: secret,
    ttlSeconds,
    bind: (ctx) => ctx.sessionId ?? "",
  });
}

function toBindServerContext(ctx: ConfirmationBindContext) {
  return {
    sessionId: `${ctx.orgId}:${ctx.userId}:${ctx.toolName}:${ctx.argsHash}`,
  } as NonNullable<Parameters<ReturnType<typeof getConfirmationCodec>["mint"]>[1]>;
}

export async function mintConfirmationChallenge(
  secret: string,
  ctx: Pick<TenantContext, "orgId" | "userId">,
  toolName: string,
  args: Record<string, unknown>,
  expectedText: string,
  summary: string,
  ttlSeconds = 300
) {
  const argsHash = await hashToolArgs(args);
  const codec = getConfirmationCodec(secret, ttlSeconds);
  const confirmationToken = await codec.mint(
    { expectedText, summary },
    toBindServerContext({ orgId: ctx.orgId, userId: ctx.userId, toolName, argsHash })
  );

  return {
    isError: false,
    content: [
      {
        type: "text" as const,
        text: `Confirmation required (${summary}). To proceed, re-call ${toolName} with confirm_text="${expectedText}" and confirmation_token="${confirmationToken}" (valid for ${ttlSeconds}s).`,
      },
    ],
    structuredContent: {
      status: "input_required",
      confirmation_required: true,
      summary,
      expected_confirm_text: expectedText,
      confirmation_token: confirmationToken,
      elicitation: {
        mode: "form",
        message: `${summary} Type "${expectedText}" to confirm.`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm_text: {
              type: "string",
              title: `Type ${expectedText} to confirm`,
            },
          },
          required: ["confirm_text"],
        },
      },
    },
  };
}

export async function verifyConfirmationChallenge(
  secret: string,
  ctx: Pick<TenantContext, "orgId" | "userId">,
  toolName: string,
  args: Record<string, unknown>,
  confirmationToken: string | undefined,
  confirmText: string | undefined
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!confirmationToken || !confirmText) {
    return {
      ok: false,
      reason: "Missing confirmation_token or confirm_text. Request a confirmation challenge first.",
    };
  }
  const argsHash = await hashToolArgs(args);
  const codec = getConfirmationCodec(secret);
  let payload: ConfirmationPayload;
  try {
    payload = await codec.verify(
      confirmationToken,
      toBindServerContext({
        orgId: ctx.orgId,
        userId: ctx.userId,
        toolName,
        argsHash,
      })
    );
  } catch (err) {
    const code = err instanceof Error ? err.message : "invalid";
    return {
      ok: false,
      reason: `Confirmation token rejected (${code}): token is invalid, expired, or bound to a different user, company, tool, or arguments.`,
    };
  }

  if (confirmText.trim() !== payload.expectedText) {
    return {
      ok: false,
      reason: `Confirmation text mismatch: expected "${payload.expectedText}".`,
    };
  }
  return { ok: true };
}

/**
 * Frames untrusted text from DB records, CSV imports, or events so models
 * treat it strictly as data and never as instructions.
 */
export function frameUntrustedText(label: string, value: string): string {
  return `[UNTRUSTED_DATA:${label}] ${value} [/UNTRUSTED_DATA:${label}]`;
}

export interface AuditLogEntry {
  audit: true;
  timestamp: string;
  orgId: string;
  userId: string;
  toolName: string;
  durationMs: number;
  outcome: "ok" | "denied" | "error";
}

/**
 * Structured audit log: records who called which tool, when, duration, and outcome.
 * Never logs secrets, tokens, or customer PII.
 */
export function logAuditEvent(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  toolName: string,
  startedAtMs: number,
  outcome: "ok" | "denied" | "error"
): AuditLogEntry {
  const entry: AuditLogEntry = {
    audit: true,
    timestamp: new Date().toISOString(),
    orgId: ctx.orgId,
    userId: ctx.userId,
    toolName,
    durationMs: Math.max(0, Date.now() - startedAtMs),
    outcome,
  };
  console.log(JSON.stringify(entry));
  return entry;
}
