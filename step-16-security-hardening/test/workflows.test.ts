/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import {
  fetchAndComputeYearReport,
  publishReportWithAuthorityCheck,
} from "../src/workflows";
import { resolveTenantContext, type TenantContext } from "../src/tenant";
import { routeTenant } from "../src/tenant-router";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../migrations/0002_tenants.sql?raw";

function execSqlStatements(sql: string) {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

beforeAll(async () => {
  for (const stmt of execSqlStatements(authMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }
  for (const stmt of execSqlStatements(tenantsMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  const now = Date.now();
  for (const [id, name, email] of [
    ["u-s13-admin", "Shared Admin 13", "s13admin@stockroom.test"],
    ["u-s13-member", "Shared Member 13", "s13member@stockroom.test"],
    ["u-s13-demoted", "Demoted Admin 13", "s13demoted@stockroom.test"],
    ["u-s13-ent", "Enterprise Admin 13", "s13ent@stockroom.test"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
    )
      .bind(id, name, email, now, now)
      .run();
  }

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-shared", "Shared Distributor Co", "shared-co-13", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-13", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-shared", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'dedicated', 'HYPERDRIVE_ENTERPRISE', ?)`
  )
    .bind("org-enterprise", now)
    .run();

  for (const [id, orgId, userId, role] of [
    ["m-s13-admin", "org-shared", "u-s13-admin", "admin"],
    ["m-s13-member", "org-shared", "u-s13-member", "member"],
    ["m-s13-demoted", "org-shared", "u-s13-demoted", "admin"],
    ["m-s13-ent", "org-enterprise", "u-s13-ent", "admin"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callMcpTool(
  customEnv: Env,
  tenant: TenantContext,
  toolName: string,
  args: Record<string, unknown> = {}
) {
  const handler = createMcpHandler(() => buildServer(customEnv, tenant), { route: "/mcp" });
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  const res = await handler(req, customEnv, ctx);
  expect(res.status).toBe(200);
  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream") || text.includes("data:")) {
    const dataLine = text
      .split(/\r?\n/)
      .find((l) => l.startsWith("data:"));
    if (dataLine) {
      return JSON.parse(dataLine.slice(5).trim());
    }
  }
  return JSON.parse(text);
}

describe("Step 13: Durable Jobs with Cloudflare Workflows", () => {
  it("starts a report run, enforces cross-tenant isolation, and blocks non-admin approval", async () => {
    const memberCtx = await resolveTenantContext(env.AUTH_DB, "u-s13-member", "org-shared");
    const entCtx = await resolveTenantContext(env.AUTH_DB, "u-s13-ent", "org-enterprise");
    expect(memberCtx).not.toBeNull();
    expect(entCtx).not.toBeNull();

    let createdParams: unknown = null;
    let sentEvent: unknown = null;
    const customEnv = {
      ...env,
      GENERATE_SALES_REPORT: {
        create: async (opts: { id: string; params: unknown }) => {
          createdParams = opts;
          return { id: opts.id };
        },
        get: async (id: string) => ({
          id,
          status: async () => ({ status: "waiting" }),
          sendEvent: async (ev: unknown) => {
            sentEvent = ev;
          },
        }),
      } as unknown as Workflow,
    } as Env;

    const started = await callMcpTool(customEnv, memberCtx!, "start_sales_report", {
      year: 2026,
    });
    expect(started.result.isError).not.toBe(true);
    const runId = started.result.structuredContent.run_id as string;
    expect(runId).toBeTruthy();
    expect((createdParams as { params: { orgId: string } }).params.orgId).toBe("org-shared");

    const statusRes = await callMcpTool(customEnv, memberCtx!, "get_report_status", {
      run_id: runId,
    });
    expect(statusRes.result.isError).not.toBe(true);
    expect(statusRes.result.structuredContent.status).toBe("running");

    // Cross-tenant isolation: org-enterprise cannot read or approve org-shared's run
    const crossStatus = await callMcpTool(customEnv, entCtx!, "get_report_status", {
      run_id: runId,
    });
    expect(crossStatus.result.isError).toBe(true);

    const crossApprove = await callMcpTool(customEnv, entCtx!, "approve_report", {
      run_id: runId,
    });
    expect(crossApprove.result.isError).toBe(true);

    // Non-admin member cannot approve
    const memberApprove = await callMcpTool(customEnv, memberCtx!, "approve_report", {
      run_id: runId,
    });
    expect(memberApprove.result.isError).toBe(true);
    expect(memberApprove.result.content[0].text).toContain("Forbidden");
    expect(sentEvent).toBeNull();
  });

  it("computes paged year-end report summaries and publishes on admin approval", async () => {
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s13-admin", "org-shared");
    expect(adminCtx).not.toBeNull();

    const summary = await fetchAndComputeYearReport(env, adminCtx!, 2026);
    expect(summary.year).toBe(2026);
    expect(summary.total_orders).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(summary.by_month)).toBe(true);

    const runId = crypto.randomUUID();
    await routeTenant(env, adminCtx!, async (client) => {
      await client.query(
        `INSERT INTO reports (org_id, run_id, user_id, year, status, current_step, summary_json)
         VALUES ($1, $2, $3, 2026, 'awaiting_approval', 'awaiting_approval', $4::jsonb)`,
        [adminCtx!.orgId, runId, adminCtx!.userId, JSON.stringify(summary)]
      );
    });

    const pub = await publishReportWithAuthorityCheck(env, {
      orgId: "org-shared",
      starterUserId: "u-s13-admin",
      approverUserId: "u-s13-admin",
      runId,
    });
    expect(pub.published).toBe(true);

    const statusRes = await callMcpTool(env, adminCtx!, "get_report_status", {
      run_id: runId,
    });
    expect(statusRes.result.structuredContent.status).toBe("published");
    expect(statusRes.result.structuredContent.approved_by).toBe("u-s13-admin");
  });

  it("refuses publication when the approver is demoted between approval and publish", async () => {
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s13-admin", "org-shared");
    expect(adminCtx).not.toBeNull();

    const runId = crypto.randomUUID();
    await routeTenant(env, adminCtx!, async (client) => {
      await client.query(
        `INSERT INTO reports (org_id, run_id, user_id, year, status, current_step)
         VALUES ($1, $2, $3, 2026, 'awaiting_approval', 'awaiting_approval')`,
        ["org-shared", runId, "u-s13-admin"]
      );
    });

    // Demote u-s13-demoted from admin -> member BEFORE publish step runs
    await env.AUTH_DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`)
      .bind("u-s13-demoted", "org-shared")
      .run();

    const pub = await publishReportWithAuthorityCheck(env, {
      orgId: "org-shared",
      starterUserId: "u-s13-admin",
      approverUserId: "u-s13-demoted",
      runId,
    });
    expect(pub.published).toBe(false);
    expect(pub.refused_reason).toContain("no longer an admin");

    const statusRes = await callMcpTool(env, adminCtx!, "get_report_status", {
      run_id: runId,
    });
    expect(statusRes.result.structuredContent.status).toBe("refused");
    expect(statusRes.result.structuredContent.refused_reason).toContain("no longer an admin");
  });
});
