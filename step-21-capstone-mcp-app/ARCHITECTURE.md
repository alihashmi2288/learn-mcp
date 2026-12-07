# Stockroom Inventory Architecture

- **RULE-DB-01:** `src/db.ts` is the sole module importing `pg` and calling `set_config('app.tenant_id', $1, true)` inside `forTenant()`.
- **RULE-TENANT-02:** `src/tenant.ts` and `src/user-state.ts` are the sole modules constructing `org:` Durable Object / cache keys.
- **RULE-SCHEMA-03:** Tool `inputSchema` definitions in `src/index.ts` never accept `org_id`, `orgId`, `user_id`, or `userId`.
- **RULE-WIDGET-04:** Widgets in `widgets/` never import `pg` or server `src/` modules and render all strings as React text nodes.
