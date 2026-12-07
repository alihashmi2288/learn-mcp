import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { sso } from "@better-auth/sso";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import { createSafeCimdFetch } from "./cimd-fetch";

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
        scopes: ["openid", "profile", "email", "offline_access"],
      }),
      cimd({
        fetchClientMetadataResource: createSafeCimdFetch(),
        metadataProfile: "mcp-2026-07-28",
      }),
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
