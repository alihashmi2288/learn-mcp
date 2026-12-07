import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { sso } from "@better-auth/sso";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import { createSafeCimdFetch } from "./cimd-fetch";

function createInMemoryD1Shim(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  return {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt = sqlite.prepare(query);
      const api = {
        bind(...values: unknown[]) {
          bound = values;
          return api;
        },
        async all() {
          return { results: stmt.all(...(bound as never[])), success: true, meta: {} };
        },
        async first() {
          return stmt.get(...(bound as never[])) ?? null;
        },
        async run() {
          stmt.run(...(bound as never[]));
          return { results: [], success: true, meta: {} };
        },
        async raw() {
          return [];
        },
      };
      return api;
    },
  } as unknown as D1Database;
}

export const auth = betterAuth({
  database: {
    db: new Kysely<Record<string, unknown>>({
      dialect: new D1Dialect({ database: createInMemoryD1Shim() }),
    }),
    type: "sqlite",
  },
  secret: "cli-schema-generation-placeholder-only",
  baseURL: "https://learn-mcp-step-04.hashmi-ali2288.workers.dev",
  emailAndPassword: { enabled: true },
  plugins: [
    organization(),
    jwt(),
    sso(),
    mcp({
      loginPage: "/login",
      consentPage: "/consent",
      resource: "https://learn-mcp-step-04.hashmi-ali2288.workers.dev/mcp",
      allowDynamicClientRegistration: true,
      scopes: ["openid", "profile", "email", "offline_access"],
    }),
    cimd({
      fetchClientMetadataResource: createSafeCimdFetch(),
      metadataProfile: "mcp-2026-07-28",
    }),
  ],
});
