import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { z } from "zod";
import { createAuth, type AppAuth } from "./auth";
import { renderConsentPage, renderLoginPage } from "./pages";

const NOTE_CATEGORIES = ["sales", "follow-up", "pricing", "support", "general"] as const;
const NoteCategorySchema = z.enum(NOTE_CATEGORIES);
type NoteCategory = z.infer<typeof NoteCategorySchema>;

interface TenantAuthContext {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
}

interface NoteRecord {
  id: string;
  accountName: string;
  title: string;
  body: string;
  category: NoteCategory;
  createdAt: string;
  updatedAt: string;
}

interface NoteMetadata {
  id: string;
  accountName: string;
  title: string;
  category: NoteCategory;
  updatedAt: string;
}

function userNotePrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

function userNoteKey(orgId: string, userId: string, noteId: string): string {
  return `${userNotePrefix(orgId, userId)}${noteId}`;
}

function formatNoteText(note: NoteRecord): string {
  return `[${note.id}] ${note.accountName} (${note.category}) — ${note.title}\n\n${note.body}\n\nUpdated: ${note.updatedAt}`;
}

export async function resolveTenantContext(
  db: D1Database,
  userId: string,
  claimedOrgId?: string
): Promise<TenantAuthContext | null> {
  const query = claimedOrgId
    ? `SELECT m.organizationId AS orgId, m.role AS role, o.name AS orgName
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`
    : `SELECT m.organizationId AS orgId, m.role AS role, o.name AS orgName
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC
       LIMIT 1`;

  const stmt = claimedOrgId
    ? db.prepare(query).bind(userId, claimedOrgId)
    : db.prepare(query).bind(userId);

  const row = await stmt.first<{ orgId: string; role: string; orgName: string }>();
  if (!row) return null;

  return {
    userId,
    orgId: row.orgId,
    orgName: row.orgName,
    role: row.role,
  };
}

export function buildServer(env: Env, authCtx: TenantAuthContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "1.0.0",
  });

  const prefix = userNotePrefix(authCtx.orgId, authCtx.userId);

  server.registerTool(
    "list_notes",
    {
      description:
        "List your Stockroom account notes for the signed-in user and company, returning short summaries with optional category filtering and cursor pagination.",
      inputSchema: z.object({
        category: NoteCategorySchema.optional().describe(
          "Optional category filter: sales, follow-up, pricing, support, or general"
        ),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (1-50, default 20)"),
        cursor: z.string().min(1).optional().describe("Pagination cursor"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ category, limit, cursor }) => {
      const listResult = await env.NOTES.list<NoteMetadata>({
        prefix,
        limit: limit ?? 20,
        cursor,
      });

      const items: NoteMetadata[] = [];
      for (const key of listResult.keys) {
        const meta = key.metadata;
        if (meta && (!category || meta.category === category)) {
          items.push(meta);
        }
      }

      const nextCursor = listResult.list_complete ? null : (listResult.cursor ?? null);
      const summaryText =
        items.length === 0
          ? `No account notes found for ${authCtx.orgName}.`
          : items
              .map(
                (n) =>
                  `- [${n.id}] (${n.category}) ${n.accountName}: ${n.title} (updated ${n.updatedAt})`
              )
              .join("\n");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { notes: items, count: items.length, nextCursor },
      };
    }
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Fetch the full text of one of your Stockroom account notes by id. Only returns notes owned by the signed-in user in their active company.",
      inputSchema: z.object({
        id: z.string().trim().min(1).describe("The note id returned by list_notes or create_note"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ id }) => {
      const key = userNoteKey(authCtx.orgId, authCtx.userId, id);
      const raw = await env.NOTES.get<NoteRecord>(key, "json");
      if (!raw) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Note "${id}" was not found for your account. Call list_notes to see your note ids.`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: formatNoteText(raw) }],
        structuredContent: { note: raw },
      };
    }
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Create and save a new Stockroom account note scoped to the signed-in user and company.",
      inputSchema: z.object({
        accountName: z.string().trim().min(1).max(100).describe("Customer/distributor name"),
        title: z.string().trim().min(1).max(120).describe("Short note title"),
        body: z.string().trim().min(1).max(4000).describe("Full account note details"),
        category: NoteCategorySchema.optional().describe(
          "Note category: sales, follow-up, pricing, support, or general (defaults to general)"
        ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ accountName, title, body, category }) => {
      const now = new Date().toISOString();
      const id = crypto.randomUUID().slice(0, 8);
      const resolvedCategory: NoteCategory = category ?? "general";

      const record: NoteRecord = {
        id,
        accountName,
        title,
        body,
        category: resolvedCategory,
        createdAt: now,
        updatedAt: now,
      };
      const metadata: NoteMetadata = {
        id,
        accountName,
        title,
        category: resolvedCategory,
        updatedAt: now,
      };

      await env.NOTES.put(userNoteKey(authCtx.orgId, authCtx.userId, id), JSON.stringify(record), {
        metadata,
      });

      return {
        content: [
          {
            type: "text",
            text: `Created note [${id}] for ${accountName} (${resolvedCategory}) in ${authCtx.orgName}.`,
          },
        ],
        structuredContent: { note: record, resourceUri: `note://${id}` },
      };
    }
  );

  server.registerTool(
    "delete_note",
    {
      description: "Permanently delete one of your own account notes by id.",
      inputSchema: z.object({
        id: z.string().trim().min(1).describe("The id of the note to delete"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const key = userNoteKey(authCtx.orgId, authCtx.userId, id);
      const existing = await env.NOTES.get<NoteRecord>(key, "json");
      if (!existing) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot delete note "${id}" because it does not exist for your account. Call list_notes to verify.`,
            },
          ],
        };
      }

      await env.NOTES.delete(key);

      return {
        content: [
          {
            type: "text",
            text: `Deleted note [${id}] ("${existing.title}" for ${existing.accountName}).`,
          },
        ],
        structuredContent: {
          deleted: true,
          id,
          title: existing.title,
          accountName: existing.accountName,
        },
      };
    }
  );

  server.registerTool(
    "list_company_members",
    {
      description:
        "Admin-only tool: list all members and their roles in your signed-in company.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      if (authCtx.role !== "admin" && authCtx.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `403 Forbidden: list_company_members requires the "admin" role (your current role in ${authCtx.orgName} is "${authCtx.role}").`,
            },
          ],
        };
      }

      const { results } = await env.AUTH_DB.prepare(
        `SELECT u.id AS userId, u.name AS name, u.email AS email, m.role AS role
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?
         ORDER BY m.createdAt ASC`
      )
        .bind(authCtx.orgId)
        .all<{ userId: string; name: string; email: string; role: string }>();

      const text = results
        .map((r) => `- ${r.name} (${r.email}) — role: ${r.role}`)
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `Members of ${authCtx.orgName}:\n${text}`,
          },
        ],
        structuredContent: {
          organizationId: authCtx.orgId,
          organizationName: authCtx.orgName,
          members: results,
        },
      };
    }
  );

  server.registerResource(
    "account-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const listResult = await env.NOTES.list<NoteMetadata>({
          prefix,
          limit: 50,
        });
        return {
          resources: listResult.keys
            .filter((k) => Boolean(k.metadata))
            .map((k) => {
              const meta = k.metadata!;
              return {
                uri: `note://${meta.id}`,
                name: `${meta.accountName}: ${meta.title}`,
                description: `Stockroom ${meta.category} note (updated ${meta.updatedAt})`,
                mimeType: "text/plain",
              };
            }),
        };
      },
    }),
    {
      title: "Stockroom Account Note",
      description: "Read-only account note owned by the signed-in user.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      const note = await env.NOTES.get<NoteRecord>(
        userNoteKey(authCtx.orgId, authCtx.userId, id),
        "json"
      );
      if (!note) {
        throw new Error(`Note resource not found: ${uri.href}`);
      }
      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: formatNoteText(note) }],
      };
    }
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Account Notes",
      description:
        "Prepare a concise summary of your Stockroom account notes, optionally filtered by category.",
      argsSchema: z.object({
        tag: z.string().trim().optional().describe("Optional category/tag"),
      }),
    },
    ({ tag }) => {
      const filterClause = tag
        ? `Filter to notes categorized as "${tag}".`
        : "Include notes across all categories.";
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Summarize my Stockroom account notes for ${authCtx.orgName}. ${filterClause} Use list_notes and get_note to inspect my notes and highlight action items.`,
            },
          },
        ],
      };
    }
  );

  return server;
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name"
  );
  const existingExpose = headers.get("Access-Control-Expose-Headers");
  if (existingExpose) {
    if (!/mcp-session-id/i.test(existingExpose)) {
      headers.set("Access-Control-Expose-Headers", `${existingExpose}, Mcp-Session-Id`);
    }
  } else {
    headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function sha256Base64Url(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let binary = "";
  for (const byte of arr) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function unauthorizedChallenge(origin: string, message: string): Response {
  return withCors(
    Response.json(
      { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
      {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          "Access-Control-Expose-Headers": "WWW-Authenticate",
        },
      }
    )
  );
}

async function handleProtectedMcp(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  getAuth: () => AppAuth,
  origin: string
): Promise<Response> {
  const authHeader = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) {
    return unauthorizedChallenge(origin, "missing authorization header");
  }
  const token = match[1].trim();

  // If the client sent a JWT, verify via Better Auth's requireMcpAuth (issuer + audience + JWKS)
  if (token.split(".").length === 3) {
    const protectedHandler = requireMcpAuth(
      getAuth(),
      async (authedReq, claims) => {
        const userId = typeof claims.sub === "string" ? claims.sub : "";
        if (!userId) {
          return unauthorizedChallenge(origin, "token missing subject");
        }
        const claimedOrgId =
          typeof claims.org_id === "string" ? claims.org_id : undefined;

        const tenant = await resolveTenantContext(env.AUTH_DB, userId, claimedOrgId);
        if (!tenant) {
          return withCors(
            Response.json(
              { error: "Forbidden: user is not a member of any active company" },
              { status: 403 }
            )
          );
        }

        const mcpHandler = createMcpHandler(() => buildServer(env, tenant), {
          route: "/mcp",
          allowedOriginHostnames: "*",
        });
        return mcpHandler(authedReq, env, ctx);
      },
      { resource: `${origin}/mcp` }
    );

    return withCors(await protectedHandler(request));
  }

  // Otherwise verify Better Auth's opaque oauthAccessToken (stored as SHA-256 base64url in D1)
  const hashed = await sha256Base64Url(token);
  const tokenRow = await env.AUTH_DB.prepare(
    `SELECT userId, expiresAt, revoked FROM oauthAccessToken WHERE (token = ? OR token = ?) LIMIT 1`
  )
    .bind(hashed, token)
    .first<{ userId: string | null; expiresAt: string; revoked: string | null }>();

  if (!tokenRow || !tokenRow.userId || tokenRow.revoked) {
    return unauthorizedChallenge(origin, "invalid or revoked access token");
  }
  if (new Date(tokenRow.expiresAt).getTime() <= Date.now()) {
    return unauthorizedChallenge(origin, "access token expired");
  }

  const tenant = await resolveTenantContext(env.AUTH_DB, tokenRow.userId);
  if (!tenant) {
    return withCors(
      Response.json(
        { error: "Forbidden: user is not a member of any active company" },
        { status: 403 }
      )
    );
  }

  const mcpHandler = createMcpHandler(() => buildServer(env, tenant), {
          route: "/mcp",
          allowedOriginHostnames: "*",
        });
  return withCors(await mcpHandler(request, env, ctx));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }

    const url = new URL(request.url);
    const origin = url.origin;

    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return withCors(
        Response.json({
          resource: `${origin}/mcp`,
          authorization_servers: [`${origin}/api/auth`],
          bearer_methods_supported: ["header"],
          scopes_supported: ["openid", "profile", "email", "offline_access"],
        })
      );
    }

    if (
      url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/oauth-authorization-server/api/auth"
    ) {
      return withCors(await oauthProviderAuthServerMetadata(createAuth(env, origin))(request));
    }

    if (
      url.pathname === "/.well-known/openid-configuration" ||
      url.pathname === "/.well-known/openid-configuration/api/auth"
    ) {
      return withCors(await oauthProviderOpenIdConfigMetadata(createAuth(env, origin))(request));
    }

    if (url.pathname === "/login") {
      return new Response(renderLoginPage(url.search.slice(1)), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname === "/consent") {
      return new Response(renderConsentPage(url.search.slice(1)), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/api/auth")) {
      const res = await createAuth(env, origin).handler(request);
      if (
        url.pathname.startsWith("/api/auth/oauth2/token") ||
        url.pathname.startsWith("/api/auth/oauth2/register") ||
        url.pathname.startsWith("/api/auth/oauth2/revoke") ||
        url.pathname.startsWith("/api/auth/oauth2/introspect") ||
        url.pathname.startsWith("/api/auth/oauth2/userinfo") ||
        url.pathname.startsWith("/api/auth/jwks") ||
        url.pathname.startsWith("/api/auth/.well-known/")
      ) {
        return withCors(res);
      }
      return res;
    }

    if (url.pathname === "/mcp") {
      return handleProtectedMcp(request, env, ctx, () => createAuth(env, origin), origin);
    }

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-04",
        status: "ok",
        mcpEndpoint: "/mcp",
        authMetadata: "/.well-known/oauth-protected-resource",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
