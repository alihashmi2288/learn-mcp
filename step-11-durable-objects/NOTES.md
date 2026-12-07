https://learn-mcp-step-11.hashmi-ali2288.workers.dev/mcp

# Step 11: Per-User State with Durable Objects

## Summary
- Added a SQLite-backed `UserState` Durable Object (`new_sqlite_classes: ["UserState"]`) bound as `USER_STATE` in `wrangler.jsonc`.
- Named every `UserState` instance from verified tenant + user identity via `tenantObjectName(ctx, \`user:\${ctx.userId}\`)` (`org:<orgId>:user_<userId>`), never from tool input.
- Added multi-call draft order tools (`add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`) while keeping `/mcp` stateless (`createMcpHandler`) and storing finalized orders in Neon via shared `executeCreateOrder` logic.
- Enforced an exact 20 write-tool calls/minute per-user sliding-window rate limit in `UserState` across all write tools (`create_order`, `add_to_draft`, `clear_draft`, `submit_draft`, `update_company_settings`, `invite_member`, `remove_member`, `add_policy_document`, `update_company_playbook`), returning a clear recoverable error with reset timing.
- Added a 24-hour inactivity Durable Object `alarm()` to automatically clean up stale drafts.
- Verified with `npm run typecheck` and `npm test` (6 test files, 25/25 tests passed, including simultaneous `Promise.all` rate-limit enforcement, cross-tenant DO isolation, and alarm expiration).

## Reflection
- Learned how SQLite-backed Durable Objects provide strongly consistent per-user state behind a stateless `/mcp` handler for multi-call drafts and exact rate limits.
- Hitting Cloudflare's 10-Hyperdrive account limit and SSE `: keepalive` frames in Vitest showed how to reuse existing enterprise Hyperdrive bindings safely and parse `text/event-stream` responses robustly.
- Next, I will learn how to offload slow work like bulk imports and webhook retries to Cloudflare Queues in Step 12.
