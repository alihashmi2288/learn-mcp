export const MONTHLY_SALES_REVIEW_SKILL_MD = `---
name: monthly-sales-review
description: Prepare a monthly or quarterly sales review, forecast, or executive KPI dashboard using Stockroom's composable MCP App widgets. Use when the user asks for a monthly sales review, executive report, sales forecast, KPI overview, or sales performance check.
---

# Monthly Sales Review & Intent-to-UI Playbook

Follow this intent-to-widget procedure for the signed-in company:

1. **Executive KPIs & Quarter Check ("how did we do last quarter?", "KPIs", "pending imports and my draft order"):**
   Call \`get_dashboard_kpis\` (\`period: "quarter"\` or \`"month"\`). This renders the \`KpiDashboard\` widget combining Neon sales totals, \`company_settings.sales_threshold\` attainment, queue \`imports\` status, the user's Durable Object draft order, and the latest Workflow report run.
2. **Revenue Breakdowns & Sales Forecasts ("chart sales by product", "show me last quarter's sales forecast"):**
   - Call \`get_sales_summary\` (\`group_by: "month" | "product" | "customer"\`) for historical charts.
   - Call \`get_sales_forecast\` (\`horizon_months: 3\`) for forward projections. Both render the \`SalesChart\` widget.
3. **Inspect Recent Orders ("show recent orders", "filter pending orders"):**
   Call \`list_orders\` with \`limit: 10\` to surface order rows in the \`OrdersTable\` widget.
4. **Create or Enter an Order ("let me enter a new order"):**
   Call \`open_order_form\` to render the \`OrderForm\` widget.
5. **Run a Full Year-End Report ("generate 2026 sales report"):**
   Call \`generate_sales_report\` to launch the Workflow and render the \`TaskStatus\` widget.
6. **Check company-specific rules & summarize:**
   If \`company-playbook\` is available, read it for targets and sign-off steps, then summarize revenue vs \`sales_threshold\` with 2–3 actionable recommendations.
`;
