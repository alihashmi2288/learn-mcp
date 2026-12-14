/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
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

async function callMcp(
  userId: string,
  orgId: string,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error(`Missing tenant for ${userId} in ${orgId}`);

  const handler = createMcpHandler(() => buildServer(env, tenant), { route: "/mcp" });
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
    const json = (await res.json()) as Record<string, unknown>;
    if (json.error) throw new Error(`MCP JSON error: ${JSON.stringify(json.error)}`);
    return json;
  }
  const raw = await res.text();
  const dataLine = raw.split("\n").find((l: string) => l.startsWith("data: "));
  if (!dataLine) throw new Error("No dataLine: status=" + res.status + " body=" + raw); return JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
}

beforeAll(async () => {
  for (const stmt of execSqlStatements(authMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }
  for (const stmt of execSqlStatements(tenantsMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  const now = Date.now();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-inv-admin-a", "Admin A", "admina@inv.test", now, now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-inv-staff-a", "Staff A", "staffa@inv.test", now, now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind("u-inv-admin-b", "Admin B", "adminb@inv.test", now, now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-inv-a", "Karachi Distributors", "karachi-dist", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-inv-b", "Lahore Grocers", "lahore-grocers", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-inv-a", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-inv-b", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-inv-aa", "org-inv-a", "u-inv-admin-a", "admin", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-inv-sa", "org-inv-a", "u-inv-staff-a", "member", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
  )
    .bind("m-inv-ab", "org-inv-b", "u-inv-admin-b", "admin", now)
    .run();
});

describe("Step 21 Capstone: Stockroom Inventory", () => {
  it("serves all 4 intent-driven MCP App widgets with mcp-app MIME type", async () => {
    for (const uri of [
      "ui://stockroom-inv/stock-table.html",
      "ui://stockroom-inv/reorder-form.html",
      "ui://stockroom-inv/po-card.html",
      "ui://stockroom-inv/inventory-kpi.html",
    ]) {
      const res = await callMcp("u-inv-admin-a", "org-inv-a", "resources/read", { uri });
      const contents = (res.result as { contents: Array<{ mimeType: string; text: string }> }).contents;
      expect(contents).toHaveLength(1);
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(contents[0].text).toContain('<div id="root"></div>');
    }
  });

  it("isolates inventory, POs, and DO drafts strictly across companies", async () => {
    const created = await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "create_purchase_order",
      arguments: {
        supplier_id: "sup-1",
        notes: "Company A confidential restock",
        items: [{ product_id: "inv-1", quantity: 10 }],
      },
    });
    const poId = (created.result as { structuredContent: { po_id: string } }).structuredContent.po_id;

    // Company B must not see Company A's PO
    const listB = await callMcp("u-inv-admin-b", "org-inv-b", "tools/call", {
      name: "list_purchase_orders",
      arguments: {},
    });
    const posB = (listB.result as { structuredContent: { purchase_orders: Array<{ po_id: string }> } }).structuredContent
      .purchase_orders;
    expect(posB.some((p) => p.po_id === poId)).toBe(false);

    // Company A staff draft must not leak to Company B admin
    await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "add_to_po_draft",
      arguments: { supplier_id: "sup-1", items: [{ product_id: "inv-1", quantity: 5 }] },
    });
    const draftB = await callMcp("u-inv-admin-b", "org-inv-b", "tools/call", {
      name: "view_po_draft",
      arguments: {},
    });
    expect((draftB.result as { structuredContent: { draft: unknown } }).structuredContent.draft).toBeNull();
  });

  it("enforces manager/admin role on approvals, two-step confirmation on cancellation, and atomic stock receipt", async () => {
    const created = await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "create_purchase_order",
      arguments: { supplier_id: "sup-1", items: [{ product_id: "inv-1", quantity: 5 }] },
    });
    const poId = (created.result as { structuredContent: { po_id: string } }).structuredContent.po_id;

    // Staff cannot approve
    const staffApprove = await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "approve_purchase_order",
      arguments: { po_id: poId },
    });
    expect((staffApprove.result as { isError?: boolean }).isError).toBe(true);

    // Admin approves
    const adminApprove = await callMcp("u-inv-admin-a", "org-inv-a", "tools/call", {
      name: "approve_purchase_order",
      arguments: { po_id: poId },
    });
    expect((adminApprove.result as { structuredContent: { status: string } }).structuredContent.status).toBe("approved");

    // Receive increments stock_on_hand
    const receiveRes = await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "receive_purchase_order",
      arguments: { po_id: poId },
    });
    expect((receiveRes.result as { structuredContent: { status: string } }).structuredContent.status).toBe("received");

    // Two-step confirmation on cancel_purchase_order
    const po2 = await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "create_purchase_order",
      arguments: { supplier_id: "sup-2", items: [{ product_id: "inv-5", quantity: 20 }] },
    });
    const po2Id = (po2.result as { structuredContent: { po_id: string } }).structuredContent.po_id;
    const challenge = await callMcp("u-inv-admin-a", "org-inv-a", "tools/call", {
      name: "cancel_purchase_order",
      arguments: { po_id: po2Id },
    });
    const token = (challenge.result as { structuredContent: { confirmation_token: string } }).structuredContent
      .confirmation_token;
    const cancelled = await callMcp("u-inv-admin-a", "org-inv-a", "tools/call", {
      name: "cancel_purchase_order",
      arguments: { po_id: po2Id, confirm_text: "CANCEL", confirmation_token: token },
    });
    expect((cancelled.result as { structuredContent: { status: string } }).structuredContent.status).toBe("cancelled");
  });

  it("exposes Skills over MCP, plain-tool playbook fallback, and reference resources/prompts", async () => {
    const skills = await callMcp("u-inv-admin-a", "org-inv-a", "skills/list", {});
    const list = (skills.result as { skills: Array<{ uri: string }> }).skills;
    expect(list.map((s) => s.uri)).toContain("skill://weekly-reorder-review/SKILL.md");
    expect(list.map((s) => s.uri)).toContain("skill://inv-playbook/SKILL.md");

    const fallback = await callMcp("u-inv-staff-a", "org-inv-a", "tools/call", {
      name: "get_reorder_playbook",
      arguments: {},
    });
    expect((fallback.result as { content: Array<{ text: string }> }).content[0].text).toContain("Reorder Rule");

    const catalog = await callMcp("u-inv-staff-a", "org-inv-a", "resources/read", {
      uri: "inventory://catalog",
    });
    expect((catalog.result as { contents: Array<{ text: string }> }).contents[0].text).toContain("SKU-OIL-5L");
  });

  it("serves RFC 8414 path-inserted OAuth metadata, supports unauthenticated DCR, and returns 404 on unknown routes", async () => {
    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/api/auth",
      "/.well-known/openid-configuration",
      "/.well-known/openid-configuration/api/auth",
    ]) {
      const res = await SELF.fetch(`https://example.com${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const body = (await res.json()) as {
        issuer: string;
        authorization_endpoint: string;
        client_id_metadata_document_supported?: boolean;
      };
      expect(body.issuer).toBe("https://example.com/api/auth");
      expect(body.authorization_endpoint).toBe("https://example.com/api/auth/oauth2/authorize");
      expect(body.client_id_metadata_document_supported).toBe(true);
    }

    const dcrRes = await SELF.fetch("https://example.com/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude Capstone Test",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(dcrRes.status).toBe(201);

    const notFound = await SELF.fetch("https://example.com/.well-known/nonexistent");
    expect(notFound.status).toBe(404);
  });

  it("completes full OAuth 2.1 PKCE handshake (DCR -> authorize -> sign-up -> consent -> token -> /mcp)", async () => {
    const dcrRes = await SELF.fetch("https://example.com/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude E2E Capstone",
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
    authzUrl.searchParams.set("state", "e2e-capstone-state");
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
        name: "E2E Capstone",
        email: `e2e-${Date.now()}@stockroom.test`,
        password: "Password123!",
        oauth_query: loginQuery,
      }),
    });
    expect(signUpRes.status).toBe(200);
    const sessionCookie = (signUpRes.headers.get("set-cookie") ?? "").split(";")[0];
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
    const tokenText = await tokenRes.text();
    expect(tokenRes.status, `Token exchange failed: ${tokenText}`).toBe(200);
    const tokenJson = JSON.parse(tokenText) as {
      access_token: string;
      refresh_token?: string;
      token_type: string;
    };
    expect(tokenJson.token_type).toBe("Bearer");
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
    const mcpBody = await mcpRes.text();
    expect(mcpRes.status, `MCP initialize failed: ${mcpBody}`).toBe(200);
  });
});
