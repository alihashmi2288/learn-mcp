/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: {
    tools?: Array<{ name: string; description?: string }>;
    content?: Array<{ type: string; text?: string }>;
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

  // Parse SSE response if Streamable HTTP returns text/event-stream
  const raw = await response.text();
  const dataLine = raw
    .split("\n")
    .find((line: string) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`Unexpected SSE payload: ${raw}`);
  }
  return JSON.parse(dataLine.slice(6)) as JsonRpcResponse;
}

describe("learn-mcp-step-01 MCP server", () => {
  it("lists greet and get_time tools", async () => {
    const res = await callMcp(1, "tools/list", {});
    const toolNames = res.result?.tools?.map((t) => t.name) ?? [];
    expect(toolNames).toContain("greet");
    expect(toolNames).toContain("get_time");
  });

  it("handles 20 concurrent greet calls without leaking state between requests", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User-${i + 1}-${crypto.randomUUID().slice(0, 6)}`);

    const responses = await Promise.all(
      names.map((name, index) =>
        callMcp(index + 100, "tools/call", {
          name: "greet",
          arguments: { name },
        })
      )
    );

    responses.forEach((res, index) => {
      const expectedName = names[index];
      const text = res.result?.content?.[0]?.text ?? "";
      expect(res.result?.isError).not.toBe(true);
      expect(text).toContain(expectedName);
    });
  });

  it("returns current time for valid IANA timezone and recoverable error for invalid timezone", async () => {
    const validRes = await callMcp(2, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(validRes.result?.isError).not.toBe(true);
    expect(validRes.result?.content?.[0]?.text).toContain("Asia/Karachi");

    const invalidRes = await callMcp(3, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus" },
    });
    expect(invalidRes.result?.isError).toBe(true);
    expect(invalidRes.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
  });
});
