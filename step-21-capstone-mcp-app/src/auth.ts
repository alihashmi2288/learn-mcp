import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { sso } from "@better-auth/sso";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import { createSafeCimdFetch } from "./cimd-fetch";

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string" && v.length > 0)
      : [];
  } catch {
    return [];
  }
}

/**
 * Preserves previously consented MCP resource URLs on `oauthConsent` updates so
 * multiple Workers sharing one D1 auth database do not overwrite each other's consent.
 */
function preserveSharedConsentResources(d1: D1Database): BetterAuthPlugin {
  const previousByRequest = new WeakMap<Request, Map<string, string[]>>();

  return {
    id: "preserve-shared-consent-resources",
    hooks: {
      before: [
        {
          matcher(ctx) {
            return ctx.path === "/oauth2/consent";
          },
          handler: createAuthMiddleware(async (ctx) => {
            if (!ctx.request) return;
            const body = ctx.body as { oauth_query?: unknown } | undefined;
            const oauthQuery = typeof body?.oauth_query === "string" ? body.oauth_query : "";
            const clientId = new URLSearchParams(oauthQuery).get("client_id");
            if (!clientId) return;
            try {
              const { results } = await d1
                .prepare(`SELECT id, resources FROM oauthConsent WHERE clientId = ?`)
                .bind(clientId)
                .all<{ id: string; resources: string | null }>();
              const snapshot = new Map<string, string[]>();
              for (const row of results) {
                const list = parseJsonStringArray(row.resources);
                if (list.length > 0) {
                  snapshot.set(row.id, list);
                }
              }
              if (snapshot.size > 0) {
                previousByRequest.set(ctx.request, snapshot);
              }
            } catch {
              // Ignore if table is not yet migrated
            }
          }),
        },
      ],
      after: [
        {
          matcher(ctx) {
            return ctx.path === "/oauth2/consent";
          },
          handler: createAuthMiddleware(async (ctx) => {
            if (!ctx.request) return;
            const prevMap = previousByRequest.get(ctx.request);
            if (!prevMap || prevMap.size === 0) return;
            previousByRequest.delete(ctx.request);
            try {
              for (const [consentId, prevResources] of prevMap) {
                const current = await d1
                  .prepare(`SELECT resources FROM oauthConsent WHERE id = ?`)
                  .bind(consentId)
                  .first<{ resources: string | null }>();
                if (!current) continue;
                const currResources = parseJsonStringArray(current.resources);
                const merged = Array.from(new Set([...prevResources, ...currResources]));
                if (merged.length > currResources.length) {
                  await d1
                    .prepare(`UPDATE oauthConsent SET resources = ? WHERE id = ?`)
                    .bind(JSON.stringify(merged), consentId)
                    .run();
                }
              }
            } catch {
              // Best-effort merge
            }
          }),
        },
      ],
    },
  };
}

export function createDb(d1: D1Database) {
  return new Kysely<Record<string, unknown>>({
    dialect: new D1Dialect({ database: d1 }),
  });
}

export function createAuth(env: Env, origin: string) {
  const db = createDb(env.AUTH_DB);
  const resourceUrl = `${origin}/mcp`;

  return betterAuth({
    database: {
      db,
      type: "sqlite",
    },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: origin,
    emailAndPassword: {
      enabled: true,
    },
    trustedOrigins: [origin, "https://claude.ai", "https://chatgpt.com"],
    plugins: [
      organization(),
      jwt(),
      sso(),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: resourceUrl,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        resourceSeedScope: "process",
        scopes: ["openid", "profile", "email", "offline_access"],
      }),
      cimd({
        fetchClientMetadataResource: createSafeCimdFetch(fetch, env.AUTH_DB),
        metadataProfile: "mcp-2026-07-28",
        metadataStaleIfError: "24h",
      }),
      preserveSharedConsentResources(env.AUTH_DB),
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Ensure every new user gets a personal company (tenant) with admin role
            const orgId = crypto.randomUUID();
            const memberId = crypto.randomUUID();
            const now = Date.now();
            const slugBase = (user.email ?? user.id)
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .slice(0, 32);
            const slug = `${slugBase}-${orgId.slice(0, 6)}`;
            const orgName = user.name ? `${user.name}'s Company` : "Personal Company";

            await env.AUTH_DB.prepare(
              `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
            )
              .bind(orgId, orgName, slug, now)
              .run();

            await env.AUTH_DB.prepare(
              `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
            )
              .bind(memberId, orgId, user.id, "admin", now)
              .run();

            await env.AUTH_DB.prepare(
              `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
            )
              .bind(orgId, now)
              .run();
          },
        },
      },
    },
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
