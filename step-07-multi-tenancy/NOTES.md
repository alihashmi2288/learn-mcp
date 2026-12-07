https://learn-mcp-step-07.hashmi-ali2288.workers.dev/mcp

# Step 07: Multi-Tenant MCP Servers and Databases

## Deployed Resources
- **Worker:** `learn-mcp-step-07` (`https://learn-mcp-step-07.hashmi-ali2288.workers.dev/mcp`)
- **D1 Auth DB:** `learn-mcp-step-07-auth` (`b6fd88b5-3488-43f9-a19f-a553c8082cae`)
- **KV Namespace:** `TENANT_KV` (`4d39d1e302454540bfc986edbeec0438`)
- **Shared Hyperdrive:** `learn-mcp-step-07-shared` (`5fc7f5c0c0bd4a2bb5f5f748fe3f8455`, `--caching-disabled=true`) -> Neon `learn_mcp_step07`
- **Dedicated Enterprise Hyperdrive:** `learn-mcp-step-07-enterprise` (`44bc082340094cec8d58cbdc45613bc4`, `--caching-disabled=true`) -> Neon `learn_mcp_step07_enterprise`

## Key Implementation Details
- **Decision Record:** See [TENANCY.md](./TENANCY.md) for the Pool vs. Bridge vs. Silo comparison, hybrid Pool + Silo architecture, and cross-tenant test results.
- **Single Tenant Context (`src/tenant.ts`):** `resolveTenantContext()` runs once per request from the verified Better Auth token/session, re-checking `member` and `tenants` in D1 on every call so removed members or demoted admins lose access immediately. Includes `tenantKey()`, `tenantObjectName()`, `createTenantEnvelope()`, and `assertAdmin()`.
- **Tier-Transparent Tenant Router (`src/tenant-router.ts`):** `routeTenant()` routes `shared` tenants to `HYPERDRIVE` (Forced RLS) and `dedicated` tenants to `HYPERDRIVE_ENTERPRISE` (dedicated Neon DB). All 4 dev/prod databases stay in sync via `npm run migrate:all`.
- **Multi-Tenant Tools, Resources & Prompts (`src/index.ts`):**
  - `list_my_companies`, `get_company_settings` (cached in `TENANT_KV` via `tenantKey(ctx, "settings")`), `update_company_settings` (admin-only, clears KV cache), `invite_member` (admin-only), `remove_member` (admin-only), plus Step 06's `describe_schema`, `list_orders`, `get_sales_summary`, `create_order`, `answer_business_question`, and `compare_designs`.
  - Resources: `stockroom://company/settings` and `stockroom://orders/{orderId}` (identical `"Not found"` error for missing or cross-tenant IDs).
  - Company picker on `/consent` (`POST /api/auth/organization/set-active`) and `/accept-invite` page for signed-in invitees with matching verified email.

## Reflection
- **What I learned:** How to combine a shared-schema Pool tier (Forced RLS) and a dedicated-database Silo tier behind one `routeTenant()` helper, and why re-checking membership on every request closes the stale-token gap after member removal or demotion.
- **What was hard and how I got past it:** Stripping `--` SQL comment lines in the Vitest D1 setup initially dropped `0002_tenants.sql` because the comment sat before the first semicolon; filtering comment lines before splitting on `;` fixed both test suites (`11/11` passing).
- **What I will learn next on my own:** How to add semantic search with pgvector and Workers AI (`bge-m3`) scoped per tenant that cites sources or abstains (Step 08).
