# Production Setup (`learn-mcp-step-18`)

## 1. Environments Overview

| Environment | Worker Name | URL | Purpose |
| --- | --- | --- | --- |
| **dev** | `learn-mcp-step-18-dev` (or local `wrangler dev`) | `http://localhost:8787/mcp` | Local development against `learn_mcp_step18_dev` |
| **staging** | `learn-mcp-step-18-staging` | `https://learn-mcp-step-18-staging.hashmi-ali2288.workers.dev/mcp` | Pre-release gate: integration tests + cross-tenant suite + evals |
| **production** (default) | `learn-mcp-step-18` | `https://learn-mcp-step-18.hashmi-ali2288.workers.dev/mcp` (or custom domain `https://mcp.stockroom.example.com/mcp`) | Live customer traffic |

## 2. Bindings & Isolation Per Environment

- **KV (`TENANT_KV`):**
  - Staging uses `TENANT_KV_STEP_18_STAGING`.
  - Production uses `TENANT_KV_STEP_18`.
- **Queues (`ORDER_IMPORTS_QUEUE`, `EVENTS_QUEUE`):**
  - Staging uses `learn-mcp-step-18-staging-order-imports` (+ `-dlq`) and `learn-mcp-step-18-staging-events` (+ `-dlq`).
  - Production uses `learn-mcp-step-18-order-imports` (+ `-dlq`) and `learn-mcp-step-18-events` (+ `-dlq`).
- **Workflows (`GENERATE_SALES_REPORT`):**
  - Staging uses `generate-sales-report-step-18-staging`.
  - Production uses `generate-sales-report-step-18`.
- **Durable Objects (`USER_STATE`):**
  - Bound per Worker (`UserState` SQLite-backed DO), so staging and production DO storage never overlap.
- **Database (`AUTH_DB` & `HYPERDRIVE` / `HYPERDRIVE_ENTERPRISE`):**
  - Neon databases are provisioned separately (`learn_mcp_step18_dev`, `learn_mcp_step18`, `learn_mcp_step18_enterprise_dev`, `learn_mcp_step18_enterprise`).
  - *Cloudflare Free-Tier Note:* Our Cloudflare account reached the 10-database D1 limit and 10-config Hyperdrive limit on earlier steps, so `wrangler.jsonc` reuses `learn-mcp-step-13-auth` (`06fc5dfd-3c78-4093-898c-67c41a46867a`) and Hyperdrive IDs (`3ce03118...`, `54c1aad0...`). In a paid production account, each environment gets its own D1 database and Hyperdrive config.

## 3. Secrets Per Environment

Never commit `.dev.vars`. Upload secrets separately per environment via Wrangler:

```bash
# Staging
npx wrangler secret put BETTER_AUTH_SECRET --env staging
npx wrangler secret put REQUEST_STATE_SECRET --env staging
npx wrangler secret put BETTER_AUTH_URL --env staging   # https://learn-mcp-step-18-staging.hashmi-ali2288.workers.dev

# Production
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put REQUEST_STATE_SECRET
npx wrangler secret put BETTER_AUTH_URL                 # https://learn-mcp-step-18.hashmi-ali2288.workers.dev
```

## 4. Custom Domain Setup

To attach a custom domain (e.g., `mcp.stockroom.example.com`) to production:
1. Add the domain zone to Cloudflare DNS.
2. In `wrangler.jsonc` (top-level / `env.production`), add:
   ```jsonc
   "routes": [
     { "pattern": "mcp.stockroom.example.com", "custom_domain": true }
   ]
   ```
3. Update `BETTER_AUTH_URL` secret to `https://mcp.stockroom.example.com` and re-authenticate clients (because OAuth token `aud` / resource metadata changes with the URL).
