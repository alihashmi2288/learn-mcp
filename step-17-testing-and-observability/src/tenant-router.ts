import type pg from "pg";
import { forTenant, type IsolationLevel } from "./db";
import { withSpan } from "./observability";
import type { TenantContext } from "./tenant";

export interface TenantRouterEnv {
  HYPERDRIVE?: { connectionString: string };
  HYPERDRIVE_ENTERPRISE?: { connectionString: string };
  DATABASE_URL?: string;
  ENTERPRISE_DATABASE_URL?: string;
}

/**
 * Turns a verified TenantContext into the right database connection string.
 * Shared-tier tenants route to HYPERDRIVE (shared Neon DB with Forced RLS).
 * Dedicated-tier tenants route to HYPERDRIVE_ENTERPRISE (dedicated Neon DB).
 */
export function resolveTenantConnectionString(
  env: TenantRouterEnv,
  ctx: Pick<TenantContext, "tier" | "hyperdriveBinding">
): string {
  if (ctx.tier === "dedicated" || ctx.hyperdriveBinding === "HYPERDRIVE_ENTERPRISE") {
    const enterpriseConn = env.HYPERDRIVE_ENTERPRISE?.connectionString ?? env.ENTERPRISE_DATABASE_URL;
    if (!enterpriseConn) {
      throw new Error("Dedicated tenant database connection is not configured");
    }
    return enterpriseConn;
  }

  const sharedConn = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!sharedConn) {
    throw new Error("Shared tenant database connection is not configured");
  }
  return sharedConn;
}

/**
 * Single entry point for all tenant-scoped database work.
 * Tool handlers call routeTenant() and never inspect tier or connection details.
 */
export async function routeTenant<T>(
  env: TenantRouterEnv,
  ctx: Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding"> & { userId?: string },
  fn: (client: pg.Client) => Promise<T>,
  options?: { isolationLevel?: IsolationLevel }
): Promise<T> {
  const connStr = resolveTenantConnectionString(env, ctx);
  return withSpan(
    "db",
    `for_tenant:${ctx.tier}`,
    { orgId: ctx.orgId, userId: ctx.userId ?? "system" },
    () => forTenant(connStr, ctx.orgId, fn, options)
  );
}
