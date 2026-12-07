---
name: weekly-reorder-review
description: Run a weekly stockroom reorder check using inventory levels, supplier lead times, and the company's reorder playbook.
---

# Weekly Reorder Review Playbook

1. **Inspect KPIs & low-stock alerts:** Call `get_inventory_kpis` to see total stock value, low-stock SKU count, open POs, and any active PO draft.
2. **List low-stock items:** Call `list_inventory` with `low_stock_only: true` to render the `StockTable` widget.
3. **Check company reorder rules:** Read the `inv-playbook` skill (or call `get_reorder_playbook` if the client does not support Skills over MCP).
4. **Propose or create POs:** Use `open_reorder_form` for interactive reordering, or `add_to_po_draft` / `create_purchase_order` when the user specifies quantities.
5. **Manager approval:** Purchase orders exceeding the company's approval threshold must be approved by a manager/admin via `approve_purchase_order`.
