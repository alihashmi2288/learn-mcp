# Step 07: Multi-Tenancy Architecture & Decision Record (`TENANCY.md`)

## 1. Isolation-Model Comparison

| Dimension | Shared Schema + Forced RLS (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| :--- | :--- | :--- | :--- |
| **Isolation** | Logical isolation enforced by Postgres `ENABLE` + `FORCE ROW LEVEL SECURITY` (`USING` + `WITH CHECK`), `NOBYPASSRLS` role, and explicit `org_id` filters. | Namespace isolation (`tenant_<id>.orders`), still sharing one Postgres instance/catalog. | Physical/database-level isolation (separate catalog, separate Hyperdrive config, or separate Neon project/branch). |
| **Cost** | Lowest cost per tenant; scales to thousands of small distributors on one pool. | Moderate; Postgres catalog bloat above ~1,000 schemas slows planning & dumps. | Highest cost per tenant; dedicated connection pools and Hyperdrive configs per enterprise customer. |
| **Migrations** | Single migration run updates all shared-tier tenants atomically. | Must loop DDL across every tenant schema; partial failures leave schemas out of sync. | Must run numbered migrations across every tenant database (`npm run migrate:all`) to prevent drift. |
| **Noisy Neighbours** | Shared IOPS, CPU, and connection pool; requires per-tenant rate limits/quotas. | Still shares one Postgres database's CPU, memory, and I/O. | Isolated connection pool & database resources; enterprise workload never slows shared distributors. |
| **Backups & PITR** | Database-wide PITR; single-tenant restore requires filtered export/import. | Database-wide PITR; schema-level `pg_dump` possible but slower at scale. | Independent database/branch backups and point-in-time recovery per enterprise tenant. |
| **Compliance** | Suitable for standard SaaS; may not satisfy strict contractual data-residency or single-tenant DB clauses. | Rarely satisfies "separate database" compliance wording. | Meets enterprise contractual and regulatory requirements for dedicated data stores. |

---

## 2. Architecture Decision

Stockroom uses a **hybrid Pool + Silo model** behind a single **Tenant Router** (`src/tenant-router.ts`):

1. **Shared Tier (`shared`) — Default for distributors:**
   - All shared-tier companies live in the shared Neon database (`learn_mcp_step07`) accessed via `env.HYPERDRIVE` (query caching disabled).
   - Every table has `org_id` in its primary/foreign keys, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and `stockroom_app` (`NOBYPASSRLS`).
   - `forTenant()` opens a transaction and executes `SELECT set_config('app.tenant_id', $1, true)` from the verified token only.
2. **Enterprise Tier (`dedicated`) — For enterprise retailers:**
   - Enterprise companies are registered in `tenants` (`tier = 'dedicated'`, `hyperdrive_binding = 'HYPERDRIVE_ENTERPRISE'`) and routed to their own dedicated Neon database (`learn_mcp_step07_enterprise`) via `env.HYPERDRIVE_ENTERPRISE`.
   - The exact same numbered migrations (`001`–`005`) are applied to both shared and dedicated databases via `npm run migrate:all`.
   - **Zero tier awareness in tools:** Every tool, resource, and prompt calls `routeTenant(env, ctx, fn)` without knowing whether the tenant is `shared` or `dedicated`.

---

## 3. Every Place the Server Touches Company Data

| Surface | Tenant Context Source & Isolation Control |
| :--- | :--- |
| **Auth & Context (`src/tenant.ts`)** | `resolveTenantContext()` runs once per `/mcp` request from the verified Better Auth JWT or opaque `oauthAccessToken`. It re-queries `member` and `tenants` on **every** request so a removed member or demoted admin loses access on their very next call. |
| **MCP Tools (`src/index.ts`)** | `describe_schema`, `list_orders`, `get_sales_summary`, `create_order`, `answer_business_question`, `compare_designs`, `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`. **No tool accepts `org_id` or `user_id` as input.** |
| **MCP Resources** | `stockroom://orders/{orderId}` and `stockroom://company/settings` — read strictly inside `routeTenant(env, ctx, ...)` and return identical `"Not found"` errors for missing or cross-tenant IDs. |
| **MCP Prompts** | `sales_review` — injects `ctx.orgName` and `ctx.orgId` from the verified context only. |
| **Workers KV (`TENANT_KV`)** | Every key is built via `tenantKey(ctx, ...parts)` -> `org:<orgId>:...` (e.g. `org:<orgId>:settings`). |
| **Durable Objects / Envelopes** | `tenantObjectName(ctx, name)` and `TenantEnvelope` (`{ orgId, userId, requestId }`) in `src/tenant.ts` prepare Steps 11–15 for tenant-scoped DOs, Queues, Workflows, Tasks, and Events. |
| **Invitations (`/accept-invite`)** | Because the server sends no outbound email, invitations are accepted on `/accept-invite` only by a signed-in user whose verified email matches the invitation's email. |

---

## 4. Cross-Tenant Isolation Test Results (`test/tenancy/`)

`npm run typecheck && npm test` passed **11/11 tests across 2 test files**:
- **`test/tenancy/isolation.test.ts` (5/5 passed):**
  1. `tenantKey()`, `tenantObjectName()`, and `createTenantEnvelope()` unit tests (colons sanitized, `org:<orgId>:...` prefix enforced).
  2. Shared-tier (`org-shared` -> `HYPERDRIVE`) vs. dedicated-tier (`org-enterprise` -> `HYPERDRIVE_ENTERPRISE`) routing verified; guessed enterprise `order_id` via `stockroom://orders/{orderId}` returns the identical `"Not found: order does not exist."` error as a nonexistent order, and 0 rows exist in the shared database.
  3. Per-tenant KV settings cache isolation (`org:org-shared:settings` vs. `org:org-enterprise:settings`) and cache invalidation on `update_company_settings`.
  4. Role enforcement (`member` blocked from `update_company_settings` and `invite_member` with `Forbidden`), cross-company switching blocked (`resolveTenantContext` returns `null`), and immediate revocation (`remove_member` causes next `resolveTenantContext` call to return `null`).
  5. Architecture check confirming **zero** MCP tool input schemas accept `org_id` or `user_id`.
- **`test/index.test.ts` (6/6 passed):** `NOBYPASSRLS` role check, keyset pagination, sales summaries, atomic `create_order` + rollback, data matrix across all business tables, and explicit `org_id` query check.
