/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { EMBEDDING_DIMS, embedTexts } from "../src/embed";
import { resolveTenantContext } from "../src/tenant";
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
    ["u-s8-admin", "Shared Admin", "s8admin@stockroom.test"],
    ["u-s8-member", "Shared Member", "s8member@stockroom.test"],
    ["u-s8-ent", "Enterprise Admin", "s8ent@stockroom.test"],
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
    .bind("org-shared", "Shared Distributor Co", "shared-co-8", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-8", now)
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
    ["m-8a", "org-shared", "u-s8-admin", "admin"],
    ["m-8m", "org-shared", "u-s8-member", "member"],
    ["m-8e", "org-enterprise", "u-s8-ent", "admin"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callTool(
  userId: string,
  orgId: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error("Missing tenant");

  const handler = createMcpHandler(() => buildServer(env, tenant), { route: "/mcp" });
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
  return dataLine ? (JSON.parse(dataLine.slice(6)) as Record<string, unknown>) : {};
}

describe("Step 08 pgvector semantic search", () => {
  it("produces 1024-dimension embeddings", async () => {
    const vecs = await embedTexts({ USE_TEST_EMBEDDER: "true" }, ["volume discount policy"]);
    expect(vecs).toHaveLength(1);
    expect(vecs[0]).toHaveLength(EMBEDDING_DIMS);
  });

  it("cites document and line for policy questions and abstains when off-topic", async () => {
    const hit = await callTool("u-s8-admin", "org-shared", "search_sales_policy", {
      question: "What is our refund rule for opened food items?",
    });
    const hitRes = hit.result as {
      isError?: boolean;
      structuredContent: {
        abstained: boolean;
        passages: Array<{ document_id: string; line: number; content: string }>;
      };
    };
    expect(hitRes.isError).not.toBe(true);
    expect(hitRes.structuredContent.abstained).toBe(false);
    expect(hitRes.structuredContent.passages.some((p) => p.document_id === "returns.md" && p.line === 2)).toBe(true);

    const miss = await callTool("u-s8-admin", "org-shared", "search_sales_policy", {
      question: "Where is employee parking at the Karachi warehouse?",
    });
    const missRes = miss.result as {
      structuredContent: { abstained: boolean; passages: unknown[] };
    };
    expect(missRes.structuredContent.abstained).toBe(true);
    expect(missRes.structuredContent.passages).toHaveLength(0);
  });

  it("finds products by meaning from descriptions", async () => {
    const res = await callTool("u-s8-admin", "org-shared", "find_products", {
      query: "ingredients for baking bread and rotis",
      limit: 3,
    });
    const out = res.result as {
      isError?: boolean;
      structuredContent: { products: Array<{ product_id: string; name: string }> };
    };
    expect(out.isError).not.toBe(true);
    expect(out.structuredContent.products.some((p) => p.product_id === "prod-3")).toBe(true);
  });

  it("allows admins to add_policy_document, blocks members, and isolates passages per tenant", async () => {
    const memberTry = await callTool("u-s8-member", "org-shared", "add_policy_document", {
      document_id: "secret.md",
      title: "Secret",
      content: "Only admins may add policies.",
    });
    expect((memberTry.result as { isError?: boolean }).isError).toBe(true);

    const entAdd = await callTool("u-s8-ent", "org-enterprise", "add_policy_document", {
      document_id: "vip-unicorn.md",
      title: "Enterprise VIP Unicorn Clause",
      content: "Unicorn shipments qualify for a 99% executive waiver.",
    });
    expect((entAdd.result as { isError?: boolean }).isError).not.toBe(true);

    // Shared company must NEVER see Enterprise's unicorn policy
    const sharedSearch = await callTool("u-s8-admin", "org-shared", "search_sales_policy", {
      question: "What is the executive waiver for unicorn shipments?",
    });
    const sharedOut = sharedSearch.result as {
      structuredContent: {
        abstained: boolean;
        passages: Array<{ document_id: string }>;
      };
    };
    expect(sharedOut.structuredContent.abstained).toBe(true);
    expect(sharedOut.structuredContent.passages.some((p) => p.document_id === "vip-unicorn.md")).toBe(false);
  });
});
