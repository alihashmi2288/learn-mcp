# Step 03: Resources and Prompts — The Other Two MCP Primitives

- **Live MCP URL:** https://learn-mcp-step-03.hashmi-ali2288.workers.dev/mcp
- **Worker Name:** `learn-mcp-step-03`
- **KV Namespace:** `NOTES_STEP_03` (`4e06b814331247278ef6a401f2040375`, bound as `NOTES`)
- **Compatibility Date:** `2026-12-05` (no `nodejs_compat` flag; TypeScript `7.0.2`)

## What Was Built

- Kept the 4 KV-backed notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`).
- Added an MCP **Resource Template** `note://{id}` (`resources/list`, `resources/read`, `resources/templates/list`).
- Added `mcpHandler.notify?.resourcesChanged?.()` on `create_note` and `delete_note`.
- Added an MCP **Prompt** `summarize_notes` with optional `tag` argument (`prompts/list`, `prompts/get`).

## List-Changed Notifications (`subscriptions/listen`)

`mcpHandler.notify.resourcesChanged()` only reaches clients that currently hold an open `subscriptions/listen` stream on **the same handler / Worker isolate**, because Workers are stateless and do not broadcast across isolates without a coordinator (e.g., Durable Objects or Queues). That is fine for this step because clients can also call `resources/list` on demand, and Step 15 covers durable Events.

Watch it locally with `npm run dev` using two terminals:

```bash
# Terminal 1: hold subscriptions/listen open
curl -N -X POST http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: text/event-stream" -d '{"jsonrpc":"2.0","id":10,"method":"subscriptions/listen","params":{}}'

# Terminal 2: create a note to trigger resources/list_changed
curl -X POST http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"create_note","arguments":{"accountName":"Karachi Foods","title":"Restock","body":"Needs 50 cases","category":"sales"}}}'
```

## Why MCP Prompts Are Rarely Used Today vs. Skills over MCP (Step 10)

- **Prompts** are user-picked slash-menu templates: the user must know the prompt exists and trigger it manually, and client UI support is inconsistent.
- **Skills over MCP** (`skill://` resources, Step 10) are discovered and loaded **by the model** when the task needs them, work reliably across clients, and bundle domain instructions cleanly.

## Tool, Resource, or Prompt Breakdown

| Feature | Primitive | Who Controls It | Why |
| :--- | :--- | :--- | :--- |
| `create_note`, `delete_note` | **Tool** | Model (with host confirmation for `delete_note`) | Mutates state in KV |
| `list_notes`, `get_note` | **Tool** | Model | Model-driven search/lookup during reasoning |
| `note://{id}` | **Resource** | Host / User | Fixed-address read-only context the user attaches to a chat |
| `summarize_notes` | **Prompt** | User | Ready-made weekly review starter template picked by a manager |

## Reflection

- **What I learned:** The three MCP primitives split control cleanly: the model picks tools, the host/user picks resources, and the user picks prompts—while `ui://` and `skill://` in later steps build directly on resources.
- **What was hard and how I got past it:** Discovering the exact `ServerNotifier` method name (`resourcesChanged()` rather than `resourceListChanged()`) via TypeScript 7 typechecking, and keeping Step 03's KV namespace (`NOTES_STEP_03`) isolated from Step 02.
- **What I will learn next on my own:** Multi-tenant authentication and company roles with Better Auth, D1, and the organization plugin in Step 04.
