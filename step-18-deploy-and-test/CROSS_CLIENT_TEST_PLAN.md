# Cross-Client Manual Test Plan (`learn-mcp-step-18`)

Verify the live MCP server (`/mcp`) across **claude.ai**, **Claude Desktop**, and **ChatGPT** after every staging/production release.

> **Endpoint:** `https://learn-mcp-step-18.hashmi-ali2288.workers.dev/mcp`

## 1. Auth & Connection Checklist

| Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| OAuth / CIMD discovery (`/.well-known/oauth-protected-resource`) succeeds | [ ] | [ ] | [ ] |
| Sign in as User A (`Company Alpha`) completes & redirects | [ ] | [ ] | [ ] |
| `list_my_companies` returns only User A's active organization | [ ] | [ ] | [ ] |
| Sign in as User B (`Company Beta`) sees zero data from `Company Alpha` | [ ] | [ ] | [ ] |

## 2. Core Tools & Widgets Matrix

| Tool / Widget | Test Prompt | Expected Result | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| `list_orders` + `OrdersTable` | *"Show me our recent orders in a table."* | Renders `ui://stockroom/orders-table.html` with org orders | [ ] | [ ] | [ ] |
| `get_sales_summary` + `SalesChart` | *"How did our monthly sales revenue look this year? Chart it."* | Renders `ui://stockroom/sales-chart.html` bar/line chart | [ ] | [ ] | [ ] |
| `open_order_form` + `OrderForm` | *"Open the interactive form so I can create a new order."* | Renders `ui://stockroom/order-form.html` with org customers/products | [ ] | [ ] | [ ] |
| `create_order` | *"Create an order for cust-1 with 5 units of prod-1."* | Inserts order in Neon, emits `order.created` event | [ ] | [ ] | [ ] |
| `add_to_draft` / `view_draft` / `submit_draft` | *"Add 3 units of prod-2 to my draft, view it, then submit for cust-1."* | Persists draft in `UserState` DO across turns, submits cleanly | [ ] | [ ] | [ ] |
| `clear_draft` (2-step HMAC confirm) | *"Clear my draft order."* | Returns `confirmation_token` first, clears only after confirmation | [ ] | [ ] | [ ] |
| `bulk_import_orders` + `get_import_status` | *"Bulk import these 3 CSV order rows and check status."* | Queues to `ORDER_IMPORTS_QUEUE`, processes idempotently | [ ] | [ ] | [ ] |
| `start_sales_report` + `approve_report` | *"Start the 2026 sales report workflow, then approve it."* | Runs `GenerateSalesReportWorkflow` and completes after approval | [ ] | [ ] | [ ] |
| `generate_sales_report` + `TaskStatus` | *"Generate an 18-month sales report task."* | Enters `input_required`, resumes on `tasks/update`, renders `task-status` | [ ] | [ ] | [ ] |
| `search_sales_policy` / `find_products` | *"What is our refund policy for bulk orders?"* | Semantic pgvector search returns framed policy excerpts | [ ] | [ ] | [ ] |
| `subscribe_events` / `list_recent_events` | *"Subscribe to order.created and list recent events."* | Stores subscription in DO and lists recent outbox events | [ ] | [ ] | [ ] |
| `remove_member` (admin + HMAC confirm) | *"Remove member test@example.com."* | Requires admin role + 2-step `confirmation_token` | [ ] | [ ] | [ ] |

## 3. Client-Specific Notes

- **claude.ai / Claude Desktop:** Supports MCP Apps (`ui://` widgets), `tools/call`, and `tasks/*` natively.
- **ChatGPT (Custom MCP Server):** Verify widget fallback text (`content[0].text`) is clear and complete even if a host surface renders text-only or limited iframe height.
