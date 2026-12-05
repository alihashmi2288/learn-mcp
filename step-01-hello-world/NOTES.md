# Step 01: Hello World — A Minimal Remote MCP Server on Cloudflare

- **Live MCP URL:** https://learn-mcp-step-01.hashmi-ali2288.workers.dev/mcp
- **Worker Name:** `learn-mcp-step-01`
- **Compatibility Date:** `2026-12-05` (no `nodejs_compat` flag; TypeScript `7.0.2`)

## What Was Built

- Stateless remote MCP server at `/mcp` using `createMcpHandler` (`agents/mcp/server`) and `@modelcontextprotocol/server` (MCP SDK v2).
- Fresh `McpServer` instance created per request inside the handler factory; zero request state in module scope.
- Two Zod-validated tools:
  - `greet`: required `name` string, returns a Stockroom greeting.
  - `get_time`: optional IANA `timezone` string (defaults to `UTC`), returns formatted date/time or a recoverable `isError` message for invalid timezones.
- Vitest + `@cloudflare/vitest-plugin` test suite (`test/index.test.ts`), including a 20-request concurrent `greet` test proving request isolation.

## How to Run, Test, and Deploy

```bash
npm install
npm run typecheck   # wrangler types && tsc (TypeScript 7)
npm test            # vitest run in Workers runtime
npm run dev         # local server at http://localhost:8787/mcp
npm run deploy      # deploy to Cloudflare Workers
```

## Reflection

- **What I learned:** How `createMcpHandler` separates the module-level handler from the per-request `McpServer` factory so concurrent requests in the same Worker isolate never leak state.
- **What was hard and how I got past it:** Setting up TypeScript 7 with `@cloudflare/vitest-plugin/types` for `cloudflare:test` and discovering that a new Cloudflare account needs a one-time `workers.dev` subdomain registered before its first `wrangler deploy`.
- **What I will learn next on my own:** Designing rich tool schemas, annotations, and Workers KV-backed account notes in Step 02.
