https://learn-mcp-step-15.hashmi-ali2288.workers.dev/mcp

# Step 15: Events

## Summary
- Defined two business events with small, actionable payloads (no full PII): `order.created` (`order_id`, `order_total`, `customer_name`) and `sales.threshold_reached` (`month`, `month_total`, `threshold`).
- Implemented the **transactional outbox** pattern (`db/migrations/011_events_outbox.sql` `event_outbox` table with Forced RLS) inside `executeCreateOrder` so rolled-back orders never emit events and committed orders never lose events.
- Published outbox events asynchronously through `EVENTS_QUEUE` (`learn-mcp-step-15-events` + `-dlq`), fanning out to active subscribers in the same company only (re-checking D1 membership at delivery).
- Stored per-user subscriptions (`poll`, `push`, `webhook`), `sent_thresholds` (suppressing duplicate `sales.threshold_reached` alerts in the same month), and `delivered_events` deduplication (`event_id` primary key) in `UserState`.
  - **Architecture trade-off:** Keeping subscriptions and threshold state in each user's `UserState` Durable Object (`org:<orgId>:user_<userId>`) keeps per-user state isolated and simple, paired with a `TENANT_KV` subscriber index (`org:<orgId>:event_subscribers`) for company-wide fan-out; the alternative is a single company-wide Durable Object which simplifies fan-out at the cost of mixing all members' subscriptions into one object.
- Enforced strict SSRF checks on webhook URLs (HTTPS only, rejecting localhost/private/link-local/internal hosts, and `redirect: "manual"`).
- Exposed `io.modelcontextprotocol/events` (`events/subscribe`, `events/unsubscribe`, `events/poll`) alongside `subscribe_events` and the `list_recent_events` fallback tool.
- **Client support note:** As of Nov 2026, Claude does not yet support `io.modelcontextprotocol/events` and ChatGPT supports webhook-only delivery; `list_recent_events` and `subscribe_events` provide full fallback support in both clients.
- **Project Defence #4:** *Pending recording — see `remaining_videos.md`.*
- Verified with `npm run typecheck` and `npm test` (10 test files, 36/36 tests passed, including [test/events.test.ts](test/events.test.ts)).

## Reflection
- Learned how the transactional outbox + Queue + per-user Durable Object deduplication pattern guarantees reliable, tenant-isolated event delivery without slowing down `create_order`.
- Binding `setRequestHandler` to `server.server` fixed a subtle `this` context loss when registering custom MCP extension methods like `events/subscribe`.
- Next, I will harden the entire server against SSRF, oversized inputs, log leakage, and prompt injection in Step 16.
