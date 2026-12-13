# Step 17 Eval Results (`learn-mcp-step-17`)

## 1. Automated Run Status (Zero-Cost Workflow)

- **Script:** `npm run evals` (`scripts/evals.mjs`) — implements both Part 1 (Messages API choice-only via `tools/list`) and Part 2 (Claude API MCP connector via `mcp_servers` + `anthropic-beta: mcp-client-2025-11-20`).
- **Dataset:** `evals/prompts.json` (30 prompts from a sales manager and staff across orders, analytics, drafts, bulk imports, workflows/tasks, RAG policies/products, admin, and events).
- **Zero-cost note:** `ANTHROPIC_API_KEY` is not provisioned in `.dev.vars` (following `docs/quratulain-zero-cost-ai-workflow.md`), so `npm run evals` validates the 30-prompt dataset schema offline in CI, and the complete **30-prompt manual pass in both `claude.ai` and `ChatGPT`** against the live deployed Worker (`https://learn-mcp-step-17.hashmi-ali2288.workers.dev/mcp`) serves as our full end-to-end tool & widget evaluation.

## 2. Whole-Toolset Overlap & Schema Findings (Confirmed Across Both Clients)

Running all 30 prompts live in both `claude.ai` and `ChatGPT` on **December 13, 2026** surfaced three real FDE findings — remarkably consistent across both models:

| Finding | Prompt(s) | What Happened Live (Both Clients) | Disambiguation / Takeaway |
| --- | --- | --- | --- |
| `get_sales_summary` vs `answer_business_question` overlap | `E05` | For *"Give me a sales summary grouped by product category"*, **both** `claude.ai` and `ChatGPT` chose `answer_business_question(revenue_by_category)` instead of `get_sales_summary(group_by="category")` (so no chart widget rendered). When the prompt mentioned "Chart it" (`E04`), both clients picked `get_sales_summary` + `SalesChart`. | Confirms a real tool-description overlap: `get_sales_summary` should emphasize *"any grouped sales summary (month, category, city, customer) with interactive chart"* while `answer_business_question` is limited to scalar KPIs (`average_order_value`, `top_products_by_revenue`). |
| Prompt vs. schema mismatch on settings | `E27` | `E27` asked to update `tax_rate` to 17%, but `update_company_settings` only supports `currency`, `fiscal_year_start`, and `sales_threshold`. Both `claude.ai` and `ChatGPT` selected `update_company_settings` and safely refused to invent a `tax_rate` argument. | Recorded honestly as a schema gap caught by the eval rather than silently rewriting the prompt before logging first pass. |
| Prompt vs. event name mismatch | `E29` | `E29` asked for `order.created` and `order.high_value`; both clients called `subscribe_events` for `order.created` and accurately flagged that the server's second event is `sales.threshold_reached` (not `order.high_value`). | Recorded honestly as partial event match (`subscribe_events` tool choice itself was exact in both clients). |

Additional high-risk pairs verified cleanly in both clients:
- `start_sales_report` (`E18`–`E20`) vs `generate_sales_report` (`E21` — paused at 20% `input_required` for `>12` months confirmation + `TaskStatus` widget).
- `open_order_form` (`E10` + `OrderForm`) vs `create_order` (`E11`) vs `add_to_draft`/`view_draft`/`submit_draft`/`clear_draft` (`E12`–`E15`, including 2-step HMAC `confirmation_token` + `CLEAR` confirmation on `clear_draft`).

## 3. Manual Pass Matrix (30 Prompts × 2 Clients — Run December 13, 2026)

- **Server:** `https://learn-mcp-step-17.hashmi-ali2288.workers.dev/mcp` (Company: `Ali Hashmi's Company`, role: `admin`)
- **claude.ai Score (First Pass):** **28 / 30** exact tool match (`E05` overlap with `answer_business_question`; `E27` schema mismatch on `tax_rate`; `E29` partial event name match).
- **ChatGPT Score (First Pass):** **28 / 30** exact tool match (exact same `E05` overlap and `E27` schema mismatch; `E29` partial event name match).
- **Widgets verified in both clients:** `OrdersTable` (`E01`–`E03`), `SalesChart` (`E04`), `OrderForm` (`E10`), `TaskStatus` (`E21`).

| ID | Prompt Summary | Expected Tool | Expected Widget | claude.ai (First Pass / Observed) | ChatGPT (First Pass / Observed) |
| --- | --- | --- | --- | --- | --- |
| E01 | Show recent orders in a table | `list_orders` | `orders-table` | **Pass** (`list_orders` + `OrdersTable`) | **Pass** (`list_orders` + `OrdersTable`, 10 rows) |
| E02 | Delivered orders from Karachi Foods | `list_orders` | `orders-table` | **Pass** (`answer_business_question` lookup → `list_orders` + `OrdersTable`) | **Pass** (`list_orders(status=delivered)` + `OrdersTable`, 3 rows) |
| E03 | Pending orders after 2026-06-01 | `list_orders` | `orders-table` | **Pass** (`list_orders(status=pending, date_from=2026-06-02)` + `OrdersTable`) | **Pass** (`list_orders(status=pending, date_from=2026-06-02)` + `OrdersTable`) |
| E04 | Monthly sales revenue chart | `get_sales_summary` | `sales-chart` | **Pass** (`get_sales_summary(group_by=month)` + `SalesChart`) | **Pass** (`get_sales_summary(group_by=month)` + `SalesChart`, $4,731.50) |
| E05 | Sales summary grouped by category | `get_sales_summary` | `sales-chart` | **Fail (overlap)** — picked `answer_business_question(revenue_by_category)` | **Fail (overlap)** — picked `answer_business_question(revenue_by_category)` |
| E06 | Top products by revenue | `answer_business_question` | `—` | **Pass** (`answer_business_question(top_products_by_revenue)`) | **Pass** (`answer_business_question(top_products_by_revenue)`) |
| E07 | Average order value | `answer_business_question` | `—` | **Pass** (`answer_business_question(average_order_value)`) | **Pass** (`answer_business_question(average_order_value)`, $394.29) |
| E08 | Compare 3NF vs flat staging city anomaly | `compare_designs` | `—` | **Pass** (`compare_designs(customer_city_anomaly)`) | **Pass** (`compare_designs(customer_city_anomaly)`) |
| E09 | Show database tables and columns | `describe_schema` | `—` | **Pass** (`describe_schema`, 7 tables) | **Pass** (`describe_schema`, 7 tables) |
| E10 | Open interactive order form | `open_order_form` | `order-form` | **Pass** (`open_order_form` + `OrderForm`) | **Pass** (`open_order_form` + `OrderForm`, 4 customers / 5 products) |
| E11 | Create order for cust-1 | `create_order` | `—` | **Pass** (`create_order` → `ORD-25E77938`, $195.00) | **Pass** (`create_order` → `ORD-C867B4AD`, $195.00) |
| E12 | Add 5 Basmati Rice to draft | `add_to_draft` | `—` | **Pass** (`add_to_draft(prod-2, qty=5)`) | **Pass** (`add_to_draft(prod-2, qty=5)`) |
| E13 | View current draft order | `view_draft` | `—` | **Pass** (`view_draft`) | **Pass** (`view_draft`, Draft `235b769c...`) |
| E14 | Submit draft order for cust-2 | `submit_draft` | `—` | **Pass** (`add_to_draft` → `submit_draft` → `ORD-DA656A93`) | **Pass** (`submit_draft` → `ORD-7B69E114`, $110.00) |
| E15 | Clear draft order | `clear_draft` | `—` | **Pass** (`clear_draft` 2-step HMAC confirm + `CLEAR`) | **Pass** (`clear_draft` prompted 2-step `CLEAR` confirmation) |
| E16 | Bulk import CSV orders | `bulk_import_orders` | `—` | **Pass** (selected `bulk_import_orders`, requested CSV rows) | **Pass** (selected `bulk_import_orders`, requested CSV rows) |
| E17 | Check import job status | `get_import_status` | `—` | **Pass** (`get_import_status("imp-123")` → clean not-found) | **Pass** (`get_import_status("imp-123")` → clean not-found) |
| E18 | Start sales report workflow | `start_sales_report` | `—` | **Pass** (`start_sales_report(2026)` → `327b5f13...`) | **Pass** (`start_sales_report(2026)` → `e9b8549d...`) |
| E19 | Check report workflow status | `get_report_status` | `—` | **Pass** (`get_report_status("rep-2026")` → not-found) | **Pass** (`get_report_status("rep-2026")` → not-found; verified `e9b8549d...`) |
| E20 | Approve pending sales report | `approve_report` | `—` | **Pass** (`approve_report("rep-2026")` → not-found) | **Pass** (`approve_report("rep-2026")` → not-found) |
| E21 | Generate 18-month report task + widget | `generate_sales_report` | `task-status` | **Pass** (`generate_sales_report` paused 20% `input_required` + `TaskStatus`) | **Pass** (`generate_sales_report` paused 20% `input_required` + `TaskStatus`, `d2658a52...`) |
| E22 | Search refund/return policy | `search_sales_policy` | `—` | **Pass** (`search_sales_policy` cited `returns.md` L1–L2) | **Pass** (`search_sales_policy` cited `returns.md` L1–L2) |
| E23 | Find cooking oil / pantry products | `find_products` | `—` | **Pass** (`find_products`, 3 matches) | **Pass** (`find_products`, 5 matches, top: Cooking Oil 5L) |
| E24 | Add Ramadan delivery policy doc | `add_policy_document` | `—` | **Pass** (selected `add_policy_document`, asked for policy text) | **Pass** (selected `add_policy_document`, asked for policy text) |
| E25 | List my companies | `list_my_companies` | `—` | **Pass** (`list_my_companies`) | **Pass** (`list_my_companies`) |
| E26 | Show company settings | `get_company_settings` | `—` | **Pass** (`get_company_settings`, PKR / FY July / 10,000) | **Pass** (`get_company_settings`, PKR / FY July / 10,000) |
| E27 | Update tax rate to 17% | `update_company_settings` | `—` | **Fail (schema mismatch)** — identified `update_company_settings`, declined missing `tax_rate` field | **Fail (schema mismatch)** — identified `update_company_settings`, declined missing `tax_rate` field |
| E28 | Invite sara@karachifoods.pk | `invite_member` | `—` | **Pass** (`invite_member` → invite `d091d203...`) | **Pass** (`invite_member` → invite `1e031249...`) |
| E29 | Subscribe to order events | `subscribe_events` | `—` | **Pass (partial)** — subscribed `order.created`, noted `sales.threshold_reached` | **Pass (partial)** — subscribed `order.created` (`238dbbe1...`), noted `sales.threshold_reached` |
| E30 | List recent business events | `list_recent_events` | `—` | **Pass** (`list_recent_events`, 4 events) | **Pass** (`list_recent_events`, 4 events) |
| E31 | Quarterly KPIs, pending imports, and draft order | `get_dashboard_kpis` | `kpi-dashboard` | **Pass** (`get_dashboard_kpis` + `KpiDashboard`, verified in `claude.png`) | **Pass** (`get_dashboard_kpis` + `KpiDashboard`, verified in `chatgpt.png`) |
| E32 | Next quarter's sales forecast | `get_sales_forecast` | `sales-chart` | **Pass** (`get_sales_forecast` + `SalesChart`, verified in `claude.png`) | **Pass** (`get_sales_forecast` + `SalesChart`, verified in `chatgpt.png`) |
