/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: {
    tools?: Array<{
      name: string;
      description?: string;
      annotations?: {
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
      };
    }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function callMcp(id: number, method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  expect(response.status).toBe(200);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as JsonRpcResponse;
  }

  const raw = await response.text();
  const dataLine = raw.split("\n").find((line: string) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`Unexpected SSE payload: ${raw}`);
  }
  return JSON.parse(dataLine.slice(6)) as JsonRpcResponse;
}

describe("learn-mcp-step-02 notes MCP server", () => {
  it("exposes all four notes tools with correct safety annotations", async () => {
    const res = await callMcp(1, "tools/list", {});
    const tools = res.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, lists, fetches, and deletes a note in Workers KV with structuredContent", async () => {
    const created = await callMcp(2, "tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Karachi Foods",
        title: "Price list follow-up",
        body: "Called Ali at Karachi Foods; wants updated wholesale price list on Friday.",
        category: "pricing",
      },
    });
    expect(created.result?.isError).not.toBe(true);
    const createdNote = created.result?.structuredContent?.note as { id: string; accountName: string };
    expect(createdNote.accountName).toBe("Karachi Foods");
    const noteId = createdNote.id;

    const listed = await callMcp(3, "tools/call", {
      name: "list_notes",
      arguments: { category: "pricing" },
    });
    const notes = listed.result?.structuredContent?.notes as Array<{ id: string }>;
    expect(notes.some((n) => n.id === noteId)).toBe(true);

    const fetched = await callMcp(4, "tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    expect(fetched.result?.isError).not.toBe(true);
    expect(fetched.result?.content?.[0]?.text).toContain("Karachi Foods");

    const deleted = await callMcp(5, "tools/call", {
      name: "delete_note",
      arguments: { id: noteId },
    });
    expect(deleted.result?.structuredContent?.deleted).toBe(true);

    const afterDelete = await callMcp(6, "tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    expect(afterDelete.result?.isError).toBe(true);
    expect(afterDelete.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns recoverable error when deleting a missing note", async () => {
    const res = await callMcp(7, "tools/call", {
      name: "delete_note",
      arguments: { id: "nonexistent-id" },
    });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain("list_notes");
  });
});
