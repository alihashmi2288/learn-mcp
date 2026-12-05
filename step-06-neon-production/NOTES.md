https://learn-mcp-step-06.hashmi-ali2288.workers.dev/mcp

# Step 06: Production Data Tools on Neon (Hyperdrive, Writes & Forced RLS)

## Deployed Resources
- **Worker:** `learn-mcp-step-06` (`https://learn-mcp-step-06.hashmi-ali2288.workers.dev/mcp`)
- **D1 Auth DB:** `learn-mcp-step-06-auth` (`dcca6bac-4469-4b68-b2ae-9d5cd618a4b0`)
- **Hyperdrive:** `learn-mcp-step-06-db` (`b77b8dc7abc14c168899a52f9c3fc7d4`, `--caching-disabled=true`)
- **Neon Databases:** `learn_mcp_step06` (production) and `learn_mcp_step06_dev` (local dev)

## Production Architecture & Security Controls
1. **Hyperdrive Pooling with Caching Off:** Cloudflare Workers are short-lived isolates; Hyperdrive pools Postgres connections so concurrent MCP tool calls do not exhaust Neon's connection limit. Hyperdrive query caching is explicitly disabled (`--caching-disabled=true`) because a query cache keys on SQL text and parameters rather than the transaction-local `app.tenant_id` setting, which could otherwise serve Company A's cached rows to Company B.
2. **Two Roles (Owner vs. Connector):** Migrations run as `neondb_owner`. The Worker connects through Hyperdrive as `stockroom_app`, created in SQL (`003_rls_and_role.sql`) with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` (verified by test: `rolbypassrls === false`).
3. **One Company Per Transaction (`forTenant`):** Every tool call runs inside `forTenant()`, which opens a transaction, executes `SELECT set_config('app.tenant_id', $1, true)` using the verified `orgId` from Better Auth's session/token, runs all queries, and commits or rolls back.
4. **Forced RLS & Closed Gaps (Lesson 19.10):**
   - `ENABLE` + `FORCE ROW LEVEL SECURITY` on `customers`, `categories`, `products`, `orders`, `order_items`, and `staging.flat_sales` with `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`.
   - `BEFORE TRUNCATE` trigger (`prevent_truncate()`) blocks `TRUNCATE` for all roles including the owner.
   - Identical `"Not found: ..."` errors whether an ID is missing or belongs to another company.
   - No `SECURITY DEFINER` functions or non-`security_invoker` views exposed to `stockroom_app`.
5. **Tools:**
   - `list_orders`: Keyset cursor pagination (`(order_date, order_id) < ($date, $id)`) with filters (`status`, `customer_id`, `product_id`, `date_from`, `date_to`) and page summary.
   - `get_sales_summary`: Aggregated totals by `month`, `product`, or `customer` with optional date range.
   - `create_order`: Strict Zod validation + atomic `REPEATABLE READ` transaction inserting `orders` and `order_items` while copying `products.current_price` into `order_items.unit_price`.

## Which Check Catches Which Bug (Lesson 19.12)
- **Bug 1 — `WITH CHECK (true)` on a policy:** Caught by the **data matrix test**, where an `INSERT` for `org-beta` inside `forTenant(..., 'org-alpha')` must fail with a row-level security violation.
- **Bug 2 — Query run outside `forTenant()`:** Caught by the **fail-closed data matrix check** (querying without `app.tenant_id` set returns 0 rows) and the static check banning `createPgClient(` in `src/index.ts`.
- **Bug 3 — Tool query missing `WHERE org_id = $1`:** **Not** caught by the data matrix alone because Postgres RLS still filters out other companies' rows. Caught by the **query check test**, which inspects every SQL query in `QUESTION_SQL` and `src/index.ts` for explicit `org_id` filtering.

## Reflection
- **What I learned:** How Cloudflare Hyperdrive pools Postgres connections for stateless Workers, why query caching must be disabled when using transaction-local RLS (`set_config(..., true)`), and how `FORCE ROW LEVEL SECURITY` + `NOBYPASSRLS` + `forTenant()` form defense-in-depth with explicit `org_id` filters.
- **What was hard and how I got past it:** Granting table privileges to `stockroom_app` initially missed `USAGE, SELECT ON ALL SEQUENCES` for `staging.flat_sales.id`, and Miniflare's `@cloudflare/vitest-plugin` needed `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` loaded into `process.env` in `vitest.config.ts`; adding `004_grant_sequences.sql` and loading `.dev.vars` in `vitest.config.ts` resolved both cleanly.
- **What I will learn next on my own:** How to design multi-tenant MCP servers where users belong to multiple organizations and switch tenants safely (Step 07).
