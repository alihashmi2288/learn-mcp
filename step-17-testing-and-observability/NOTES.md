Live MCP URL: https://learn-mcp-step-17.hashmi-ali2288.workers.dev/mcp
Health URL: https://learn-mcp-step-17.hashmi-ali2288.workers.dev/health

## Practice
Practice: 1 B, 2 C, 3 B, 4 D, 5 A, 6 D, 7 C, 8 A, 9 B, 10 D (10/10)

## What Was Built
- **Architecture & Boundary Enforcement:**
  - `ARCHITECTURE.md` defines the module boundaries (`RULE-DB-01`, `RULE-TENANT-02`, `RULE-SCHEMA-03`, `RULE-WIDGET-04`), including the rule-change policy (never change a boundary and the code it governs in the same commit) and what static checks cannot catch.
  - `scripts/check-architecture.sh` (`npm run check:arch`) enforces those rules and fails on missing directories/files or any boundary violation.
  - **Deliberate Violation Failure Output** (captured after temporarily adding `import pg from "pg";` to `src/index.ts`, then reverted):
    ```text
    VIOLATION [RULE-DB-01]: Direct 'pg' import found outside src/db.ts
    src/index.ts:1:import pg from "pg";

    Architecture check FAILED with 1 rule violation(s).
    ```
- **Observability:**
  - `src/observability.ts` adds `withSpan()` structured JSON logging (emitting `ts`, `event`, `target`, `name`, `orgId`, `userId`, `durationMs`, `status`, `errorType` — never secrets, tokens, or PII) and `buildHealthPayload()`.
  - Wired `withSpan("db", ...)` into `src/tenant-router.ts` (`routeTenant()`), and `withSpan("queue", ...)` / `withSpan("workflow", ...)` into `src/index.ts`.
  - Added `GET /health` endpoint and enabled `observability: { enabled: true, head_sampling_rate: 1 }` in `wrangler.jsonc`.
  - Added `OBSERVABILITY.md` documenting where to look in Workers Logs, Queues, Workflows, and `/health` when something breaks.
- **Evals & CI:**
  - `evals/prompts.json`: 30 realistic prompts from a sales manager and staff across 26 distinct tools with expected tool, argument keys, and widget URIs.
  - `scripts/evals.mjs` (`npm run evals`): Part 1 choice-only eval via `tools/list` + Claude Messages API; runs offline schema validation in zero-cost mode when `ANTHROPIC_API_KEY` is not set (manual pass in Claude & ChatGPT tracked in `evals/results.md` per `docs/quratulain-zero-cost-ai-workflow.md`).
  - `.github/workflows/ci.yml`: Runs `bash scripts/check-architecture.sh`, `npm run build:widgets`, `npm run typecheck`, `npm run evals`, and `npm test` on every push/PR touching `step-17-testing-and-observability/`.

## Verification
- `bash scripts/check-architecture.sh` -> PASSED (after verifying deliberate `pg` import failure and reverting)
- `npm run typecheck` -> PASSED (`wrangler types && tsc`)
- `npm run evals` -> PASSED (validated 30 prompts across 26 distinct tools; zero-cost offline mode per `docs/quratulain-zero-cost-ai-workflow.md`)
- **Manual 30-Prompt Eval Pass (`evals/results.md`, Dec 13, 2026):** Completed all 30 prompts live in both **claude.ai** (**28/30** exact first-pass match) and **ChatGPT** (**28/30** exact first-pass match), catching the `E05` tool-description overlap (`get_sales_summary` vs `answer_business_question`) and `E27` schema mismatch (`tax_rate`) honestly across both clients.
- `npm test` -> PASSED (12 test files, 45 tests passing in Cloudflare Workers Vitest runtime, including `test/observability.test.ts` and `test/tenancy/isolation.test.ts`)
- Deployed to `https://learn-mcp-step-17.hashmi-ali2288.workers.dev`

## Reflection
- **What I learned:** Treating architecture rules as executable CI checks alongside structured telemetry spans (`withSpan`) and prompt evals turns "I think it works" into verifiable guarantees across code, runtime, and model tool choice.
- **What was hard and how I got past it:** `src/tenant-router.ts` had `import type pg from "pg"` which initially matched a naive `pg` import regex; excluding `import type` lines in `RULE-DB-01` kept type-only annotations working while still blocking any runtime driver import.
- **What I will learn next on my own:** Wire an `ANTHROPIC_API_KEY` in CI secrets to run automated `npm run evals` comparisons on every tool description change and inspect Cloudflare Workers Traces waterfall spans live.
