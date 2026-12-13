# Cross-Client Manual Test Plan (`learn-mcp-step-18`)

Verify the live MCP server (`/mcp`) across **claude.ai**, **Claude Desktop**, and **ChatGPT** after every staging/production release.

> **Endpoint:** `https://learn-mcp-step-18.hashmi-ali2288.workers.dev/mcp`  
> **Staging Endpoint:** `https://learn-mcp-step-18-staging.hashmi-ali2288.workers.dev/mcp`  
> **Last Verified:** December 13, 2026 (`claude.ai` web and `ChatGPT` web tested live; Claude Desktop is marked `N/A — not installed on test machine; verified on claude.ai web`).

## 1. Auth & Connection Checklist

| Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| OAuth / CIMD discovery (`/.well-known/oauth-protected-resource`) succeeds | [x] | N/A (web tested) | [x] |
| Sign in as User A (`Ali Hashmi's Company`) completes & redirects in single step | [x] | N/A (web tested) | [x] |
| `list_my_companies` returns only User A's active organization | [x] | N/A (web tested) | [x] |
| Cross-tenant isolation (`org-shared` vs `org-enterprise` / Company B sees zero Company A data) | [x] (Vitest + live) | N/A (web tested) | [x] (Vitest + live) |

## 2. Core Tools & Widgets Matrix

| Tool / Widget | Test Prompt | Expected Result | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| `list_orders` + `OrdersTable` | *"Show me our recent orders in a table."* | Renders `ui://stockroom/orders-table.html` with org orders | [x] | N/A | [x] |
| `get_sales_summary` + `SalesChart` | *"How did our monthly sales revenue look this year? Chart it."* | Renders `ui://stockroom/sales-chart.html` bar/line chart | [x] | N/A | [x] |
| `open_order_form` + `OrderForm` | *"Open the interactive form so I can create a new order."* | Renders `ui://stockroom/order-form.html` with org customers/products | [x] | N/A | [x] |
| `create_order` | *"Create an order for cust-1 with 10 units of prod-1."* | Inserts order in Neon, emits `order.created` event | [x] | N/A | [x] |
| `add_to_draft` / `view_draft` / `submit_draft` | *"Add 5 units of prod-2 to my draft, view it, then submit for cust-2."* | Persists draft in `UserState` DO across turns, submits cleanly | [x] | N/A | [x] |
| `clear_draft` (2-step HMAC confirm) | *"Clear my draft order."* | Returns `confirmation_token` first, clears only after `CLEAR` confirmation | [x] | N/A | [x] |
| `bulk_import_orders` + `get_import_status` | *"Bulk import these CSV order rows and check status."* | Queues to `ORDER_IMPORTS_QUEUE`, checks status cleanly | [x] | N/A | [x] |
| `start_sales_report` + `approve_report` | *"Start the 2026 sales report workflow, then check/approve it."* | Runs `GenerateSalesReportWorkflow`, reaches `awaiting_approval` | [x] | N/A | [x] |
| `generate_sales_report` + `TaskStatus` | *"Generate an 18-month sales report task."* | Enters `input_required` at 20%, renders `task-status` | [x] | N/A | [x] |
| `search_sales_policy` / `find_products` | *"What is our refund policy for bulk orders?"* | Semantic pgvector search cites `returns.md` L1–L2 | [x] | N/A | [x] |
| `subscribe_events` / `list_recent_events` | *"Subscribe to order.created and list recent events."* | Stores subscription in DO and lists recent outbox events | [x] | N/A | [x] |
| `invite_member` / `remove_member` (admin + HMAC confirm) | *"Invite sara@karachifoods.pk as a member."* | Admin-gated invite/removal with sealed confirmation on destructive ops | [x] | N/A | [x] |

## 3. Client-Specific Notes

- **claude.ai (Web):** Tested live end-to-end; supports MCP Apps (`ui://` widgets), `tools/call`, OAuth 2.1 single-step sign-in, and `tasks/*`.
- **ChatGPT (Custom MCP Server):** Tested live end-to-end; renders `OrdersTable`, `SalesChart`, `OrderForm`, and `TaskStatus` widgets plus clear text fallbacks (`content[0].text`).
- **Claude Desktop:** Not installed on the Windows test machine; all primary Claude surface checks were verified live in `claude.ai` web (recorded honestly per bootcamp rules).
