import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";

const NOTE_CATEGORIES = ["sales", "follow-up", "pricing", "support", "general"] as const;
const NoteCategorySchema = z.enum(NOTE_CATEGORIES);
type NoteCategory = z.infer<typeof NoteCategorySchema>;

interface NoteRecord {
  id: string;
  accountName: string;
  title: string;
  body: string;
  category: NoteCategory;
  createdAt: string;
  updatedAt: string;
}

interface NoteMetadata {
  id: string;
  accountName: string;
  title: string;
  category: NoteCategory;
  updatedAt: string;
}

const NOTE_KEY_PREFIX = "note:";

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

function formatNoteText(note: NoteRecord): string {
  return `[${note.id}] ${note.accountName} (${note.category}) — ${note.title}\n\n${note.body}\n\nUpdated: ${note.updatedAt}`;
}

function buildServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "1.0.0",
  });

  // --- Tools (from Step 02) ---

  server.registerTool(
    "list_notes",
    {
      description:
        "List account notes stored for Stockroom sales reps, returning short summaries (id, accountName, category, title, updatedAt) with optional category filtering and cursor pagination.",
      inputSchema: z.object({
        category: NoteCategorySchema.optional().describe(
          "Optional category filter: sales, follow-up, pricing, support, or general"
        ),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (1-50, default 20)"),
        cursor: z.string().min(1).optional().describe("Pagination cursor"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ category, limit, cursor }) => {
      const listResult = await env.NOTES.list<NoteMetadata>({
        prefix: NOTE_KEY_PREFIX,
        limit: limit ?? 20,
        cursor,
      });

      const items: NoteMetadata[] = [];
      for (const key of listResult.keys) {
        const meta = key.metadata;
        if (meta && (!category || meta.category === category)) {
          items.push(meta);
        }
      }

      const nextCursor = listResult.list_complete ? null : (listResult.cursor ?? null);
      const summaryText =
        items.length === 0
          ? "No account notes found."
          : items
              .map(
                (n) =>
                  `- [${n.id}] (${n.category}) ${n.accountName}: ${n.title} (updated ${n.updatedAt})`
              )
              .join("\n");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { notes: items, count: items.length, nextCursor },
      };
    }
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Fetch the full text and metadata of a single Stockroom account note by its id. Use list_notes first if you need to find the note id.",
      inputSchema: z.object({
        id: z.string().trim().min(1).describe("The note id returned by list_notes or create_note"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ id }) => {
      const raw = await env.NOTES.get<NoteRecord>(noteKey(id), "json");
      if (!raw) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Note "${id}" was not found. Call list_notes to see available note ids.`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: formatNoteText(raw) }],
        structuredContent: { note: raw },
      };
    }
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Create and save a new Stockroom account note in Workers KV for a customer account, then notify subscribed clients that the resource list changed.",
      inputSchema: z.object({
        accountName: z.string().trim().min(1).max(100).describe("Customer/distributor name"),
        title: z.string().trim().min(1).max(120).describe("Short note title"),
        body: z.string().trim().min(1).max(4000).describe("Full account note details"),
        category: NoteCategorySchema.optional().describe(
          "Note category: sales, follow-up, pricing, support, or general (defaults to general)"
        ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ accountName, title, body, category }) => {
      const now = new Date().toISOString();
      const id = crypto.randomUUID().slice(0, 8);
      const resolvedCategory: NoteCategory = category ?? "general";

      const record: NoteRecord = {
        id,
        accountName,
        title,
        body,
        category: resolvedCategory,
        createdAt: now,
        updatedAt: now,
      };
      const metadata: NoteMetadata = {
        id,
        accountName,
        title,
        category: resolvedCategory,
        updatedAt: now,
      };

      await env.NOTES.put(noteKey(id), JSON.stringify(record), { metadata });
      await mcpHandler.notify?.resourcesChanged?.();

      return {
        content: [
          {
            type: "text",
            text: `Created note [${id}] for ${accountName} (${resolvedCategory}): "${title}" (resource note://${id}).`,
          },
        ],
        structuredContent: { note: record, resourceUri: `note://${id}` },
      };
    }
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete an account note by its id, then notify subscribed clients that the resource list changed.",
      inputSchema: z.object({
        id: z.string().trim().min(1).describe("The id of the note to delete"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const existing = await env.NOTES.get<NoteRecord>(noteKey(id), "json");
      if (!existing) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot delete note "${id}" because it does not exist. Call list_notes to verify the id.`,
            },
          ],
        };
      }

      await env.NOTES.delete(noteKey(id));
      await mcpHandler.notify?.resourcesChanged?.();

      return {
        content: [
          {
            type: "text",
            text: `Deleted note [${id}] ("${existing.title}" for ${existing.accountName}).`,
          },
        ],
        structuredContent: {
          deleted: true,
          id,
          title: existing.title,
          accountName: existing.accountName,
        },
      };
    }
  );

  // --- Resources (`note://{id}`) ---

  server.registerResource(
    "account-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const listResult = await env.NOTES.list<NoteMetadata>({
          prefix: NOTE_KEY_PREFIX,
          limit: 50,
        });
        return {
          resources: listResult.keys
            .filter((k) => Boolean(k.metadata))
            .map((k) => {
              const meta = k.metadata!;
              return {
                uri: `note://${meta.id}`,
                name: `${meta.accountName}: ${meta.title}`,
                description: `Stockroom ${meta.category} note (updated ${meta.updatedAt})`,
                mimeType: "text/plain",
              };
            }),
        };
      },
    }),
    {
      title: "Stockroom Account Note",
      description: "Read-only account note stored in Stockroom KV, addressable as note://{id}.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      const note = await env.NOTES.get<NoteRecord>(noteKey(id), "json");
      if (!note) {
        throw new Error(`Note resource not found: ${uri.href}`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: formatNoteText(note),
          },
        ],
      };
    }
  );

  // --- Prompt (`summarize_notes`) ---

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Account Notes",
      description:
        "Prepare a concise manager summary of Stockroom account notes, optionally filtered by tag/category.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .optional()
          .describe("Optional note category/tag (sales, follow-up, pricing, support, general)"),
      }),
    },
    ({ tag }) => {
      const filterClause = tag
        ? `Filter to notes tagged or categorized as "${tag}".`
        : "Include notes across all categories.";

      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Please summarize Stockroom's account notes for our weekly sales review. ${filterClause} Use any attached note:// resources first, and call list_notes / get_note to fetch any remaining notes. Group key action items by customer account and highlight urgent follow-ups.`,
            },
          },
        ],
      };
    }
  );

  return server;
}

const mcpHandler = createMcpHandler(() => buildServer(), {
  route: "/mcp",
  allowedOriginHostnames: "*",
});

export default {
  async fetch(request: Request, _env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, _env, ctx);
    }
    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-03",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
