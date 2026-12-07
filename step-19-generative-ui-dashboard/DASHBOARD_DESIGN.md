# Step 19: Intent-Driven Sales Dashboard Design

## Architecture Overview

Instead of a fixed navigation menu, Stockroom's sales server exposes a **composable library of 5 approved MCP App widgets** built from shared primitives (`WidgetShell`, `KpiGrid`, `KpiCard`, `StatusBadge`, `ProgressBar`, `ErrorBanner`, `EmptyState` in `widgets/shared/components.tsx`) and shared design tokens (`widgets/shared/theme.css`).

All widget payloads are **tenant-scoped on the server** from the verified OAuth session (`authCtx.orgId`, `authCtx.userId`), never from widget or tool parameters. Every untrusted string (customer names, product names, organization names) is rendered strictly as React text nodes (never `dangerouslySetInnerHTML`).

## 10 Example Intents → Tools, Skills & Widgets

| # | User Intent (Plain Language) | Skill / Playbook | MCP Tool | Widget (`ui://`) | Live Data Sources |
|---|---|---|---|---|---|
| 1 | *"How did we do last quarter?"* | `monthly-sales-review` | `get_dashboard_kpis` (`period: "quarter"`) | `ui://stockroom/kpi-dashboard.html` | Neon (`orders`, `company_settings`, `imports`, `reports`) + DO (`UserState` draft) |
| 2 | *"Show me my pending imports and draft order."* | `monthly-sales-review` | `get_dashboard_kpis` (`period: "month"`) | `ui://stockroom/kpi-dashboard.html` | Neon `imports` + Durable Object `UserState.getDraft()` |
| 3 | *"Show me next quarter's sales forecast."* | `monthly-sales-review` | `get_sales_forecast` (`horizon_months: 3`) | `ui://stockroom/sales-chart.html` | Neon historical monthly `orders` + 3-month linear projection |
| 4 | *"Chart our sales revenue by product."* | `monthly-sales-review` | `get_sales_summary` (`group_by: "product"`) | `ui://stockroom/sales-chart.html` | Neon `orders` + `order_items` + `products` |
| 5 | *"Chart revenue by customer."* | `monthly-sales-review` | `get_sales_summary` (`group_by: "customer"`) | `ui://stockroom/sales-chart.html` | Neon `orders` + `customers` |
| 6 | *"Show me our recent orders in a table."* | `monthly-sales-review` | `list_orders` (`limit: 10`) | `ui://stockroom/orders-table.html` | Neon `orders` + `customers` (keyset paginated) |
| 7 | *"Filter our pending orders after 2026-06-01."* | — | `list_orders` (`status: "pending", from_date: "2026-06-01"`) | `ui://stockroom/orders-table.html` | Neon `orders` |
| 8 | *"Open the form so I can enter a new order."* | — | `open_order_form` | `ui://stockroom/order-form.html` | Neon `customers` + `products`, submits via `create_order` |
| 9 | *"Generate the 2026 annual sales report."* | `monthly-sales-review` | `generate_sales_report` (`year: 2026, months: 12`) | `ui://stockroom/task-status.html` | Cloudflare Workflow `GenerateSalesReportWorkflow` + Neon `reports` |
| 10 | *"Which policies apply to bulk discounts?"* | — | `answer_business_question` / `search_policies` | Text response (no widget) | Neon `pgvector` `policies` |
