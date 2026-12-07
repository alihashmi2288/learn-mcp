/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { resolveTenantContext, type TenantContext } from "../src/tenant";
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
    ["u-s14-admin", "Shared Admin 14", "s14admin@stockroom.test"],
    ["u-s14-member", "Shared Member 14", "s14member@stockroom.test"],
    ["u-s14-temp", "Temp Member 14", "s14temp@stockroom.test"],
    ["u-s14-ent", "Enterprise Admin 14", "s14ent@stockroom.test"],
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
    .bind("org-shared", "Shared Distributor Co", "shared-co-14", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-14", now)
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
    ["m-s14-admin", "org-shared", "u-s14-admin", "admin"],
    ["m-s14-member", "org-shared", "u-s14-member", "member"],
    ["m-s14-temp", "org-shared", "u-s14-temp", "member"],
    ["m-s14-ent", "org-enterprise", "u-s14-ent", "admin"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callJsonRpc(
  customEnv: Env,
  tenant: TenantContext,
  method: string,
  params: Record<string, unknown> = {}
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
      method,
      params,
    }),
  });
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  const res = await handler(req, customEnv, ctx);
  const text = await res.text();
  if (res.status !== 200) {
    // Call buildServer directly to expose any setup exception
    buildServer(customEnv, tenant);
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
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

describe("Step 14: Long-Running Work with MCP Tasks", () => {
  it("runs generate_sales_report as a task, refuses foreign tasks identically, cancels Workflow, and serves TaskStatus widget", async () => {
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s14-admin", "org-shared");
    const entCtx = await resolveTenantContext(env.AUTH_DB, "u-s14-ent", "org-enterprise");
    expect(adminCtx).not.toBeNull();
    expect(entCtx).not.toBeNull();

    let terminatedId: string | null = null;
    const customEnv = {
      ...env,
      GENERATE_SALES_REPORT: {
        create: async (opts: { id: string }) => ({ id: opts.id }),
        get: async (id: string) => ({
          id,
          status: async () => ({ status: terminatedId === id ? "terminated" : "running" }),
          terminate: async () => {
            terminatedId = id;
          },
          sendEvent: async () => {},
        }),
      } as unknown as Workflow,
    } as Env;

    const started = await callJsonRpc(customEnv, adminCtx!, "tools/call", {
      name: "generate_sales_report",
      arguments: { year: 2026, months: 12 },
    });
    expect(started.result.isError).not.toBe(true);
    const taskId = started.result.structuredContent.taskId as string;
    expect(started.result.structuredContent.status).toBe("working");

    // Own company tasks/get succeeds
    const got = await callJsonRpc(customEnv, adminCtx!, "tasks/get", { taskId });
    expect(got.result.taskId).toBe(taskId);
    expect(got.result.status).toBe("working");

    // Foreign company tasks/get & tasks/cancel return identical "Task not found" error as missing task
    const foreignGet = await callJsonRpc(customEnv, entCtx!, "tasks/get", { taskId });
    const missingGet = await callJsonRpc(customEnv, entCtx!, "tasks/get", {
      taskId: "non-existent-task-id",
    });
    expect(foreignGet.error.message).toContain("Task not found");
    expect(foreignGet.error.message).toBe(missingGet.error.message);

    const foreignCancel = await callJsonRpc(customEnv, entCtx!, "tasks/cancel", { taskId });
    expect(foreignCancel.error.message).toContain("Task not found");
    expect(terminatedId).toBeNull();

    // Own company tasks/cancel terminates the Workflow run
    const cancelled = await callJsonRpc(customEnv, adminCtx!, "tasks/cancel", { taskId });
    expect(cancelled.result.status).toBe("cancelled");
    expect(terminatedId).toBe(taskId);

    // TaskStatus widget resource is served
    const widgetRes = await callJsonRpc(customEnv, adminCtx!, "resources/read", {
      uri: "ui://stockroom/task-status.html",
    });
    expect(widgetRes.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(widgetRes.result.contents[0].text).toContain("<!doctype html>");
  });

  it("pauses >12 month report in input_required, resumes on valid tasks/update, and cancels if starter is removed while waiting", async () => {
    const memberCtx = await resolveTenantContext(env.AUTH_DB, "u-s14-member", "org-shared");
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s14-admin", "org-shared");
    const tempCtx = await resolveTenantContext(env.AUTH_DB, "u-s14-temp", "org-shared");
    expect(memberCtx).not.toBeNull();
    expect(adminCtx).not.toBeNull();
    expect(tempCtx).not.toBeNull();

    const sentEvents: Array<{ id: string; ev: unknown }> = [];
    const terminatedIds: string[] = [];
    const customEnv = {
      ...env,
      GENERATE_SALES_REPORT: {
        create: async (opts: { id: string }) => ({ id: opts.id }),
        get: async (id: string) => ({
          id,
          status: async () => ({ status: "waiting" }),
          terminate: async () => {
            terminatedIds.push(id);
          },
          sendEvent: async (ev: unknown) => {
            sentEvents.push({ id, ev });
          },
        }),
      } as unknown as Workflow,
    } as Env;

    // 1. Happy path: member starts 18-month report -> input_required -> same member confirms
    const started1 = await callJsonRpc(customEnv, memberCtx!, "tools/call", {
      name: "generate_sales_report",
      arguments: { year: 2026, months: 18 },
    });
    expect(started1.result.structuredContent.status).toBe("input_required");
    const task1 = started1.result.structuredContent.taskId as string;

    // Another user in the same company cannot answer tasks/update for member's task
    const wrongUserUpdate = await callJsonRpc(customEnv, adminCtx!, "tasks/update", {
      taskId: task1,
      confirm: true,
    });
    expect(wrongUserUpdate.error.message).toContain("Task not found");

    const okUpdate = await callJsonRpc(customEnv, memberCtx!, "tasks/update", {
      taskId: task1,
      confirm: true,
    });
    expect(okUpdate.result.status).toBe("working");
    expect(sentEvents.some((e) => e.id === task1)).toBe(true);

    // 2. Authority at run time: temp user starts 18-month report, gets removed while waiting, then tasks/update cancels
    const started2 = await callJsonRpc(customEnv, tempCtx!, "tools/call", {
      name: "generate_sales_report",
      arguments: { year: 2026, months: 24 },
    });
    const task2 = started2.result.structuredContent.taskId as string;

    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`)
      .bind("u-s14-temp", "org-shared")
      .run();

    const removedUpdate = await callJsonRpc(customEnv, tempCtx!, "tasks/update", {
      taskId: task2,
      confirm: true,
    });
    expect(removedUpdate.result.status).toBe("cancelled");
    expect(terminatedIds).toContain(task2);
  });
});
