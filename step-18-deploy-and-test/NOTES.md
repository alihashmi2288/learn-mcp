Live MCP URL (Production): https://learn-mcp-step-18.hashmi-ali2288.workers.dev/mcp
Staging MCP URL: https://learn-mcp-step-18-staging.hashmi-ali2288.workers.dev/mcp
Production Health URL: https://learn-mcp-step-18.hashmi-ali2288.workers.dev/health
Staging Health URL: https://learn-mcp-step-18-staging.hashmi-ali2288.workers.dev/health
Project Defence #5 Video: https://www.youtube.com/watch?v=6q5djS7_ijA (Public, 4:46)

## Practice
Practice: 1 C, 2 A, 3 B, 4 C, 5 B, 6 A, 7 D, 8 C, 9 D, 10 A (10/10)

## What Was Built
- **Separate Staging & Production Environments (`wrangler.jsonc`, `package.json`, `PRODUCTION_SETUP.md`):**
  - `staging` (`learn-mcp-step-18-staging`): Dedicated KV (`TENANT_KV_STEP_18_STAGING` = `c6c8a5ce926f4ab3b61aee25f75871b2`), staging Queues (`learn-mcp-step-18-staging-order-imports`, `-dlq`, `learn-mcp-step-18-staging-events`, `-dlq`), Workflow (`generate-sales-report-step-18-staging`), Durable Object (`UserState`), `ENVIRONMENT="staging"`, and separate Wrangler secrets.
  - `production` (`learn-mcp-step-18`): Dedicated KV (`TENANT_KV_STEP_18` = `0fa5eeb4394d4171a73c5b0da607c940`), production Queues (`learn-mcp-step-18-order-imports`, `-dlq`, `learn-mcp-step-18-events`, `-dlq`), Workflow (`generate-sales-report-step-18`), Durable Object (`UserState`), `ENVIRONMENT="production"`, and separate Wrangler secrets.
  - Dedicated Neon databases (`learn_mcp_step18`, `learn_mcp_step18_enterprise`, `learn_mcp_step18_dev`, `learn_mcp_step18_enterprise_dev`) migrated cleanly across all 11 migrations. (*Cloudflare Free-Tier Note:* Account hit the 10-database D1 limit and 10-config Hyperdrive limit on earlier steps, so `AUTH_DB` reuses `learn-mcp-step-13-auth` and Hyperdrive reuses `3ce03118...`/`54c1aad0...`.)
  - `GET /health` and `GET /` now report `environment` (`"staging"` or `"production"`).
- **CI/CD Pipeline (`.github/workflows/ci-step-18.yml`):**
  - Runs `check-architecture.sh`, `build:widgets`, `typecheck`, `evals`, and full Workers Vitest suite (including `test/tenancy/isolation.test.ts`) on every push/PR, then gates `deploy-staging` -> staging `evals` -> manual-approval `deploy-production`.
- **Cross-Client Test Plan & Release Runbook:**
  - `CROSS_CLIENT_TEST_PLAN.md` covers auth, isolation, and every tool/widget across `claude.ai`, Claude Desktop, and ChatGPT.
  - `RELEASE_CHECKLIST.md` covers pre-release gates, versioning, 60-minute post-release monitoring, and rollback.

## Practice Rollback Output
```text
Uploaded v2 candidate: fccde4b7-1ebc-46fb-af16-9a55253b62b6 ("v2 release candidate before practice rollback")
Ran: npx wrangler rollback --env production --yes --message "Practice rollback to v1"
SUCCESS Worker Version 124ed5c4-de8e-4721-b98e-e872927c32df has been deployed to 100% of traffic.
Current Version ID: 124ed5c4-de8e-4721-b98e-e872927c32df
```

## Verification
- `bash scripts/check-architecture.sh` -> PASSED
- `npm run typecheck` -> PASSED (`wrangler types && tsc` generated `StagingEnv` & `ProductionEnv`)
- `npm run evals` -> PASSED (30 prompts validated across 26 tools)
- `npm test` -> PASSED (12/12 test files, 45/45 tests passing in Cloudflare Workers Vitest runtime)
- Smoke tested both `https://learn-mcp-step-18-staging.hashmi-ali2288.workers.dev/health` (`"environment":"staging"`) and `https://learn-mcp-step-18.hashmi-ali2288.workers.dev/health` (`"environment":"production"`) + `/mcp` (`401` OAuth challenge).

## Reflection
- **What I learned:** Separating staging and production bindings (KV, Queues, Workflows, secrets) and practicing `wrangler rollback` before real users arrive turns a bad release into a 10-second recovery instead of an outage.
- **What was hard and how I got past it:** Wrangler environments do not inherit top-level bindings (`kv_namespaces`, `d1_databases`, `queues`, `workflows`, `hyperdrive`, `durable_objects`), so defining them explicitly inside `env.staging` and `env.production` kept `wrangler types` and deploys cleanly isolated.
- **What I will learn next on my own:** Attach a custom Cloudflare domain (`mcp.<domain>`) to production and configure GitHub Actions `production` environment reviewers with `CLOUDFLARE_API_TOKEN` for zero-touch gated releases.
