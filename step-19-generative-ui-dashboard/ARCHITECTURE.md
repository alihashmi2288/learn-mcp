# Architecture & Boundaries (`learn-mcp-step-17`)

This document defines the structural boundaries for the Stockroom MCP Server. Every change — whether written by a human or a coding agent — must stay inside these boundaries. `scripts/check-architecture.sh` enforces the checkable rules in CI on every push.

> **Rule-change policy:** Never change a boundary in `ARCHITECTURE.md` and the code it governs in the same commit. Rule changes must be reviewed on their own commit.

## 1. Module Responsibilities

| Module | Owns | Must NOT Do |
| --- | --- | --- |
| `src/db.ts` | Postgres (`pg`) driver import, `forTenant()` transactions, `set_config('app.tenant_id', ...)`, seeding helpers | Read HTTP headers or trust unverified tenant claims |
| `src/tenant.ts` | `TenantContext` type, `resolveTenantContext()` (D1 membership check), `tenantKey()`, `tenantObjectName()`, `assertAdmin()` | Import `pg` or execute SQL against Neon directly |
| `src/tenant-router.ts` | Tier routing (`shared` vs `dedicated` Hyperdrive binding) via `routeTenant()` | Bypass `forTenant()` or construct raw `pg.Client` |
| `src/security.ts` | `verifyTokenClaims()`, `checkRequiredScopes()`, HMAC-SHA256 `confirmation_token` codec, `frameUntrustedText()`, `logAuditEvent()` | Mutate database state or bypass `assertAdmin()` |
| `src/observability.ts` | Structured JSON spans (`withSpan`), `/health` endpoint payload, safe telemetry fields | Log secrets, bearer tokens, passwords, or full PII |
| `src/user-state.ts` | Per-user SQLite Durable Object (`UserState`), rate limiting, draft orders, event subscriptions | Accept arbitrary org IDs from client arguments |
| `src/imports.ts` | CSV validation and idempotent queue consumer (`processImportBatch`) | Bypass `resolveTenantContext()` or `routeTenant()` |
| `src/workflows.ts` | `GenerateSalesReportWorkflow` durable steps & approval wait | Skip runtime org membership verification |
| `src/tasks.ts` | `io.modelcontextprotocol/tasks` lifecycle helpers | Expose task results across organizations |
| `src/events.ts` | Transactional outbox consumer, SSRF-safe webhook delivery (`validateWebhookUrl`), event polling | Deliver webhooks to private/loopback IPs |
| `src/index.ts` | OAuth/CIMD HTTP routes, MCP server tool/resource/prompt registration, queue router | Import `pg` directly or accept `orgId`/`userId` in tool schemas |
| `widgets/` | React MCP App UIs (`OrdersTable`, `SalesChart`, `OrderForm`, `TaskStatus`) | Import server modules (`src/`) or database drivers |

## 2. Hard Boundaries (Enforced by `scripts/check-architecture.sh`)

1. **Single Database Driver & Transaction Boundary (`RULE-DB-01`)**
   - Only `src/db.ts` may import `"pg"`, open a transaction (`BEGIN ISOLATION LEVEL`), or call `set_config('app.tenant_id', ...)`.
   - Tools, resources, widgets, workflows, and queue consumers must go through `routeTenant()` -> `forTenant()`.

2. **Tenant Key & Durable Object Naming (`RULE-TENANT-02`)**
   - KV keys and Durable Object names must be built through `tenantKey()` and `tenantObjectName()` in `src/tenant.ts` (with `src/user-state.ts` handling DO-internal keys).
   - No raw `org:` key prefix interpolation in `src/index.ts`, `src/imports.ts`, `src/events.ts`, or `src/workflows.ts`.

3. **Zero Trust in Tool Input Schemas (`RULE-SCHEMA-03`)**
   - No MCP tool `inputSchema` may expose `org_id`, `orgId`, `user_id`, or `userId` parameters. Identity and tenant context always come from the verified OAuth token + live D1 `member` lookup.

4. **Frontend / Widget Isolation (`RULE-WIDGET-04`)**
   - Files inside `widgets/` must never import `pg` or any `../src/` server module.

## 3. What Static Checks Cannot Catch

`scripts/check-architecture.sh` uses `grep` pattern matching over source files. It cannot detect:
- Dynamic imports (`await import(...)`), obfuscated string concatenation, or indirect re-exports.
- SQL queries inside `forTenant()` that omit `WHERE org_id = $1` (though Postgres RLS provides defense-in-depth).
- Missing runtime D1 membership checks inside new async handlers.
- Semantic bugs in tool descriptions or prompt injection vulnerabilities.
