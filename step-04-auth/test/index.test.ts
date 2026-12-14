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

  it("serves OAuth protected resource metadata and RFC 8414 path-inserted authorization server metadata with CORS", async () => {
    const prmRes = await SELF.fetch("https://example.com/.well-known/oauth-protected-resource");
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
    expect(prm.resource).toBe("https://example.com/mcp");
    expect(prm.authorization_servers[0]).toBe("https://example.com/api/auth");

    for (const discoveryPath of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/api/auth",
      "/.well-known/openid-configuration",
      "/.well-known/openid-configuration/api/auth",
    ]) {
      const asRes = await SELF.fetch(`https://example.com${discoveryPath}`);
      expect(asRes.status).toBe(200);
      expect(asRes.headers.get("access-control-allow-origin")).toBe("*");
      const meta = (await asRes.json()) as {
        issuer: string;
        authorization_endpoint: string;
        token_endpoint: string;
        client_id_metadata_document_supported?: boolean;
      };
      expect(meta.issuer).toBe("https://example.com/api/auth");
      expect(meta.authorization_endpoint).toBe("https://example.com/api/auth/oauth2/authorize");
      expect(meta.token_endpoint).toBe("https://example.com/api/auth/oauth2/token");
      expect(meta.client_id_metadata_document_supported).toBe(true);
    }
  });

  it("allows unauthenticated Dynamic Client Registration (DCR) for public MCP clients", async () => {
    const dcrRes = await SELF.fetch("https://example.com/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude Test DCR Client",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(dcrRes.status).toBe(201);
    expect(dcrRes.headers.get("access-control-allow-origin")).toBe("*");
    const dcrBody = (await dcrRes.json()) as { client_id: string };
    expect(typeof dcrBody.client_id).toBe("string");
    expect(dcrBody.client_id.length).toBeGreaterThan(0);
  });

  it("renders login and consent pages with double-submit locking", async () => {
    const loginHtml = await (await SELF.fetch("https://example.com/login?client_id=test")).text();
    expect(loginHtml).toContain("isSubmitting");
    expect(loginHtml).toContain("ba_iat");

    const consentHtml = await (await SELF.fetch("https://example.com/consent?client_id=test")).text();
    expect(consentHtml).toContain("isSubmitting");
    expect(consentHtml).toContain("allowBtn.disabled = true");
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

  it("completes full OAuth 2.1 PKCE handshake (DCR -> authorize -> sign-up -> consent -> token -> /mcp)", async () => {
    const dcrRes = await SELF.fetch("https://example.com/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude E2E Test",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(dcrRes.status).toBe(201);
    const { client_id: clientId } = (await dcrRes.json()) as { client_id: string };

    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    const authzUrl = new URL("https://example.com/api/auth/oauth2/authorize");
    authzUrl.searchParams.set("response_type", "code");
    authzUrl.searchParams.set("client_id", clientId);
    authzUrl.searchParams.set("redirect_uri", "https://claude.ai/api/mcp/auth_callback");
    authzUrl.searchParams.set("code_challenge", challenge);
    authzUrl.searchParams.set("code_challenge_method", "S256");
    authzUrl.searchParams.set("state", "e2e-state-123");
    authzUrl.searchParams.set("scope", "openid profile email offline_access");
    authzUrl.searchParams.set("prompt", "consent");
    authzUrl.searchParams.set("resource", "https://example.com/mcp");

    const authzRes = await SELF.fetch(authzUrl.toString(), { redirect: "manual" });
    expect(authzRes.status).toBe(302);
    const loginLoc = authzRes.headers.get("location")!;
    expect(loginLoc.startsWith("/login?")).toBe(true);
    const loginQuery = loginLoc.split("?")[1];

    const signUpRes = await SELF.fetch("https://example.com/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        name: "E2E User",
        email: "e2e@stockroom.test",
        password: "Password123!",
        oauth_query: loginQuery,
      }),
    });
    expect(signUpRes.status).toBe(200);
    const cookieHeader = signUpRes.headers.get("set-cookie") ?? "";
    const sessionCookie = cookieHeader.split(";")[0];
    expect(sessionCookie.length).toBeGreaterThan(0);

    const signUpJson = (await signUpRes.json()) as { url?: string; redirectURI?: string };
    const consentLoc = signUpJson.url || signUpJson.redirectURI || "";
    expect(consentLoc.startsWith("/consent?")).toBe(true);
    const consentQuery = consentLoc.split("?")[1];

    const consentRes = await SELF.fetch("https://example.com/api/auth/oauth2/consent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://example.com",
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
    });
    expect(consentRes.status).toBe(200);
    const consentJson = (await consentRes.json()) as { url?: string };
    expect(consentJson.url?.startsWith("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    const cbUrl = new URL(consentJson.url!);
    const code = cbUrl.searchParams.get("code");
    expect(code).toBeTruthy();
    expect(cbUrl.searchParams.get("state")).toBe("e2e-state-123");

    const tokenRes = await SELF.fetch("https://example.com/api/auth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code: code!,
        code_verifier: verifier,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        resource: "https://example.com/mcp",
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      token_type: string;
    };
    expect(tokenJson.token_type).toBe("Bearer");
    expect(tokenJson.access_token.split(".").length).toBe(3);
    expect(tokenJson.refresh_token).toBeTruthy();

    const mcpRes = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${tokenJson.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "claude-test", version: "1.0.0" },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);
  });
});
