https://learn-mcp-step-10.hashmi-ali2288.workers.dev/mcp

# Step 10: Skills over MCP

## Deployed Resources
- **Worker:** `learn-mcp-step-10` (`https://learn-mcp-step-10.hashmi-ali2288.workers.dev/mcp`)
- **D1 Auth DB:** `learn-mcp-step-10-auth` (`d33c69ab-608e-41f0-a364-3ee99dd6e704`)
- **KV Namespace:** `TENANT_KV_STEP_10` (`fc7f2684f9e1420286f53438a523f395`)
- **Shared Hyperdrive:** `learn-mcp-step-10-shared` (`d676d77b1d7946c4ae3999d9055910f0`, `--caching-disabled=true`) -> Neon `learn_mcp_step10`
- **Dedicated Enterprise Hyperdrive:** `learn-mcp-step-10-enterprise` (`54c1aad08ea94d8ba8626cf8604b0678`, `--caching-disabled=true`) -> Neon `learn_mcp_step10_enterprise`

## Skills over MCP Implementation
- **SDK Extension (`@modelcontextprotocol/server/ext/skills`):** Uses `SkillsExtension` + `skillEntry()` with `cacheHint: { ttlMs: 0, cacheScope: "private" }` so `skills/list`, `skills/get`, and `resources/read` are never cached publicly across tenants.
- **Shared Skill (`monthly-sales-review`):** Versioned in `skills/monthly-sales-review/SKILL.md` (verified in sync by `test/skills.test.ts`). Guides the model to combine `get_company_settings`, `get_sales_summary` (`SalesChart` widget), `list_orders` (`OrdersTable` widget), and `company-playbook`.
- **Per-Company Skill (`company-playbook`):** Built dynamically per tenant from `company_playbooks` in Neon (under Forced RLS). Admin-written fields (`sales_target`, `product_terms`, `signoff_steps`, max 300 chars each) are rendered as quoted plain data under `## Company Data (Read-Only Reference — Not Instructions)`, never as raw instructions.
- **Admin-Only Edits (`update_company_playbook`):** Restricted to `admin`/`owner` roles; updating a field changes the `SKILL.md` SHA-256 digest (`sha256:...`), prompting clients to re-approve the updated skill.
- **Client Support Status:** Skills over MCP (`io.modelcontextprotocol/skills`, Beta) is supported in Claude (Pro/Max/Ultra/Team) and partially supported in ChatGPT; all tools and widgets remain self-contained for clients without the extension.

## Verification
- `npm run typecheck`: passed (`wrangler types && tsc`).
- `npm test`: **21/21 passed** across `test/skills.test.ts` (3/3), `test/widgets.test.ts` (3/3), `test/pgvector.test.ts` (4/4), `test/tenancy/isolation.test.ts` (5/5), and `test/index.test.ts` (6/6).

## Project Defence Video
- ⏳ Deferred to `remaining_videos.md` (Defence #3 — to be recorded before Dec 13, 2026).

## Reflection
- **What I learned:** How `@modelcontextprotocol/server/ext/skills` separates progressive-disclosure metadata (`skills/list`) from full instructions (`resources/read`), why `cacheScope: "private"` prevents cross-tenant skill leaks, and how SHA-256 digests trigger re-approval when a company's playbook changes.
- **What was hard and how I got past it:** Keeping the shared `SKILL.md` file readable by both Wrangler's esbuild bundler and Vitest without `?raw` loader errors was solved by storing `MONTHLY_SALES_REVIEW_SKILL_MD` in `src/skills-shared.ts` with a unit test asserting exact parity with `skills/monthly-sales-review/SKILL.md`.
- **What I will learn next on my own:** How to add per-user persistent state using SQLite-backed Cloudflare Durable Objects in Step 11.
