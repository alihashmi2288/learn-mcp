# Step 17 Eval Results (`learn-mcp-step-17`)

## 1. Automated Run Status

- **Script:** `npm run evals` (`scripts/evals.mjs`)
- **Dataset:** `evals/prompts.json` (30 prompts from a sales manager and staff across orders, analytics, drafts, bulk imports, workflows/tasks, RAG policies/products, admin, and events).
- **Zero-cost note:** `ANTHROPIC_API_KEY` is not provisioned in `.dev.vars` (following `docs/quratulain-zero-cost-ai-workflow.md`), so `npm run evals` validates the 30-prompt dataset schema offline, and the full 30-prompt manual pass in **claude.ai / Claude Desktop** and **ChatGPT** verifies live tool & widget selection.

## 2. Whole-Toolset Overlap Review

Reviewing all 28 registered tools together highlights three potential overlap pairs that we disambiguated via tool descriptions:

| Pair | Potential Confusion | Disambiguation Applied |
| --- | --- | --- |
| `get_sales_summary` vs `answer_business_question` | Both answer revenue questions ("how did sales look?"). | `get_sales_summary` explicitly states it renders the interactive `SalesChart` widget grouped by month/category/city/customer; `answer_business_question` targets the 10 curated SQL metrics without a chart widget. |
| `start_sales_report` vs `generate_sales_report` | Both generate a multi-step sales report. | `start_sales_report` is the human-approval Cloudflare Workflow (`approve_report`), while `generate_sales_report` is the MCP Tasks (`io.modelcontextprotocol/tasks`) tool that opens the `TaskStatus` widget and handles `>12` month `input_required` confirmations. |
| `create_order` vs `add_to_draft` + `submit_draft` vs `open_order_form` | Three ways to create an order. | `open_order_form` is read-only UI launch; `create_order` is immediate single-call creation; `add_to_draft`/`submit_draft` explicitly state multi-turn Durable Object staging. |

## 3. Manual Pass Matrix (30 Prompts × 2 Clients)

> Status: Pending live manual pass in Step 18 / screenshot pass (tracked in `remaining_screenshots.md`).

| ID | Prompt Summary | Expected Tool | Expected Widget | Claude (First Pass / Final) | ChatGPT (First Pass / Final) |
| --- | --- | --- | --- | --- | --- |
| E01 | Show recent orders in a table | `list_orders` | `orders-table` | Pending | Pending |
| E02 | Delivered orders from Karachi Foods | `list_orders` | `orders-table` | Pending | Pending |
| E03 | Pending orders after 2026-06-01 | `list_orders` | `orders-table` | Pending | Pending |
| E04 | Monthly sales revenue chart | `get_sales_summary` | `sales-chart` | Pending | Pending |
| E05 | Sales summary grouped by category | `get_sales_summary` | `sales-chart` | Pending | Pending |
| E06 | Top products by revenue | `answer_business_question` | `—` | Pending | Pending |
| E07 | Average order value | `answer_business_question` | `—` | Pending | Pending |
| E08 | Compare 3NF vs flat staging city anomaly | `compare_designs` | `—` | Pending | Pending |
| E09 | Show database tables and columns | `describe_schema` | `—` | Pending | Pending |
| E10 | Open interactive order form | `open_order_form` | `order-form` | Pending | Pending |
| E11 | Create order for cust-1 | `create_order` | `—` | Pending | Pending |
| E12 | Add 5 Basmati Rice to draft | `add_to_draft` | `—` | Pending | Pending |
| E13 | View current draft order | `view_draft` | `—` | Pending | Pending |
| E14 | Submit draft order for cust-2 | `submit_draft` | `—` | Pending | Pending |
| E15 | Clear draft order | `clear_draft` | `—` | Pending | Pending |
| E16 | Bulk import CSV orders | `bulk_import_orders` | `—` | Pending | Pending |
| E17 | Check import job status | `get_import_status` | `—` | Pending | Pending |
| E18 | Start sales report workflow | `start_sales_report` | `—` | Pending | Pending |
| E19 | Check report workflow status | `get_report_status` | `—` | Pending | Pending |
| E20 | Approve pending sales report | `approve_report` | `—` | Pending | Pending |
| E21 | Generate 18-month report task + widget | `generate_sales_report` | `task-status` | Pending | Pending |
| E22 | Search refund/return policy | `search_sales_policy` | `—` | Pending | Pending |
| E23 | Find cooking oil / pantry products | `find_products` | `—` | Pending | Pending |
| E24 | Add Ramadan delivery policy doc | `add_policy_document` | `—` | Pending | Pending |
| E25 | List my companies | `list_my_companies` | `—` | Pending | Pending |
| E26 | Show company settings | `get_company_settings` | `—` | Pending | Pending |
| E27 | Update tax rate to 17% | `update_company_settings` | `—` | Pending | Pending |
| E28 | Invite sara@karachifoods.pk | `invite_member` | `—` | Pending | Pending |
| E29 | Subscribe to order events | `subscribe_events` | `—` | Pending | Pending |
| E30 | List recent business events | `list_recent_events` | `—` | Pending | Pending |
