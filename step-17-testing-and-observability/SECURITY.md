# Security Threat Model — Stockroom MCP Server (`learn-mcp-step-16`)

## 1. Assets & Entry Points
- **Assets:** Neon tenant business data (`orders`, `order_items`, `customers`, `products`, `imports`, `reports`, `event_outbox`), D1 Better Auth identities/sessions/memberships, `UserState` Durable Object drafts & subscriptions, Workers KV tenant cache, and Cloudflare secrets (`BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, Hyperdrive credentials).
- **Entry Points:** `/mcp` (OAuth-protected Streamable HTTP MCP), `/api/auth/*` (OAuth 2.1 / Better Auth), `/login`, `/consent`, `/accept-invite`, Queue consumers (`order-imports`, `events`), and `GenerateSalesReportWorkflow`.

## 2. Ranked Threats, Mitigations, and Proof Tests

| # | Threat / Attack | Mitigation Implemented | Proving Test |
| :--- | :--- | :--- | :--- |
| **1** | **Cross-tenant data/object/task/event access** (guessed IDs, `org_id` in args, shared caches, DOs) | Verified `TenantContext` from D1 on every request; Forced RLS (`app.tenant_id`) + `NOBYPASSRLS` in Neon; `tenantKey` / `tenantObjectName` (`org:<orgId>:user_<userId>`) never take tool input; `tasks/get` & `tasks/cancel` return identical `"Task not found"` for foreign IDs. | `test/tenancy/isolation.test.ts`, `test/durable-objects.test.ts`, `test/tasks.test.ts`, `test/events.test.ts` |
| **2** | **Wrong-audience, wrong-issuer, expired tokens & missing scopes** | `requireMcpAuth` validates OAuth tokens; `verifyTokenClaims` enforces `iss`, `aud` (`${origin}/mcp`), and `exp`; `checkRequiredScopes` wraps MCP SDK `requireScopes` for per-tool scopes; no user token is ever forwarded downstream. | `test/security.test.ts` ("refuses wrong-audience, wrong-issuer, expired tokens, and missing scopes") |
| **3** | **Unconfirmed or replayed destructive actions** (`remove_member`, `clear_draft`) | Two-step elicitation + fallback using `createRequestStateCodec` sealed with `REQUEST_STATE_SECRET` (HMAC-SHA256, 300s TTL), bound to `orgId:userId:toolName:argsHash`. Rejects tampered, expired, changed-argument, or cross-user/cross-company tokens. | `test/security.test.ts` ("enforces sealed confirmation on destructive tools and rejects tampered, changed-arg, expired, or cross-company replays") |
| **4** | **Prompt injection via outsider-written data** (CSV imports, customer names, events) | All untrusted text in `list_recent_events` is framed with `[UNTRUSTED_DATA]`; server enforces `assertAdmin` + sealed confirmation on writes so injected instructions in data cannot trigger unauthorized writes; React widgets render text safely (no `dangerouslySetInnerHTML`). | `test/security.test.ts` ("prevents prompt injection in imported customer/event data from causing unauthorized writes") |
| **5** | **Stale authority in background jobs** (removed/demoted user in Queues, Workflows, Tasks, Events) | `processImportBatch`, `publishReportWithAuthorityCheck`, `updateTaskInputForTenant`, and `deliverEventToCompanySubscribers` re-check `resolveTenantContext` in D1 right before acting. | `test/queues.test.ts`, `test/workflows.test.ts`, `test/tasks.test.ts` |
| **6** | **Webhook SSRF** | `validateWebhookUrl` enforces HTTPS only, blocks localhost/private/link-local/internal hosts, and `fetch` uses `redirect: "manual"`. | `test/events.test.ts` |
| **7** | **Oversized / malformed inputs & abuse** | Strict Zod `.max()` bounds on limits, CSV size (50,000 chars / 500 rows), emails, and confirmation tokens; 20/min per-user write rate limit in `UserState` DO. | `test/security.test.ts`, `test/durable-objects.test.ts` |
| **8** | **Secret leakage & missing audit trail** | Structured `logAuditEvent` logs `{ timestamp, orgId, userId, toolName, durationMs, outcome }` with zero secrets or PII; `.dev.vars` is gitignored. | `test/security.test.ts` ("emits structured audit logs without secrets or PII") |

## 3. Secret Rotation Runbook
- **`BETTER_AUTH_SECRET`**: Generate a new 32-byte hex key, run `npx wrangler secret put BETTER_AUTH_SECRET`, and re-authenticate active sessions.
- **`REQUEST_STATE_SECRET`**: Generate a new 32-byte hex key, run `npx wrangler secret put REQUEST_STATE_SECRET` (in-flight confirmation challenges expire within 5 minutes and users simply re-request confirmation).
- **Neon `stockroom_app` password**: Rotate via `ALTER ROLE stockroom_app WITH PASSWORD '...'`, update Hyperdrive configs (`npx wrangler hyperdrive update`), and update `.dev.vars`.
