/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { createSafeCimdFetch } from "../src/cimd-fetch";
import { buildServer, resolveTenantContext } from "../src/index";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

beforeAll(async () => {
  const statements = migrationSql
    .split(";")
    .map((s: string) => s.trim())
    .filter((s: string) => s.length > 0);
  for (const stmt of statements) {
    await env.AUTH_DB.prepare(stmt).run();
  }
});

async function callAuthedServer(
  userId: string,
  orgId: string,
  method: string,
  params?: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  const handler = createMcpHandler(() => buildServer(env, tenant), { route: "/mcp" });
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const res = await handler(req, env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  const raw = await res.text();
  const dataLine = raw.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, body: dataLine ? (JSON.parse(dataLine.slice(6)) as Record<string, unknown>) : {} };
}

describe("learn-mcp-step-04 auth, discovery, CIMD, and tenant isolation", () => {
  it("returns 401 with WWW-Authenticate protected-resource metadata on unauthenticated /mcp", async () => {
    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("oauth-protected-resource");
  });

  it("serves OAuth protected resource metadata", async () => {
    const prmRes = await SELF.fetch("https://example.com/.well-known/oauth-protected-resource");
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
    expect(prm.resource).toBe("https://example.com/mcp");
    expect(prm.authorization_servers[0]).toBe("https://example.com/api/auth");
  });

  it("isolates notes per user & company and enforces admin role on list_company_members", async () => {
    const now = Date.now();
    await env.AUTH_DB.prepare(
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("u-admin", "Ali Admin", "admin@acme.test", now, now).run();
    await env.AUTH_DB.prepare(
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("u-member", "Sara Member", "sara@acme.test", now, now).run();
    await env.AUTH_DB.prepare(
      `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
    ).bind("org-acme", "Acme Foods", "acme-foods", now).run();
    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    ).bind("m-1", "org-acme", "u-admin", "admin", now).run();
    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    ).bind("m-2", "org-acme", "u-member", "member", now).run();

    // Admin creates a note
    const created = await callAuthedServer("u-admin", "org-acme", "tools/call", {
      name: "create_note",
      arguments: { accountName: "Lahore Mart", title: "Admin Secret", body: "Private deal", category: "pricing" },
    });
    const noteId = ((created.body.result as Record<string, unknown>).structuredContent as { note: { id: string } }).note.id;

    // Member in same company cannot read Admin's note
    const memberGet = await callAuthedServer("u-member", "org-acme", "tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    expect((memberGet.body.result as { isError?: boolean }).isError).toBe(true);

    // Member cannot call admin-only list_company_members (403-style error)
    const memberAdminTool = await callAuthedServer("u-member", "org-acme", "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    const memberErrText = ((memberAdminTool.body.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
    expect(memberErrText).toContain("403 Forbidden");

    // Admin can call list_company_members
    const adminTool = await callAuthedServer("u-admin", "org-acme", "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    const adminResult = adminTool.body.result as { isError?: boolean; structuredContent: { members: unknown[] } };
    expect(adminResult.isError).not.toBe(true);
    expect(adminResult.structuredContent.members.length).toBe(2);
  });

  it("CIMD safe fetcher refuses 301/302/303/307/308 redirects, blocks private hosts, and allows 304 Not Modified", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fetcher = createSafeCimdFetch(async () => new Response(null, { status }));
      await expect(fetcher("https://chatgpt.com/oauth/client.json")).rejects.toThrow(
        `refused HTTP ${status} redirect`
      );
    }

    const privateFetcher = createSafeCimdFetch(async () => new Response("ok", { status: 200 }));
    await expect(privateFetcher("https://127.0.0.1/client.json")).rejects.toThrow("not permitted");
    await expect(privateFetcher("https://169.254.169.254/latest")).rejects.toThrow("not permitted");
    await expect(privateFetcher("http://chatgpt.com/oauth/client.json")).rejects.toThrow("HTTPS");

    const notModifiedFetcher = createSafeCimdFetch(async () => new Response(null, { status: 304 }));
    const res304 = await notModifiedFetcher("https://chatgpt.com/oauth/client.json", {
      headers: { "If-None-Match": '"abc"' },
    });
    expect(res304.status).toBe(304);
  });
});
