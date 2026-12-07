https://learn-mcp-step-12.hashmi-ali2288.workers.dev/mcp

# Step 12: Background Work with Queues

## Summary
- Provisioned `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq` queues, bound as both producer (`ORDER_IMPORTS_QUEUE`) and consumers (including a DLQ consumer) in `wrangler.jsonc`.
- Added Neon migration `008_imports.sql` (`imports` and `import_rows` tables with `ENABLE` + `FORCE ROW LEVEL SECURITY` using `app.tenant_id` and `stockroom_app` grants).
- Added `bulk_import_orders` (validates CSV header and 50,000-char / 500-row limits, records `imports` row, batches rows into 50-row `TenantEnvelope` messages, returns `import_id` immediately) and `get_import_status` (returns progress and up to 20 sample failed rows for the signed-in user's imports only).
- Added `queue()` consumer (`processImportBatch` + `processImportDlqBatch`) that re-checks user membership in D1 at run time (refusing remaining batches if removed), writes orders idempotently via `(org_id, import_id, row_number)` + deterministic `order_id`, records per-row validation errors without retrying bad CSV data, and marks DLQ-exhausted rows failed so imports always finish.
- **Future File Uploads note:** Once MCP clients support the File Uploads extension, `bulk_import_orders` will return a pre-signed Cloudflare R2 upload target under an `org:<orgId>:` key instead of passing CSV text inline through the model's context, removing the 50,000-character inline limit.
- Verified with `npm run typecheck` and `npm test` (7 test files, 28/28 tests passed, including duplicate-delivery idempotency, mid-import user removal refusal, DLQ finalization, and cross-tenant isolation).

## Reflection
- Learned how Cloudflare Queues decouple slow bulk work from `/mcp` tool latency using `TenantEnvelope` messages, idempotent `import_rows` keys, runtime authority re-checks, and a DLQ consumer.
- Hitting an RLS failure on `imports` (`app.current_org_id` vs `app.tenant_id`) reinforced checking `src/db.ts`'s `set_config` key name before writing new RLS policies.
- Next, I will learn how Cloudflare Workflows orchestrate multi-step durable jobs with waits and approvals in Step 13.
