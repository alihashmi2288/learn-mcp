https://learn-mcp-step-13.hashmi-ali2288.workers.dev/mcp

# Step 13: Durable Jobs with Cloudflare Workflows

## Summary
- Added `GenerateSalesReportWorkflow` (`WorkflowEntrypoint` bound as `GENERATE_SALES_REPORT` / `generate-sales-report-step-13` in `wrangler.jsonc`) with durable `step.do` stages (`verify-starter-membership`, `fetch-and-summarize-sales`, `save-draft-report`, `publish-report`) and `step.waitForEvent("wait-for-approval")` (7-day timeout, 0 CPU while waiting).
- Added Neon migration `009_reports.sql` (`reports` table with `ENABLE` + `FORCE ROW LEVEL SECURITY` using `app.tenant_id` and `stockroom_app` grants).
- Added `start_sales_report` (creates `reports` row and starts Workflow with `TenantEnvelope`, returning `run_id` immediately), `get_report_status` (returns current step, status, and summary for the caller's company only), and `approve_report` (admin-only, sends `report-approval` event).
- Enforced authority at run time inside `publish-report`: re-checks D1 that the approver is still an `admin`/`owner` and the starter is still a member before publishing; if either lost authority, marks the report `refused` with a clear reason.
- Verified with `npm run typecheck` and `npm test` (8 test files, 31/31 tests passed, including cross-tenant refusal, non-admin approval block, paged year-end report computation, and demoted-approver refusal).

## Reflection
- Learned how Cloudflare Workflows save each `step.do` result and pause on `step.waitForEvent` with zero CPU so multi-stage reports and human approvals survive crashes and redeploys.
- Keeping `fetchAndComputeYearReport` and `publishReportWithAuthorityCheck` as clean helpers made it straightforward to test both normal publication and mid-run approver demotion deterministically in Vitest.
- Next, I will wrap this durable execution pattern in the standard MCP Tasks extension (`tasks/get`, `tasks/result`, `tasks/cancel`) in Step 14.
