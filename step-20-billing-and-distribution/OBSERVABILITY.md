# Observability Guide (`learn-mcp-step-17`)

Where to look when something slows down, fails, or produces unexpected results.

## 1. Endpoints & Quick Checks

- **`GET /health`** — Returns `{ service: "learn-mcp-step-17", status: "ok", timestamp, checks }` for uptime monitors and deployment smoke tests.
- **`GET /`** — Returns basic server metadata and the `/mcp` endpoint path.

## 2. Structured Logs (Workers Logs)

`wrangler.jsonc` enables Workers Logs (`observability.enabled = true`, `head_sampling_rate = 1`).
Every security-sensitive call and instrumented span emits single-line JSON:

- **Security / Tool Audit Logs (`src/security.ts` -> `logAuditEvent`):**
  ```json
  {"ts":"2026-12-07T15:00:00.000Z","event":"tool_audit","tool":"remove_member","orgId":"...","userId":"...","role":"admin","status":"ok","durationMs":42}
  ```
- **Span Logs (`src/observability.ts` -> `withSpan`):**
  ```json
  {"ts":"2026-12-07T15:00:00.000Z","event":"span","target":"db","name":"query_sales","orgId":"...","userId":"...","durationMs":118,"status":"ok"}
  ```

**Privacy guarantee:** Logs include `orgId`, `userId`, `tool`/`name`, `durationMs`, `status`, and `errorType` only. Bearer tokens, `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, emails, and SQL parameters are never logged.

## 3. Where to Look When Something Breaks

1. **Tool fails with `401` / `403` / `Forbidden`:**
   - Filter Workers Logs by `"status":"denied"` or `"status":"error"` + `userId`.
   - Verify whether the user was removed from `member` in D1 or lacked `admin`/`owner` role.
2. **Slow database query or connection timeout:**
   - Filter Workers Logs by `"target":"db"` and sort by `durationMs` descending.
   - If `durationMs > 2000`, check Hyperdrive connection pooling and whether the Neon branch was waking from suspend.
3. **Bulk import or event webhook stuck:**
   - Filter by `"target":"queue"` and inspect Cloudflare Queues dashboard (`learn-mcp-step-17-order-imports`, `learn-mcp-step-17-events`, and their `-dlq` dead-letter queues).
4. **Long-running report workflow stalled:**
   - Filter by `"target":"workflow"` and inspect `generate-sales-report-step-17` in the Cloudflare Workflows dashboard.
5. **Model stops picking the right tool after a deploy:**
   - Run `npm run evals` against the staging/live `/mcp` endpoint and compare `evals/results.md`.
