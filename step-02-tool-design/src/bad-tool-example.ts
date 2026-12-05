import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed tool for Step 02 comparison.
 * Do NOT register this in production!
 *
 * Problems demonstrated:
 * 1. Vague, overloaded name (`do_note_stuff`) — doesn't match user search terms.
 * 2. Missing/empty description — model has to guess parameters and side effects.
 * 3. Loose, untyped schema — mixes read, create, and delete into one tool.
 * 4. No annotations — host cannot distinguish safe reads from destructive deletes.
 * 5. Throws raw exceptions instead of returning recoverable `isError` responses.
 */
export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "do_note_stuff",
    {
      description: "Handles notes.",
      inputSchema: z.object({
        action: z.string().optional(),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    async () => {
      throw new Error("Database error 500");
    }
  );
}
