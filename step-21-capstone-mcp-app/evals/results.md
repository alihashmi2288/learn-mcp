# Step 21 Capstone Eval Results (`learn-mcp-step-21`)

## 1. Automated Live Eval Run (Honest Gemini API Substitute)

> **Honest Disclosure:** We used the **Gemini API (`gemini-3.5-flash-lite`)** instead of the paid Claude API MCP connector (`ANTHROPIC_API_KEY`) because a paid Anthropic API key was not available. We did **not** rename or misrepresent this as a Claude API run. Every tool schema (`tools/list`) and every Part 2 tool execution (`tools/call`) ran **live against the deployed Worker** (`https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp`) authenticated via a real OAuth 2.1 PKCE token. The Claude API MCP connector code remains intact in `scripts/evals.mjs` if an `ANTHROPIC_API_KEY` is provided later.

- **Script:** `npm run evals` (`scripts/evals.mjs`) — supports both `ANTHROPIC_API_KEY` (Claude Messages API + `mcp_servers` connector) and `GEMINI_API_KEY` (honest substitute via Gemini `generateContent` function calling + live `tools/call`).
- **Saved Machine Output:** [evals/results.json](results.json) (run December 19, 2026)
- **Model:** `gemini-3.5-flash-lite` (Note: Google no longer exposes `gemini-1.5-flash` or `gemini-2.5-flash` to new keys.)
- **Dataset:** `evals/prompts.json` (30 realistic stockroom staff & manager prompts across 14 inventory, supplier, purchase-order, draft, KPI, and playbook tools).
- **Part 1 Score (Choice-Only vs Live `tools/list`):** **29 / 30** exact tool & arg-key match (**30 / 30** tool selection; `I22` selected `list_inventory` with `argsOk=false`).
- **Part 2 Score (Live Read-Only `tools/call` Execution):** **5 / 5** (`I01`–`I05` executed live against `learn-mcp-step-21` with zero errors).

## 2. Whole-Toolset & Behaviour Findings (Verified Live in Both Clients)

- **30 / 30 Exact Tool & Widget Match in `claude.ai` and `ChatGPT`:** Every single prompt (`I01`–`I30`) selected the exact expected tool and opened the right intent-driven widget (`InventoryKpi`, `StockTable`, `ReorderForm`, `PoCard`) across both clients.
- **State Machine Idempotency & Governance Verified Live:**
  - In `claude.ai`, `I13` (`approve_purchase_order`) approved `PO-2001` and `I14` (`receive_purchase_order`) incremented stock once. When `ChatGPT` ran `I13` and `I14` afterward on the same `PO-2001`, the server cleanly refused duplicate approval and duplicate receipt because `PO-2001` was already `received`.
  - `I15` (`cancel_purchase_order`) triggered the 2-step HMAC confirmation guard in both clients (requiring explicit `CANCEL` + 5-minute `confirmation_token`).
  - `I16`–`I19` (`add_to_po_draft`, `view_po_draft`, `clear_po_draft`) persisted multi-turn draft state in `UserState` Durable Object across consecutive messages in both clients (`PO-DRAFT-9dd03af2` in Claude, `PO-DRAFT-cd6c516e` in ChatGPT) and discarded cleanly.
  - **Real FDE observation (`I26`):** ChatGPT passed `category: "Beverage"` (singular) vs seeded `"Beverages"` (plural) and got 0 rows, whereas Claude passed `"Beverages"` and matched `Green Tea 500g`. Making `category` matching case-insensitive/singular-tolerant or enumerating categories in `list_inventory`'s schema is a clean v1.1 improvement.

## 3. Manual Pass Matrix (30 Prompts × 2 Clients — Run Dec 13–14, 2026)

- **Server:** `https://learn-mcp-step-21.hashmi-ali2288.workers.dev/mcp`
- **claude.ai Score (First Pass):** **30 / 30** exact tool & widget match.
- **ChatGPT Score (First Pass):** **30 / 30** exact tool & widget match.

| ID | Prompt Summary | Expected Tool | Expected Widget | claude.ai (First Pass / Observed) | ChatGPT (First Pass / Observed) |
| --- | --- | --- | --- | --- | --- |
| I01 | How is our stockroom looking today? | `get_inventory_kpis` | `inventory-kpi` | **Pass** (`get_inventory_kpis` + `InventoryKpi`) | **Pass** (`get_inventory_kpis` + `InventoryKpi`, \$2,014.75) |
| I02 | Total stock value and low-stock alerts | `get_inventory_kpis` | `inventory-kpi` | **Pass** (`get_inventory_kpis` + `InventoryKpi`) | **Pass** (`get_inventory_kpis` + `InventoryKpi`, 2 low-stock) |
| I03 | Show all items in inventory table | `list_inventory` | `stock-table` | **Pass** (`list_inventory` + `StockTable`) | **Pass** (`list_inventory` + `StockTable`, 5 SKUs) |
| I04 | Which SKUs are running low? | `list_inventory` | `stock-table` | **Pass** (`list_inventory(low_stock_only: true)` + `StockTable`) | **Pass** (`list_inventory` + `StockTable`, 2 low-stock) |
| I05 | Check our Grains inventory | `list_inventory` | `stock-table` | **Pass** (`list_inventory(category: "Grains")` + `StockTable`) | **Pass** (`list_inventory(category: "Grains")` + `StockTable`) |
| I06 | Deduct 5 units of inv-1 (damaged) | `record_stock_movement` | `—` | **Pass** (selected `record_stock_movement(inv-1, -5)`) | **Pass** (`record_stock_movement` → `MOV-ab4d5b9e`, 48→43) |
| I07 | Add 15 units of inv-2 (stock count) | `record_stock_movement` | `—` | **Pass** (selected `record_stock_movement(inv-2, +15)`) | **Pass** (`record_stock_movement` → `MOV-5dbca1ac`, 42→57) |
| I08 | Approved suppliers & lead times | `list_suppliers` | `—` | **Pass** (`list_suppliers`, 3 suppliers) | **Pass** (`list_suppliers`, 3 suppliers) |
| I09 | Open interactive reorder form | `open_reorder_form` | `reorder-form` | **Pass** (`open_reorder_form` + `ReorderForm`) | **Pass** (`open_reorder_form` + `ReorderForm`) |
| I10 | Create PO with sup-1 for 20 inv-1 | `create_purchase_order` | `po-card` | **Pass** (selected `create_purchase_order` + `PoCard`) | **Pass** (`create_purchase_order` → `PO-BCAB5389` + `PoCard`) |
| I11 | Show all purchase orders | `list_purchase_orders` | `po-card` | **Pass** (`list_purchase_orders` + `PoCard`) | **Pass** (`list_purchase_orders` + `PoCard`, 5 POs) |
| I12 | POs waiting for manager approval | `list_purchase_orders` | `po-card` | **Pass** (`list_purchase_orders(pending_approval)` + `PoCard`) | **Pass** (`list_purchase_orders(pending_approval)` + `PoCard`, 3 POs) |
| I13 | Approve purchase order PO-2001 | `approve_purchase_order` | `—` | **Pass** (`approve_purchase_order(PO-2001)` approved) | **Pass** (`approve_purchase_order(PO-2001)` rejected: already `received`) |
| I14 | Mark PO-2001 as received into stock | `receive_purchase_order` | `—` | **Pass** (`receive_purchase_order(PO-2001)` received) | **Pass** (`receive_purchase_order(PO-2001)` rejected: already `received`) |
| I15 | Cancel purchase order PO-2001 | `cancel_purchase_order` | `—` | **Pass** (`cancel_purchase_order` 1st step awaited HMAC confirm) | **Pass** (`cancel_purchase_order` awaited `CANCEL` + token) |
| I16 | Start PO draft for sup-1 (10 inv-3) | `add_to_po_draft` | `—` | **Pass** (`add_to_po_draft` → `PO-DRAFT-9dd03af2`) | **Pass** (`add_to_po_draft` → `PO-DRAFT-cd6c516e`) |
| I17 | Add 5 units of inv-1 to PO draft | `add_to_po_draft` | `—` | **Pass** (`add_to_po_draft` added 5 × inv-1) | **Pass** (`add_to_po_draft` added 5 × inv-1) |
| I18 | Show current PO draft | `view_po_draft` | `—` | **Pass** (`view_po_draft` showed both lines) | **Pass** (`view_po_draft` showed 15 units / 2 SKUs) |
| I19 | Discard current PO draft | `clear_po_draft` | `—` | **Pass** (`clear_po_draft` discarded) | **Pass** (`clear_po_draft` → `{"cleared":true}`) |
| I20 | Reorder and approval rules | `get_reorder_playbook` | `—` | **Pass** (`get_reorder_playbook`) | **Pass** (`get_reorder_playbook`) |
| I21 | Monthly purchasing budget utilization | `get_inventory_kpis` | `inventory-kpi` | **Pass** (`get_inventory_kpis` + `InventoryKpi`) | **Pass** (`get_inventory_kpis` + `InventoryKpi`, 5% utilized) |
| I22 | Low on Packaging supplies? | `list_inventory` | `stock-table` | **Pass** (`list_inventory(Packaging)` + `StockTable`) | **Pass** (`list_inventory(Packaging)` + `StockTable`, 65/100) |
| I23 | Order 50 boxes of inv-5 from sup-2 | `create_purchase_order` | `po-card` | **Pass** (`create_purchase_order` → `PO-DE9A68EB` + `PoCard`) | **Pass** (`create_purchase_order` → `PO-69D189A6` + `PoCard`) |
| I24 | Show received purchase orders | `list_purchase_orders` | `po-card` | **Pass** (`list_purchase_orders(received)` + `PoCard`) | **Pass** (`list_purchase_orders(received)` + `PoCard`, 2 POs) |
| I25 | Visually place reorder for Cooking Oil | `open_reorder_form` | `reorder-form` | **Pass** (`open_reorder_form` + `ReorderForm`) | **Pass** (`open_reorder_form` + `ReorderForm`, pre-filled) |
| I26 | Show Beverage stock levels | `list_inventory` | `stock-table` | **Pass** (`list_inventory(Beverages)` + `StockTable`) | **Pass** (`list_inventory(Beverage)` + `StockTable` — singular filter noted) |
| I27 | Indus Agro Mills payment terms | `list_suppliers` | `—` | **Pass** (`list_suppliers`, Net 30 / min 10) | **Pass** (`list_suppliers`, Net 30 / min 10 / 3d lead) |
| I28 | Record +25 units of inv-5 | `record_stock_movement` | `—` | **Pass** (`record_stock_movement` → `MOV-9c75864e`) | **Pass** (`record_stock_movement` → `MOV-18c289bc`, 65→90) |
| I29 | Show cancelled purchase orders | `list_purchase_orders` | `po-card` | **Pass** (`list_purchase_orders(cancelled)` + `PoCard`) | **Pass** (`list_purchase_orders(cancelled)` + `PoCard`) |
| I30 | Executive summary of inventory health | `get_inventory_kpis` | `inventory-kpi` | **Pass** (`get_inventory_kpis` + `InventoryKpi`) | **Pass** (`get_inventory_kpis` + `InventoryKpi`, \$2,242.25) |
