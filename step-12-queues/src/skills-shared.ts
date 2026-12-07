export const MONTHLY_SALES_REVIEW_SKILL_MD = `---
name: monthly-sales-review
description: Prepare a monthly sales review using Stockroom's summary, orders, and settings tools. Use when the user asks for a monthly sales review, executive report, or sales performance check.
---

# Monthly Sales Review Playbook

Follow this procedure when preparing a monthly sales review for the signed-in company:

1. **Load company targets & currency:** Call \`get_company_settings\` to see the company's currency, fiscal year start, and \`sales_threshold\`.
2. **Analyze monthly & product totals:** Call \`get_sales_summary\` with \`group_by: "month"\` (and optionally \`group_by: "product"\`). This renders the interactive \`SalesChart\` widget.
3. **Inspect recent orders:** Call \`list_orders\` with \`limit: 10\` to surface recent order activity in the \`OrdersTable\` widget.
4. **Check company-specific rules:** If \`company-playbook\` is available, read it for the company's sales targets, product terms, and sign-off steps.
5. **Summarize:** Write a concise executive summary comparing revenue against \`sales_threshold\`, highlight top products, and list 2–3 actionable recommendations.
`;
