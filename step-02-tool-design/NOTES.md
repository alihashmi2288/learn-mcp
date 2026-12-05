# Step 02: Designing Good Tools

- **Live MCP URL:** https://learn-mcp-step-02.hashmi-ali2288.workers.dev/mcp
- **Worker Name:** `learn-mcp-step-02`
- **KV Namespace:** `NOTES` (`e55bf5a0ef204b6198ba59bffe0ddef2`)
- **Compatibility Date:** `2026-12-05` (no `nodejs_compat` flag; TypeScript `7.0.2`)

## What Was Built

- Refactored the server into Stockroom's account-notes toolset backed by Workers KV (`env.NOTES`):
  - `list_notes`: optional `category` enum + `limit` + `cursor`, returns compact summaries (`readOnlyHint: true`).
  - `get_note`: required `id`, returns full note or recoverable `isError` (`readOnlyHint: true`).
  - `create_note`: required `accountName`, `title`, `body`, optional `category` enum (`readOnlyHint: false`, `destructiveHint: false`).
  - `delete_note`: required `id`, checks existence first (`destructiveHint: true`).
- Dual output (`text` summary + `structuredContent`) on every tool.
- Deliberate bad-vs-good comparison in `src/bad-tool-example.ts` and `TOOL_DESIGN_COMPARISON.md`.
- Vitest suite (`test/index.test.ts`) verifying annotations, KV CRUD lifecycle, `structuredContent`, and recoverable errors.

## How to Run, Test, and Deploy

```bash
npm install
npm run typecheck   # wrangler types && tsc (TypeScript 7)
npm test            # vitest run in Workers runtime
npm run deploy      # deploy to Cloudflare Workers
```

## Reflection

- **What I learned:** Tool names, descriptions, Zod 4 constraints, and safety annotations (`readOnlyHint` / `destructiveHint`) are the real UI of an MCP server—and storing notes in Workers KV keeps state shared across Worker isolates.
- **What was hard and how I got past it:** `agents` version mismatch (`0.10.2` vs `0.35.0` for `agents/mcp/server`) caused an initial import error; resolved by pinning `agents@^0.35.0` and re-running `typecheck`.
- **What I will learn next on my own:** Exposing read-only reference data as MCP Resources and reusable workflows as MCP Prompts in Step 03.
