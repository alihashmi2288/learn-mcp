/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { resolveTenantContext } from "../src/tenant";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../migrations/0002_tenants.sql?raw";

export interface SeededOrg {
  orgId: string;
  orgName: string;
  slug: string;
  users: Array<{
    userId: string;
    name: string;
    email: string;
    role: "owner" | "admin" | "member";
  }>;
}

function execSqlStatements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function initAuthSchema(): Promise<void> {
  for (const stmt of execSqlStatements(authMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }
  for (const stmt of execSqlStatements(tenantsMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }
}

export async function seedTestOrgs(orgs: SeededOrg[]): Promise<void> {
  const now = Date.now();
  for (const org of orgs) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
    )
      .bind(org.orgId, org.orgName, org.slug, now)
      .run();

    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
    )
      .bind(org.orgId, now)
      .run();

    for (const u of org.users) {
      await env.AUTH_DB.prepare(
        `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
      )
        .bind(u.userId, u.name, u.email, now, now)
        .run();

      await env.AUTH_DB.prepare(
        `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
      )
        .bind(`mem-${org.orgId}-${u.userId}`, org.orgId, u.userId, u.role, now)
        .run();
    }
  }
}

export async function callMcp(
  userId: string,
  orgId: string,
  method: string,
  params: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error(`Missing tenant for ${userId} in ${orgId}`);

  const handler = createMcpHandler(() => buildServer(env, tenant), {
    route: "/mcp",
    allowedOriginHostnames: "*",
  });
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
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  );
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as Record<string, unknown>;
  }
  const raw = await res.text();
  const dataLine = raw.split("\n").find((l: string) => l.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`No dataLine: status=${res.status} body=${raw}`);
  }
  return JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
}

export async function callTool(
  userId: string,
  orgId: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<{
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  rpcError?: { code: number; message: string };
}> {
  const res = await callMcp(userId, orgId, "tools/call", { name, arguments: args });
  if (res.error) {
    return { rpcError: res.error as { code: number; message: string } };
  }
  return (res.result ?? {}) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  };
}
