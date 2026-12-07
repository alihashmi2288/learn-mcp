https://learn-mcp-step-19.hashmi-ali2288.workers.dev/mcp

# Step 19: Generative UI: An Intent-Driven Sales Dashboard

## Composable Widget Library & Intent-to-UI Mapping

- **Shared Primitives (`widgets/shared/components.tsx`, `widgets/shared/theme.css`):** `WidgetShell`, `KpiGrid`, `KpiCard`, `StatusBadge`, `ProgressBar`, `ErrorBanner`, `EmptyState`, and `parseToolPayload`. All untrusted text is rendered strictly as React text nodes (no `dangerouslySetInnerHTML`).
- **5 Composable MCP App Widgets:**
  1. `ui://stockroom/kpi-dashboard.html` (`get_dashboard_kpis`): Combines Neon revenue/orders/AOV/target attainment, queue `imports` status, the signed-in user's Durable Object `UserState` draft order, and latest Workflow report run.
  2. `ui://stockroom/sales-chart.html` (`get_sales_summary`, `get_sales_forecast`): Interactive bar chart supporting historical breakdowns (`month`, `product`, `customer`) and projected forecast bars (`is_forecast: true`).
  3. `ui://stockroom/orders-table.html` (`list_orders`): Keyset-paginated orders table with row-click inspection.
  4. `ui://stockroom/order-form.html` (`open_order_form`): Interactive order entry form backed by `create_order`.
  5. `ui://stockroom/task-status.html` (`generate_sales_report`): Workflow-backed task progress and summary view.
- **Intent Playbook:** Updated `skills/monthly-sales-review/SKILL.md` and `src/skills-shared.ts`, plus [DASHBOARD_DESIGN.md](DASHBOARD_DESIGN.md) mapping 10 example intents to tools, skills, and widgets.

## Automated Verification

- `scripts/check-architecture.sh`: PASSED (`RULE-DB-01`, `RULE-TENANT-02`, `RULE-SCHEMA-03`, `RULE-WIDGET-04`)
- `npm run typecheck`: PASSED (`wrangler types && tsc`)
- `npm run evals`: PASSED (32 eval prompts across 28 distinct tools)
- `npm test`: PASSED (12/12 test files, 47/47 tests)

## Retrospective: Where Generative UI Helps vs. Where Fixed UI Is Better

- **Where Generative UI Helps:** Plain-language ad-hoc questions (*"how did we do last quarter?"*, *"show me pending imports and my draft order"*, *"project next quarter's sales"*) where the model picks the right widget and pre-fills parameters without forcing the user through nested menus.
- **Where Fixed UI Is Better:** High-frequency, repetitive operational tasks (multi-line order entry, bulk CSV import status polling, or strict admin role management) where predictable layouts, keyboard shortcuts, and deterministic validation matter more than conversational flexibility.

## Reflection

- **What I learned:** Composing a small library of approved, well-described React widgets (`KpiDashboard`, `SalesChart`, `OrdersTable`, `OrderForm`, `TaskStatus`) lets the model route user intent to live Neon, Durable Object, Queue, and Workflow state without open-ended HTML generation.
- **What was hard and how I got past it:** Keeping widget bundles lightweight and XSS-safe while sharing a consistent design system; solved by extracting shared React primitives into `widgets/shared/components.tsx`, rendering all tenant strings as React text nodes, and keeping `get_dashboard_kpis` aggregated server-side.
- **What I will learn next on my own:** How to monetize and distribute the MCP server with OAuth billing plans and marketplace listings in Step 20.
