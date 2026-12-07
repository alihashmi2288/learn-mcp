# Step 20: Directory Distribution & Submission Checklist

## 1. Distribution Strategy: Public Directory vs. Custom Connector

- **Public Directory (`claude.ai` Connectors Directory & ChatGPT Plugin Directory):** Used for multi-tenant SaaS distribution where new customer companies sign up via OAuth 2.1 + Better Auth and choose Free, Pro, or Team plans.
- **Custom Connector:** Used for single-client enterprise deployments where the server URL is added directly in the client's workspace behind the client's own SSO/OAuth.

## 2. Claude Connectors Directory Checklist

- [x] **Streamable HTTP `/mcp` endpoint** deployed at `https://learn-mcp-step-20.hashmi-ali2288.workers.dev/mcp`
- [x] **OAuth 2.1 + PKCE + Dynamic Client Registration / CIMD** configured (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`)
- [x] **Tool Annotations** (`readOnlyHint`, `destructiveHint`, `idempotentHint`) on every tool
- [x] **Server-side Tenant Isolation** (Forced RLS on Neon + `CompanyBilling` DO keyed by `org:<orgId>`)
- [x] **Payment Outside Chat:** `upgrade_plan` returns URL-mode elicitation to Stripe Checkout; `ui://stockroom/plan-usage.html` contains no embedded card form
- [x] **Privacy Policy & Terms:** Served at `/privacy` and `/terms`
- [ ] **Reviewer Test Account & Screenshots:** `reviewer@stockroom.example` credentials + `claude.png` / `chatgpt.png` (captured in manual pass)

## 3. OpenAI ChatGPT Plugin Directory Compliance (Section 5.1)

OpenAI's plugin guidelines (Section 5.1, Commerce and monetization) prohibit a listed ChatGPT plugin from selling subscriptions, showing upgrade CTAs, or linking to external checkout inside the chat.

- **Configuration Flag:** Set `CHATGPT_LISTING_MODE=true` in `wrangler.jsonc` / Worker env for the ChatGPT directory deployment.
- **Behavior when `CHATGPT_LISTING_MODE=true`:**
  - Server-side plan limits and `CompanyBilling` Durable Object metering remain **fully enforced**.
  - `get_my_plan` sets `upgrade_url: null` and omits the Stripe upgrade button in `ui://stockroom/plan-usage.html`.
  - `upgrade_plan` returns a neutral disabled message without promotional links.
  - Limit-reached errors direct the user to their workspace administrator instead of linking to Checkout.

## 4. Privacy Policy & Terms Draft

- **Privacy Policy (`/privacy`):** Stockroom processes only authenticated company sales, order, and billing metadata scoped by OAuth 2.1 and Postgres Row-Level Security. Payment card details are handled exclusively on Stripe Checkout and never pass through chat or MCP tools.
- **Terms of Service (`/terms`):** Subscriptions (`Free` $0 / 100 calls / 2 reports, `Pro` $29 / 2,000 calls / 50 reports, `Team` $99 / 10,000 calls / 250 reports) are billed monthly via Stripe in test mode. Usage limits are enforced per company per calendar month.

## 5. Reviewer Test Account Plan

- **Email:** `reviewer@stockroom.example` (seeded in `AUTH_DB` with role `admin` on demo company `Demo Store`)
- **Test Flow:**
  1. Connect `/mcp` and sign in via OAuth.
  2. Call `get_my_plan` to inspect Free plan limits (`100` tool calls / `2` report runs).
  3. Run `get_dashboard_kpis`, `get_sales_summary`, and `list_orders`.
  4. (Claude only) Call `upgrade_plan` (`plan: "pro"`) as admin to verify URL-mode Stripe Checkout elicitation.
