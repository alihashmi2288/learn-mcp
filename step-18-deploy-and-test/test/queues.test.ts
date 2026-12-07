/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { processImportBatch, type ImportQueueMessage } from "../src/imports";
import { createTenantEnvelope, resolveTenantContext, type TenantContext } from "../src/tenant";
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
    ["u-s12-admin", "Shared Admin 12", "s12admin@stockroom.test"],
    ["u-s12-temp", "Temp Member 12", "s12temp@stockroom.test"],
    ["u-s12-ent", "Enterprise Admin 12", "s12ent@stockroom.test"],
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
    .bind("org-shared", "Shared Distributor Co", "shared-co-12", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-12", now)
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
    ["m-s12-admin", "org-shared", "u-s12-admin", "admin"],
    ["m-s12-temp", "org-shared", "u-s12-temp", "member"],
    ["m-s12-ent", "org-enterprise", "u-s12-ent", "admin"],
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

function makeMockBatch(
  queueName: string,
  bodies: ImportQueueMessage[]
): { batch: MessageBatch<ImportQueueMessage>; acks: number; retries: number } {
  const state = { acks: 0, retries: 0 };
  const batch: MessageBatch<ImportQueueMessage> = {
    queue: queueName,
    messages: bodies.map((body, idx) => ({
      id: `msg-${idx}`,
      timestamp: new Date(),
      body,
      attempts: 1,
      ack: () => {
        state.acks++;
      },
      retry: () => {
        state.retries++;
      },
    })),
    ackAll: () => {
      state.acks += bodies.length;
    },
    retryAll: () => {
      state.retries += bodies.length;
    },
  } as unknown as MessageBatch<ImportQueueMessage>;
  return {
    batch,
    get acks() {
      return state.acks;
    },
    get retries() {
      return state.retries;
    },
  };
}

describe("Step 12: Background Work with Queues", () => {
  it("queues CSV import, processes valid/bad rows idempotently on duplicate delivery, and reports status", async () => {
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s12-admin", "org-shared");
    const entCtx = await resolveTenantContext(env.AUTH_DB, "u-s12-ent", "org-enterprise");
    expect(adminCtx).not.toBeNull();
    expect(entCtx).not.toBeNull();

    const sentMessages: ImportQueueMessage[] = [];
    const customEnv = {
      ...env,
      ORDER_IMPORTS_QUEUE: {
        send: async (body: ImportQueueMessage) => {
          sentMessages.push(body);
        },
        sendBatch: async (items: Array<{ body: ImportQueueMessage }>) => {
          for (const item of items) sentMessages.push(item.body);
        },
      } as unknown as Queue,
    } as Env;

    const csv = [
      "customer_id,product_id,quantity,order_date,status",
      "cust-1,prod-1,2,2026-12-01,confirmed",
      "cust-1,prod-2,1,2026-02-30,confirmed", // invalid calendar date
      "cust-missing,prod-1,3,2026-12-01,confirmed", // unknown customer
    ].join("\n");

    const queued = await callMcpTool(customEnv, adminCtx!, "bulk_import_orders", { csv });
    expect(queued.result.isError).not.toBe(true);
    const importId = queued.result.structuredContent.import_id as string;
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].orgId).toBe("org-shared");

    // Deliver the exact same batch TWICE (at-least-once delivery)
    const mock1 = makeMockBatch("learn-mcp-step-12-order-imports", sentMessages);
    await processImportBatch(env, mock1.batch);
    expect(mock1.acks).toBe(1);
    expect(mock1.retries).toBe(0);

    const mock2 = makeMockBatch("learn-mcp-step-12-order-imports", sentMessages);
    await processImportBatch(env, mock2.batch);
    expect(mock2.acks).toBe(1);

    const statusRes = await callMcpTool(customEnv, adminCtx!, "get_import_status", {
      import_id: importId,
    });
    expect(statusRes.result.isError).not.toBe(true);
    const st = statusRes.result.structuredContent;
    expect(st.status).toBe("completed_with_errors");
    expect(st.finished).toBe(true);
    expect(st.total_rows).toBe(3);
    expect(st.processed_rows).toBe(1);
    expect(st.failed_rows).toBe(2);
    expect(st.failed_row_samples).toHaveLength(2);

    // Cross-tenant isolation: org-enterprise cannot view org-shared's import
    const crossStatus = await callMcpTool(customEnv, entCtx!, "get_import_status", {
      import_id: importId,
    });
    expect(crossStatus.result.isError).toBe(true);
  });

  it("refuses remaining batches when the user is removed mid-import", async () => {
    const tempCtx = await resolveTenantContext(env.AUTH_DB, "u-s12-temp", "org-shared");
    expect(tempCtx).not.toBeNull();

    const sentMessages: ImportQueueMessage[] = [];
    const customEnv = {
      ...env,
      ORDER_IMPORTS_QUEUE: {
        send: async (body: ImportQueueMessage) => sentMessages.push(body),
        sendBatch: async (items: Array<{ body: ImportQueueMessage }>) => {
          for (const item of items) sentMessages.push(item.body);
        },
      } as unknown as Queue,
    } as Env;

    const csv = [
      "customer_id,product_id,quantity",
      "cust-1,prod-1,4",
    ].join("\n");

    const queued = await callMcpTool(customEnv, tempCtx!, "bulk_import_orders", { csv });
    const importId = queued.result.structuredContent.import_id as string;

    // Remove the user from the company BEFORE the queue consumer runs
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`)
      .bind("u-s12-temp", "org-shared")
      .run();

    const mock = makeMockBatch("learn-mcp-step-12-order-imports", sentMessages);
    await processImportBatch(env, mock.batch);
    expect(mock.acks).toBe(1);

    const impRow = await routeTenant(env, tempCtx!, async (client) => {
      const res = await client.query<{
        status: string;
        processed_rows: number;
        refused_reason: string | null;
      }>(
        `SELECT status, processed_rows, refused_reason FROM imports WHERE org_id = $1 AND import_id = $2`,
        ["org-shared", importId]
      );
      return res.rows[0];
    });

    expect(impRow.status).toBe("refused");
    expect(impRow.processed_rows).toBe(0);
    expect(impRow.refused_reason).toContain("no longer an active member");
  });

  it("marks dead-letter queue rows as failed so imports finish instead of hanging", async () => {
    const adminCtx = await resolveTenantContext(env.AUTH_DB, "u-s12-admin", "org-shared");
    expect(adminCtx).not.toBeNull();

    const importId = crypto.randomUUID();
    await routeTenant(env, adminCtx!, async (client) => {
      await client.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 1)`,
        [adminCtx!.orgId, importId, adminCtx!.userId]
      );
    });

    const dlqMsg = createTenantEnvelope(adminCtx!, {
      importId,
      rows: [{ rowNumber: 1, customer_id: "cust-1", product_id: "prod-1", quantity: "2" }],
    });
    const mockDlq = makeMockBatch("learn-mcp-step-12-order-imports-dlq", [dlqMsg]);
    await processImportBatch(env, mockDlq.batch);
    expect(mockDlq.acks).toBe(1);

    const statusRes = await callMcpTool(env, adminCtx!, "get_import_status", {
      import_id: importId,
    });
    const st = statusRes.result.structuredContent;
    expect(st.status).toBe("completed_with_errors");
    expect(st.finished).toBe(true);
    expect(st.failed_rows).toBe(1);
    expect(st.failed_row_samples[0].error_reason).toContain("dead-letter queue");
  });
});
