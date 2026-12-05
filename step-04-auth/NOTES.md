# Step 04: Adding Authorization with Better Auth and D1

- **Live MCP URL:** https://learn-mcp-step-04.hashmi-ali2288.workers.dev/mcp
- **Worker Name:** `learn-mcp-step-04`
- **D1 Auth DB:** `learn-mcp-step-04-auth` (`72e727c3-a92d-470f-b8ff-e2602d1f926c`)
- **KV Namespace:** `NOTES_STEP_04` (`ee2c420335a344fcb8e0b3235fcdaf59`)
- **Compatibility Date:** `2026-12-05` (no `nodejs_compat` flag; TypeScript `7.0.2`)
- **Project Defence Video #1 (Milestone):** Not recorded (voice defence skipped per candidate preference).
- **Screenshots:** `login.png` (OAuth Sign-In screen), `claude.png`, `chatgpt.png`.

## What Was Built

- **OAuth 2.1 + Better Auth + D1 (`src/auth.ts`):**
  - `@better-auth/mcp` (`mcp()`) acting as the OAuth 2.1 authorization server bound to `${origin}/mcp`, with `jwt()` and `organization()` plugins.
  - `@better-auth/cimd` (`cimd()`) with `metadataProfile: "mcp-2026-07-28"` and `createSafeCimdFetch()` (`src/cimd-fetch.ts`) which enforces HTTPS, blocks RFC 6890/loopback/private hosts, refuses HTTP 301/302/303/307/308 redirects, and passes 304 Not Modified for `If-None-Match` revalidation. Dynamic Client Registration (`allowDynamicClientRegistration: true`) is kept as fallback.
  - `@better-auth/sso` (`sso()`) enabled for company OIDC/SAML sign-in.
  - Auto-creates a personal company (`organization` + `member` with `admin` role) on user creation.
- **Protected `/mcp` Endpoint (`src/index.ts`):**
  - Unauthenticated calls return `401` with `WWW-Authenticate` pointing to `/.well-known/oauth-protected-resource`.
  - Authenticated calls resolve `userId` from verified JWT `sub` and look up the user's company (`orgId`) and **current role** in D1 `member` table on every request (never from tool inputs).
  - Notes are isolated per tenant & user via KV prefix `org:<orgId>:user:<userId>:note:<noteId>`.
  - Added admin-only `list_company_members` tool (returns `403 Forbidden` `isError` for `member` role).
- **Login & Consent Pages (`src/pages.ts`):** `/login` (Sign In / Create Account) and `/consent` (Allow / Deny).

## Enterprise-Managed Authorization vs. Company SSO

- **Company SSO (`@better-auth/sso`):** Proves *who* the employee is via their company's OIDC/SAML IdP, and the user still goes through the connector's OAuth consent screen.
- **Enterprise-Managed Authorization (ID-JAG):** Lets a company's IdP authorize an AI app once for all staff without per-user consent screens. To accept an ID-JAG, our auth server would verify the ID-JAG signature against the IdP's published JWKS, validate `iss`, `aud`, and `exp`, map `sub`/email to a user and organization, and exchange it for our own audience-bound access token.

## How to Run, Test, and Deploy

```bash
npm install
npx wrangler d1 migrations apply AUTH_DB --local
npx wrangler d1 migrations apply AUTH_DB --remote
npm run typecheck   # wrangler types && tsc (TypeScript 7)
npm test            # vitest run (401, PRM, user/org isolation, admin role check, CIMD)
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put BETTER_AUTH_URL
npm run deploy
```

## Reflection

- **What I learned:** How MCP OAuth 2.1 discovery works from the initial `401 WWW-Authenticate` header through PRM, CIMD (`https://chatgpt.com/oauth/client.json`), and JWT verification—and why tenant ID and role must always be resolved server-side from the verified token and D1 membership table.
- **What was hard and how I got past it:** `wrangler dev` initially hit `ZodLazy is not a constructor` due to `zod` vs `zod/v4` duplication; resolved cleanly by aliasing `zod/v4` to `zod` in `wrangler.jsonc` and `vitest.config.ts`.
- **What I will learn next on my own:** Moving business data out of KV into Neon Postgres with 3NF relational schema design in Step 05.
