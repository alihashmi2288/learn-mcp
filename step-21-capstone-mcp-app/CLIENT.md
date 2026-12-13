# Client Handover: Karachi Distributors (Stockroom Inventory)

## 1. Discovery Notes (30-Minute Interview)

- **Client Reviewer:** **Mirza Abdullah Baig** — 7th-semester Software Engineering student at UBIT (Umaer Basha Institute of Information Technology, University of Karachi) and classmate of Syed Ali Hashmi, role-playing as Operations Manager for **Karachi Distributors** (per the bootcamp rubric's classmate role-play option).
- **Review & Demo Date:** **December 13, 2026**
- **Simulated Business Profile:** Karachi Distributors (FMCG & grocery wholesaler, 18 staff, 2 warehouse managers, ~150 active SKUs).
- **Current Workflow:** Staff track stock levels in a shared spreadsheet and message managers on WhatsApp when oil, rice, or packaging boxes run low. Managers manually email suppliers and lose track of which purchase orders were approved or received.
- **Pain Points Identified During Discovery:**
  1. Late reorders causing stockouts on fast-moving SKUs (`SKU-OIL-5L`, `SKU-CARTON-M`).
  2. No approval trail before purchase orders go out.
  3. Staff don't want another dashboard login—they already use Claude and ChatGPT daily.

## 2. One-Page Proposal

- **In Scope (v1):**
  - Multi-tenant Stockroom Inventory MCP server (`https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp`) with OAuth 2.1 company sign-in and Forced RLS in Neon Postgres.
  - 4 intent-driven MCP App screens: `StockTable`, `ReorderForm`, `PurchaseOrderCard`, and `InventoryKpiDashboard`.
  - Multi-turn PO drafting in Durable Objects (`UserState`), `weekly-reorder-review` skill + `get_reorder_playbook` fallback, and reference `inventory://` resources.
  - Manager-only PO approval (`approve_purchase_order`) and two-step HMAC-confirmed PO cancellation (`cancel_purchase_order`).
- **Out of Scope (v1 / Phase 2 Backlog):**
  - Barcode scanner hardware integration, multi-warehouse transfers, automated EDI supplier transmission, outbound WhatsApp notifications on `Pending Approval`, and one-click Excel/CSV accountant exports (the latter two were flagged during the live demo as high-value Phase 2 additions).

## 3. Pricing, Cost Breakdown & Client Reaction

- **Recommended Price:** **\$49/month** per company (Pro) or **\$149/month** (Team), with a 14-day free trial option on the distributor's own SKU sheet.
- **Estimated Monthly Running Cost per 10 Companies:**
  - Cloudflare Workers Paid: \$5/month base (covers 10M requests + Durable Objects).
  - Neon Postgres Launch: \$19/month (shared multi-tenant DB with Forced RLS).
  - Total infrastructure cost: ~\$24/month (~**\$2.40/company/month**), leaving >90% gross margin at \$49/month.
- **Client Reaction to \$49/Month Pricing (Mirza Abdullah Baig, Dec 13, 2026):**
  > *"At \$49/month—roughly PKR 13,500–14,000—it makes sense for a running wholesale distributor because preventing just one stockout on a high-demand SKU or catching one duplicate supplier order easily covers that cost. For a smaller local distributor in Karachi, though, I'd definitely want a 14-day free trial on our real SKU sheet first before committing to a recurring USD subscription."*

## 4. Live Demo Feedback (December 13, 2026)

- **Reviewer:** Mirza Abdullah Baig (playing Operations Manager, Karachi Distributors)
- **Live Demo Feedback (in Reviewer's Own Words):**
  > *"Honestly, seeing the KPI dashboard, low-stock table, and purchase order workflow render right inside the chat without touching a spreadsheet is super clean—especially the fact that staff can draft a PO across multiple messages while only a manager can approve it, and receiving a delivery won't double-count stock if clicked twice. The one small thing I'd wish for as a Karachi distributor is an automatic WhatsApp notification to the manager whenever a PO hits 'Pending Approval' (or a one-click Excel/CSV export for our accountant), because most local managers live on WhatsApp all day."*

## 5. Acceptance Tests & Client Verdicts (December 13, 2026)

All five acceptance tests were verified with **Mirza Abdullah Baig** during the live walkthrough of `https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp`:

| # | Acceptance Test (in Client's Words) | Client Verdict | Evidence & Notes |
|---|---|---|---|
| 1 | *"When I ask what's running low, show me only the SKUs below reorder point in a table."* | **Passed** | Asking for stock status renders `InventoryKpi` and filters `list_inventory` (`low_stock_only: true` → `StockTable`) to show only SKUs below their reorder point. |
| 2 | *"Let my warehouse staff build a reorder over a few messages without losing items."* | **Passed** | Adding items across multiple follow-up messages preserves draft state in `UserState` Durable Object (`add_to_po_draft` / `view_po_draft`) without dropping earlier SKUs or quantities. |
| 3 | *"Only a manager can approve a purchase order; regular staff must be blocked."* | **Passed** | Staff can submit a PO into `pending_approval`, while any staff attempt to call `approve_purchase_order` is blocked (`403 Forbidden` via `assertAdmin(authCtx)`), restricting approval strictly to managers. |
| 4 | *"When a delivery arrives, receiving the PO should update our stock counts automatically."* | **Passed** | `receive_purchase_order` increments `stock_on_hand`, logs `inv_stock_movements`, and safely handles duplicate triggers without double-counting stock. |
| 5 | *"Another distributor using the same app can never see our suppliers or POs."* | **Passed** | Company-scoped OAuth authentication and Neon Forced RLS (`test/capstone.test.ts`) ensure separate distributors cannot access each other's suppliers, inventory, drafts, or POs. |
