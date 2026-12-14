import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Creates a fresh stateless McpServer per request.
 * No request-scoped data is ever stored in module scope.
 */
function buildServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description:
        "Return a friendly greeting for the given name. Use this when the user asks to greet someone or say hello.",
      inputSchema: z.object({
        name: z.string().trim().min(1).describe("Name of the person to greet"),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ name }) => {
      return {
        content: [
          {
            type: "text",
            text: `Hello, ${name}! Welcome to Stockroom's remote MCP server.`,
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time, optionally in a specific IANA timezone (e.g., UTC, Asia/Karachi, America/New_York). Use this when the user asks what time or date it is.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional IANA timezone identifier; defaults to UTC"),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const now = new Date();
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${tz}: ${formatted} (${now.toISOString()})`,
            },
          ],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${tz}". Examples of valid timezones: "UTC", "Asia/Karachi", "Europe/London", "America/New_York".`,
            },
          ],
        };
      }
    }
  );

  return server;
}

const mcpHandler = createMcpHandler(() => buildServer(), {
  route: "/mcp",
  allowedOriginHostnames: "*",
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-01",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
