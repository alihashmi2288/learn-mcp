https://learn-mcp-step-20.hashmi-ali2288.workers.dev/mcp

# Step 20: Billing and Distribution: Charging for Your Server and Listing It

## Billing Architecture & Stripe Integration

- **Plans in Neon (`db/migrations/012_billing.sql`):**
  - `free` ($0/mo, 100 tool calls, 2 report runs)
  - `pro` ($29/mo, 2,000 tool calls, 50 report runs)
  - `team` ($99/mo, 10,000 tool calls, 250 report runs)
- **Server-Side Metering (`src/billing.ts`):**
  - `CompanyBilling` Durable Object keyed strictly by `tenantObjectName(orgId)` (`org:<orgId>`) meters monthly `tool_calls` and `report_runs` atomically.
  - Every tool call (except `get_my_plan` and `upgrade_plan`) is checked against the company's active plan and monthly quota before execution.
- **Stripe Checkout & Webhooks Outside Chat:**
  - `upgrade_plan` (owner/admin-only) creates a Checkout session recorded against `authCtx.orgId` in `checkout_sessions` and returns a URL-mode elicitation (`input_required`) pointing to Stripe Checkout outside the chat (with a plain upgrade link fallback).
  - `POST /webhooks/stripe` verifies `Stripe-Signature` HMAC-SHA256 via Web Crypto, resolves `org_id` strictly via narrow `SECURITY DEFINER` lookups (`resolve_checkout_session_org` / `resolve_subscription_org` — never from metadata), deduplicates via `stripe_webhook_events`, ignores stale out-of-order events (`event.created < last_event_created`), and stops queued imports/reports at their next runtime check on `customer.subscription.deleted`.
- **Directory Readiness (`DISTRIBUTION.md`, `/privacy`, `/terms`):**
  - Includes `CHATGPT_LISTING_MODE=true` support to comply with OpenAI's Section 5.1 commerce/monetization rules while keeping server-side limits enforced.

## Automated Verification

- `scripts/check-architecture.sh`: PASSED (`RULE-DB-01`, `RULE-TENANT-02`, `RULE-SCHEMA-03`, `RULE-WIDGET-04`)
- `npm run typecheck`: PASSED (`wrangler types && tsc`)
- `npm test`: PASSED (13/13 test files, including `test/billing.test.ts`)

## Reflection

- **What I learned:** Enforcing billing limits in a per-company Durable Object (`org:<orgId>`) prevents concurrent requests from racing past quotas, and resolving webhook tenants from server-recorded `checkout_sessions` prevents metadata spoofing.
- **What was hard and how I got past it:** Designing unauthenticated Stripe webhook tenant resolution under Forced RLS without breaking tenant isolation; solved with narrow `SECURITY DEFINER` SQL functions (`resolve_checkout_session_org`, `resolve_subscription_org`) inside `src/db.ts` that return only `org_id`.
- **What I will learn next on my own:** Building a brand-new domain MCP App capstone from scratch in Step 21 using the same security, tenancy, and Generative UI stack.
