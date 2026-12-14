import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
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

/**
 * Creates a fresh stateless McpServer per request bound to env.NOTES (Workers KV).
 */
function buildServer(env: Env): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      description:
        "List account notes stored for Stockroom sales reps, returning short summaries (id, accountName, category, title, updatedAt) with optional category filtering and cursor pagination. Use this first before get_note or delete_note when you do not know the note id.",
      inputSchema: z.object({
        category: NoteCategorySchema.optional().describe(
          "Optional category filter: sales, follow-up, pricing, support, or general"
        ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum number of note summaries to return (1-50, default 20)"),
        cursor: z
          .string()
          .min(1)
          .optional()
          .describe("Pagination cursor returned by a previous list_notes call"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ category, limit, cursor }) => {
      const pageSize = limit ?? 20;
      const listResult = await env.NOTES.list<NoteMetadata>({
        prefix: NOTE_KEY_PREFIX,
        limit: pageSize,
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
        structuredContent: {
          notes: items,
          count: items.length,
          nextCursor,
        },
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
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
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
        content: [
          {
            type: "text",
            text: `[${raw.id}] ${raw.accountName} (${raw.category}) — ${raw.title}\n\n${raw.body}\n\nUpdated: ${raw.updatedAt}`,
          },
        ],
        structuredContent: { note: raw },
      };
    }
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Create and save a new Stockroom account note in Workers KV for a customer account (e.g., call summary, pricing request, follow-up). Returns the created note with its generated id.",
      inputSchema: z.object({
        accountName: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("Customer or distributor account name (1-100 chars)"),
        title: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe("Short note title (1-120 chars)"),
        body: z
          .string()
          .trim()
          .min(1)
          .max(4000)
          .describe("Full account note details (1-4000 chars)"),
        category: NoteCategorySchema.optional().describe(
          "Note category: sales, follow-up, pricing, support, or general (defaults to general)"
        ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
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

      return {
        content: [
          {
            type: "text",
            text: `Created note [${id}] for ${accountName} (${resolvedCategory}): "${title}".`,
          },
        ],
        structuredContent: { note: record },
      };
    }
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete an account note by its id. Only call this when the user explicitly asks to delete a specific note.",
      inputSchema: z.object({
        id: z.string().trim().min(1).describe("The id of the note to delete"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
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

  return server;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      const handler = createMcpHandler(() => buildServer(env), {
        route: "/mcp",
        allowedOriginHostnames: "*",
      });
      return handler(request, env, ctx);
    }
    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-02",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
