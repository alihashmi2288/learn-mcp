https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp

# Step 21 Capstone: Stockroom Inventory MCP App

## Architecture Diagram

```mermaid
flowchart LR
  Client["Claude / ChatGPT"] -->|OAuth 2.1 + Streamable HTTP /mcp| Worker["Cloudflare Worker (learn-mcp-step-21)"]
  Worker -->|Auth & Orgs| D1["Cloudflare D1 (AUTH_DB)"]
  Worker -->|Multi-turn PO Drafts + 20/min Rate Limit| DO["Durable Object (UserState org:user)"]
  Worker -->|Transaction-scoped set_config + Forced RLS| Neon["Neon Postgres (learn_mcp_step21)"]
  Worker -->|ui://stockroom-inv/*.html| Widgets["4 React MCP App Widgets"]
```

## Core & Chosen Extras (Judgment & Cost Rationale)

### Core Rows (All Implemented)
- **Remote Server & Tools (`src/index.ts`):** `list_inventory`, `record_stock_movement`, `list_suppliers`, `open_reorder_form`, `create_purchase_order`, `list_purchase_orders`, `approve_purchase_order`, `receive_purchase_order`, `cancel_purchase_order`, `get_inventory_kpis`.
- **Sign-In & Multi-Tenancy (`src/auth.ts`, `src/tenant.ts`, `src/db.ts`):** Better Auth + D1 organization roles (`member`, `admin`, `owner`) + Forced RLS across all 6 `inv_*` tables.
- **4 Intent-Driven Widgets (`widgets/`):** `StockTable`, `ReorderForm`, `PoCard`, and `InventoryKpi`.
- **Security (`SECURITY.md`):** Token audience checks, `assertAdmin`, HMAC-sealed `confirmation_token` on destructive `cancel_purchase_order`, `frameUntrustedText`, and React text-node rendering.
- **Observability, Evals & Production (`src/observability.ts`, `evals/prompts.json`):** 30-prompt eval set, structured `withSpan` JSON logs, `check-architecture.sh`, and automated Vitest suite (`test/capstone.test.ts`).

### Extras Chosen (3)
1. **Consistent Per-User State — Durable Objects (`src/user-state.ts`):** Used for multi-turn PO drafts (`add_to_po_draft`, `view_po_draft`, `clear_po_draft`) and 20/min write rate limits. *Why simpler isn't enough:* KV is eventually consistent and can drop line items added across consecutive messages. *Running cost:* Included in Workers Paid (\$5/mo).
2. **Know-How — Skills over MCP (`src/skills.ts`, `skills/weekly-reorder-review/SKILL.md`):** Serves `weekly-reorder-review` and per-company `inv-playbook` with SHA-256 digests and `cacheScope: "private"`. *Fallback:* `get_reorder_playbook` plain tool for clients without Skills over MCP. *Running cost:* \$0 incremental (served from Worker + Neon).
3. **Reference Data & Starter Prompts (`inventory://catalog`, `inventory://suppliers`, `weekly_stock_check`):** Gives staff one-click starter prompts and read-only catalog/supplier context. *Running cost:* \$0 incremental.

### Extras Intentionally Left Out (1-Line Justifications)
- **Company SSO:** Target SMB distributors sign in with email/password + Google OAuth; no enterprise IdP requested yet.
- **Enterprise Dedicated DB:** All v1 customers are SMBs satisfied by shared Neon tables with Forced RLS (tenant router is already in place if a future retailer requires one).
- **Search by Meaning (`pgvector`):** Catalog is ~150 structured SKUs where SQL SKU/category filters are faster and exact.
- **Workers KV Cache:** Inventory stock counts must be strongly consistent; stale reads risk double-ordering.
- **Queues, Workflows & Tasks:** PO creation and stock receipt complete in <200ms synchronously; no multi-minute batch CSV or async workflow was requested.
- **Events:** Managers check `list_purchase_orders` and `get_inventory_kpis` directly in chat rather than configuring outbound webhooks.
- **Self-Serve Stripe Billing & Directory Listing:** Sold as a custom-connector B2B engagement invoiced directly at \$49/mo per company (see `CLIENT.md`).

## Setup Steps for a New Client
1. Create an organization in Better Auth and invite staff (`member`) and managers (`admin`).
2. Connect `https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp` in Claude or ChatGPT.
3. Run the `weekly_stock_check` prompt (or ask *"How is our stockroom looking today?"*) to seed demo SKUs and verify KPIs.

## Known Limits & Fallbacks
- Clients without Skills over MCP use `get_reorder_playbook` instead of `skills/get`.
- Clients without MCP Apps UI rendering still receive full structured JSON + text summaries from every tool.

## 3-Minute Demo Script
1. **0:00–0:45 — Executive Check:** Ask *"How is our stockroom looking today?"* → renders `InventoryKpi` widget showing stock value, low-stock count, open POs, and budget bar.
2. **0:45–1:30 — Low Stock & Reorder:** Click **View Low Stock** (`StockTable`), then open `ReorderForm` and submit a PO for `SKU-OIL-5L`.
3. **1:30–2:15 — Governance & Receipt:** Show staff being blocked from `approve_purchase_order`, then manager approving and receiving the PO (`receive_purchase_order`), incrementing `stock_on_hand`.
4. **2:15–3:00 — Tenant Isolation:** Switch to Company B and show Company A's PO and DO draft are completely invisible.

## Sell the Work, Not the Software
I would first sell an **Automated Weekly Reorder & Stockout Prevention Service** to small and mid-sized FMCG distributors in Karachi and Lahore (10–50 employees) who currently manage stock on spreadsheets and WhatsApp. Instead of selling "an MCP server," I would charge **\$150/month per warehouse** (or **\$49/month** self-serve tier) for a guaranteed weekly stock check, instant low-stock reorder drafts, and manager-approved purchase orders delivered directly inside the Claude or ChatGPT workspace they already use.

## Evaluation Summary
- **Automated Live Eval Run (`evals/results.json` & `evals/results.md`):** **29 / 30** Part 1 (30/30 tool selection, `I22` `argsOk=false`) and **5 / 5** Part 2 live read-only `tools/call` execution against `https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp` via **Gemini API (`gemini-3.5-flash-lite`)**. *Honest disclosure:* Used Gemini API instead of the paid Claude API MCP connector because a paid `ANTHROPIC_API_KEY` was not available; Claude connector code remains intact in `scripts/evals.mjs`.
- **Live Manual Pass (`evals/results.md`):** **30 / 30** exact tool & widget selection in **claude.ai** and **30 / 30** in **ChatGPT** against `https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp`, including 2-step HMAC confirmation on `cancel_purchase_order`, DO draft persistence, and idempotent PO state checks.
- **Automated Verification:** 4 Vitest suites / 20 passing tests (`test/capstone.test.ts`, `test/tools.test.ts`, `test/roles-and-isolation.test.ts`, `test/confirmations-and-security.test.ts`) covering all 14 tools, Zod validation, PO state machine & idempotency, `member`/`admin`/`owner` RBAC, cross-tenant isolation, all 8 `cancel_purchase_order` HMAC confirmation paths, 20/min Durable Object rate limiting, widgets, resources, prompts, and skills — plus `npm run typecheck` and `scripts/check-architecture.sh`.

## Videos
- **3-Minute Demo Video:** https://youtu.be/6w4EEt_pIiM (Public, 2:49)
- **Project Defence Video (#6):** https://youtu.be/aXUb62UNdn0 (Public, 8:41)

## Reflection
- **What I learned:** Designing a capstone from a client brief means picking only the core + extras that solve real operational pain (here: Durable Object PO drafts, Skills + fallback, and role-gated PO approvals) while leaving out unnecessary complexity.
- **What was hard and how I got past it:** Keeping the codebase clean and domain-pure when migrating from the sales server; solved by scaffolding a fresh `inv_*` 3NF schema with Forced RLS and 4 dedicated inventory widgets.
- **What I will learn next on my own:** Preparing for the CCDV-F 1.1 certification exam in Steps 22–24 by reviewing weak domains and timed practice scenarios.
