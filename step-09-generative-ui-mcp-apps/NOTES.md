https://learn-mcp-step-09.hashmi-ali2288.workers.dev/mcp

# Step 09: Generative UI with MCP Apps

## Deployed Resources
- **Worker:** `learn-mcp-step-09` (`https://learn-mcp-step-09.hashmi-ali2288.workers.dev/mcp`)
- **D1 Auth DB:** `learn-mcp-step-09-auth` (`08e74a91-16d3-4586-915e-a3a3f3b81dce`)
- **KV Namespace:** `TENANT_KV_STEP_09` (`299c32f084db434a814a9e06d6bfed5f`)
- **Shared Hyperdrive:** `learn-mcp-step-09-shared` (`c46e2ea2f0554386985e58083d791191`, `--caching-disabled=true`) -> Neon `learn_mcp_step09`
- **Dedicated Enterprise Hyperdrive:** `learn-mcp-step-09-enterprise` (`c63474658d2446c8982191820b1b8cc4`, `--caching-disabled=true`) -> Neon `learn_mcp_step09_enterprise`

## MCP App Widgets Built (React + `@modelcontextprotocol/ext-apps`)
Each widget is built into a self-contained single-file HTML bundle (`dist/widgets/*/index.html`) via Vite + `vite-plugin-singlefile` and served as a `ui://` resource with `mimeType: "text/html;profile=mcp-app"` (`RESOURCE_MIME_TYPE`):
1. **OrdersTable (`ui://stockroom/orders-table.html`)** — Linked to `list_orders`. Renders the signed-in company's orders table, supports **Next Page →** via `app.callServerTool({ name: "list_orders", arguments: { cursor } })`, and sends a follow-up message on row click via `app.sendMessage(...)`.
2. **SalesChart (`ui://stockroom/sales-chart.html`)** — Linked to `get_sales_summary`. Renders a CSS/SVG horizontal bar chart with interactive `By Month` / `By Product` / `By Customer` switcher buttons calling `app.callServerTool({ name: "get_sales_summary", ... })`.
3. **OrderForm (`ui://stockroom/order-form.html`)** — Linked to `open_order_form`. Pre-populates the company's customers and catalog prices, computes live estimated totals, and submits atomically via `app.callServerTool({ name: "create_order", ... })`.

## Portability & Security
- Uses standard `@modelcontextprotocol/ext-apps` APIs only (no client-specific `window.openai` calls), so the same widgets work in Claude and ChatGPT.
- Every tool also returns plain text and `structuredContent` behind the screen for non-UI clients.
- Untrusted company/customer text is rendered exclusively as React JSX text nodes (never `innerHTML`).
- Every tool called back by a widget (`list_orders`, `get_sales_summary`, `create_order`) re-checks the caller's verified token and tenant isolation via `routeTenant()`.

## Verification
- `npm run typecheck`: passed (`wrangler types && tsc`).
- `npm test`: **18/18 passed** across `test/widgets.test.ts` (3/3), `test/pgvector.test.ts` (4/4), `test/tenancy/isolation.test.ts` (5/5), and `test/index.test.ts` (6/6).

## Reflection
- **What I learned:** How MCP Apps separate the data tool (`_meta.ui.resourceUri`) from the `ui://` HTML resource (`text/html;profile=mcp-app`), and how `App.callServerTool` lets widgets drive server tools through the host sandbox.
- **What was hard and how I got past it:** Bundling React + `@modelcontextprotocol/ext-apps` inside a sandboxed iframe with no external network fetches required `vite-plugin-singlefile` + `scripts/build-widgets.mjs` and a `*.html?raw` TypeScript declaration so Wrangler bundles the widgets cleanly.
- **What I will learn next on my own:** How to package reusable skills and workflows over MCP in Step 10.
