# Client Handover: Karachi Distributors (Stockroom Inventory)

## 1. Discovery Notes (30-Minute Interview)

- **Client:** Karachi Distributors (FMCG & grocery wholesaler, 18 staff, 2 warehouse managers, ~150 active SKUs).
- **Current Workflow:** Staff track stock levels in a shared spreadsheet and message managers on WhatsApp when oil, rice, or packaging boxes run low. Managers manually email suppliers and lose track of which purchase orders were approved or received.
- **Pain Points:**
  1. Late reorders causing stockouts on fast-moving SKUs (`SKU-OIL-5L`, `SKU-CARTON-M`).
  2. No approval trail before purchase orders go out.
  3. Staff don't want another dashboard login—they already use Claude and ChatGPT daily.

## 2. One-Page Proposal

- **In Scope:**
  - Multi-tenant Stockroom Inventory MCP server (`https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp`) with OAuth 2.1 company sign-in and Forced RLS in Neon Postgres.
  - 4 intent-driven MCP App screens: `StockTable`, `ReorderForm`, `PurchaseOrderCard`, and `InventoryKpiDashboard`.
  - Multi-turn PO drafting in Durable Objects (`UserState`), `weekly-reorder-review` skill + `get_reorder_playbook` fallback, and reference `inventory://` resources.
  - Manager-only PO approval (`approve_purchase_order`) and two-step HMAC-confirmed PO cancellation (`cancel_purchase_order`).
- **Out of Scope (v1):**
  - Barcode scanner hardware integration, multi-warehouse transfers, and automated EDI supplier transmission (can be added in Phase 2).

## 3. Pricing & Cost Breakdown

- **Recommended Price:** **\$49/month** per company (Pro) or **\$149/month** (Team).
- **Estimated Monthly Running Cost per 10 Companies:**
  - Cloudflare Workers Paid: \$5/month base (covers 10M requests + Durable Objects).
  - Neon Postgres Launch: \$19/month (shared multi-tenant DB with Forced RLS).
  - Total infrastructure cost: ~\$24/month (~**\$2.40/company/month**), leaving >90% gross margin at \$49/month.

## 4. Live Demo Feedback & Acceptance Tests

| # | Acceptance Test (in Client's Words) | Result |
|---|---|---|
| 1 | *"When I ask what's running low, show me only the SKUs below reorder point in a table."* | **Passed** (`list_inventory` with `low_stock_only: true` → `StockTable`) |
| 2 | *"Let my warehouse staff build a reorder over a few messages without losing items."* | **Passed** (`add_to_po_draft` / `view_po_draft` backed by `UserState` DO) |
| 3 | *"Only a manager can approve a purchase order; regular staff must be blocked."* | **Passed** (`approve_purchase_order` enforces `assertAdmin(authCtx)`) |
| 4 | *"When a delivery arrives, receiving the PO should update our stock counts automatically."* | **Passed** (`receive_purchase_order` increments `stock_on_hand` + logs `inv_stock_movements`) |
| 5 | *"Another distributor using the same app can never see our suppliers or POs."* | **Passed** (Forced RLS + cross-tenant suite verified in `test/capstone.test.ts`) |
