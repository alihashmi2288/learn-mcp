export type TenantTier = "shared" | "dedicated";

export interface TenantContext {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
  tier: TenantTier;
  hyperdriveBinding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
}

export interface TenantEnvelope<T = unknown> {
  orgId: string;
  userId: string;
  requestId: string;
  payload: T;
}

export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  const safeParts = parts.map((p) => {
    if (!p || p.trim().length === 0) {
      throw new Error("KV key part must be non-empty");
    }
    return p.replace(/:/g, "_");
  });
  return `org:${ctx.orgId}:${safeParts.join(":")}`;
}

export function tenantObjectName(ctx: Pick<TenantContext, "orgId">, name = "default"): string {
  if (!name || name.trim().length === 0) {
    throw new Error("Durable Object name must be non-empty");
  }
  return `org:${ctx.orgId}:${name.replace(/:/g, "_")}`;
}

export function createTenantEnvelope<T>(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  payload: T,
  requestId: string = crypto.randomUUID()
): TenantEnvelope<T> {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId,
    payload,
  };
}

export function assertAdmin(ctx: Pick<TenantContext, "role">): void {
  if (ctx.role !== "admin" && ctx.role !== "owner") {
    throw new ForbiddenError(
      `Forbidden: role '${ctx.role}' cannot perform admin actions. Requires 'admin' or 'owner'.`
    );
  }
}

/**
 * Resolves the active TenantContext from D1 on every request.
 * Always re-checks membership and current role in `member` so a removed
 * member or demoted admin loses access on their very next call.
 */
export async function resolveTenantContext(
  db: D1Database,
  userId: string,
  claimedOrgId?: string
): Promise<TenantContext | null> {
  const query = claimedOrgId
    ? `SELECT m.organizationId AS orgId,
              m.role AS role,
              o.name AS orgName,
              COALESCE(t.tier, 'shared') AS tier,
              COALESCE(t.hyperdrive_binding, 'HYPERDRIVE') AS hyperdriveBinding
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       LEFT JOIN tenants t ON t.org_id = o.id
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`
    : `SELECT m.organizationId AS orgId,
              m.role AS role,
              o.name AS orgName,
              COALESCE(t.tier, 'shared') AS tier,
              COALESCE(t.hyperdrive_binding, 'HYPERDRIVE') AS hyperdriveBinding
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       LEFT JOIN tenants t ON t.org_id = o.id
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC
       LIMIT 1`;

  const stmt = claimedOrgId
    ? db.prepare(query).bind(userId, claimedOrgId)
    : db.prepare(query).bind(userId);

  const row = await stmt.first<{
    orgId: string;
    role: string;
    orgName: string;
    tier: string;
    hyperdriveBinding: string;
  }>();

  if (!row) return null;

  const tier: TenantTier = row.tier === "dedicated" ? "dedicated" : "shared";
  const hyperdriveBinding =
    row.hyperdriveBinding === "HYPERDRIVE_ENTERPRISE" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";

  return {
    userId,
    orgId: row.orgId,
    orgName: row.orgName,
    role: row.role,
    tier,
    hyperdriveBinding,
  };
}
