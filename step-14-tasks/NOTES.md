https://learn-mcp-step-14.hashmi-ali2288.workers.dev/mcp

# Step 14: Long-Running Work with Tasks

## Summary
- Exposed `GenerateSalesReportWorkflow` through the MCP Tasks extension (`tasks/get`, `tasks/result`, `tasks/cancel`, and `tasks/update`) alongside `generate_sales_report`, while keeping Step 13's `start_sales_report`, `get_report_status`, and `approve_report` tools as fallbacks for clients without Tasks support.
- Added Neon migration `010_reports_tasks.sql` adding `months`, `progress_percent`, and `input_required` / `cancelled` statuses on `reports`.
- Implemented `input_required` confirmation for reports spanning > 12 months (`step.waitForEvent("wait-for-large-report-confirm")`), verifying that `tasks/update` comes from the same company and starter user and that the user is still an active member in D1 (cancelling the task if removed while waiting).
- Enforced strict company ownership on `tasks/get`, `tasks/result`, `tasks/cancel`, and `tasks/update` (foreign task IDs return the exact same `"Task not found"` error as non-existent IDs).
- Added the `TaskStatus` MCP App widget (`ui://stockroom/task-status.html`) showing real Workflow stage progress and the finished report summary.
- **Client support note:** Claude (Pro/Max/Ultra/Code) supports `io.modelcontextprotocol/tasks` (GA Nov 2026); for ChatGPT or clients without Tasks support yet, `start_sales_report` and `get_report_status` provide the full fallback.
- Verified with `npm run typecheck` and `npm test` (9 test files, 33/33 tests passed, including [test/tasks.test.ts](test/tasks.test.ts)).

## Reflection
- Learned how the MCP Tasks extension wraps a durable Cloudflare Workflow as a standard `tasks/get`, `tasks/result`, `tasks/cancel`, and `tasks/update` protocol surface while keeping plain fallback tools for other clients.
- Discovering that `@modelcontextprotocol/server` v2.4.0 validates spec methods in `setRequestHandler` and requires `{ params: zodSchema }` for custom extension methods like `tasks/update` solved the registration error cleanly.
- Next, I will learn how to push live order notifications via MCP resource subscriptions in Step 15.
