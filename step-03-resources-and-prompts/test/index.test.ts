/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function callMcp(id: number, method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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

describe("learn-mcp-step-03 resources and prompts", () => {
  it("lists note://{id} resource template, creates a note, lists & reads it as a resource, and gets summarize_notes prompt", async () => {
    const templatesRes = await callMcp(1, "resources/templates/list", {});
    const templates = (templatesRes.result?.resourceTemplates as Array<{ uriTemplate: string }>) ?? [];
    expect(templates.some((t) => t.uriTemplate === "note://{id}")).toBe(true);

    const created = await callMcp(2, "tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Lahore Distributors",
        title: "Q4 Restock",
        body: "Requested 200 cartons of cooking oil by Monday.",
        category: "sales",
      },
    });
    const noteId = (created.result?.structuredContent as { note: { id: string } }).note.id;

    const listed = await callMcp(3, "resources/list", {});
    const resources = (listed.result?.resources as Array<{ uri: string }>) ?? [];
    expect(resources.some((r) => r.uri === `note://${noteId}`)).toBe(true);

    const readRes = await callMcp(4, "resources/read", { uri: `note://${noteId}` });
    const contents = (readRes.result?.contents as Array<{ uri: string; text: string }>) ?? [];
    expect(contents[0]?.text).toContain("Lahore Distributors");

    const promptRes = await callMcp(5, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "sales" },
    });
    const messages = (promptRes.result?.messages as Array<{ content: { text: string } }>) ?? [];
    expect(messages[0]?.content.text).toContain("sales");
  });
});
