# Tool Design Comparison: Bad vs. Good

This document compares the deliberately poorly designed `do_note_stuff` tool in `src/bad-tool-example.ts` against the four Stockroom account-notes tools in `src/index.ts` (`list_notes`, `get_note`, `create_note`, `delete_note`).

| Dimension | Bad (`do_note_stuff`) | Good (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| :--- | :--- | :--- |
| **Naming & Discovery** | Generic name (`do_note_stuff`) that fails on-demand tool search when users ask to "save a note" or "delete a note". | Action-oriented names matching user intent (`list_notes`, `get_note`, `create_note`, `delete_note`). |
| **Granularity** | Combines read, write, and delete into a single overloaded tool. | One clear responsibility per tool; `list_notes` returns compact summaries while `get_note` loads full text on demand. |
| **Input Schema** | Loose `action?: string` and `data?: Record<string, unknown>`; model must guess field names. | Tight Zod 4 schemas with required fields, length bounds (`1..120`, `1..4000`), and `NoteCategorySchema` enum. |
| **Annotations** | None — host cannot tell if calling it is safe or destructive. | `readOnlyHint: true` on `list_notes`/`get_note`; `destructiveHint: true` on `delete_note` so hosts can prompt for confirmation. |
| **Output Shape** | Unstructured string or crash. | Dual output: concise human-readable `text` + machine-readable `structuredContent`. |
| **Error Handling** | Throws opaque `Error("Database error 500")`. | Returns `isError: true` with actionable guidance (e.g., *"Call list_notes to see available note ids"*). |
