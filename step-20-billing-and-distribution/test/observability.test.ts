import { describe, expect, it, vi } from "vitest";
import { SELF } from "cloudflare:test";
import { buildHealthPayload, withSpan } from "../src/observability";

describe("Step 17 Observability & Health", () => {
  it("exposes GET /health with observability enabled", async () => {
    const res = await SELF.fetch("http://localhost/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      service: string;
      status: string;
      checks: { observability: string; structuredLogging: boolean };
    };
    expect(body.service).toBe("learn-mcp-step-18");
    expect(body.status).toBe("ok");
    expect(body.checks.observability).toBe("enabled");
    expect(body.checks.structuredLogging).toBe(true);
  });

  it("exposes GET / with step-17 metadata", async () => {
    const res = await SELF.fetch("http://localhost/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; healthEndpoint: string };
    expect(body.name).toBe("learn-mcp-step-18");
    expect(body.healthEndpoint).toBe("/health");
  });

  it("withSpan emits structured JSON without secrets", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const value = await withSpan(
        "db",
        "test_query",
        { orgId: "org_123", userId: "user_456" },
        async () => 42
      );
      expect(value).toBe(42);
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(logged.event).toBe("span");
      expect(logged.target).toBe("db");
      expect(logged.name).toBe("test_query");
      expect(logged.orgId).toBe("org_123");
      expect(logged.userId).toBe("user_456");
      expect(logged.status).toBe("ok");
      expect(typeof logged.durationMs).toBe("number");
    } finally {
      spy.mockRestore();
    }
  });

  it("withSpan logs errorType on failure and rethrows", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        withSpan("queue", "failing_batch", { orgId: "org_123", userId: "user_456" }, async () => {
          throw new TypeError("boom");
        })
      ).rejects.toThrow("boom");
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(logged.status).toBe("error");
      expect(logged.errorType).toBe("TypeError");
    } finally {
      spy.mockRestore();
    }
  });

  it("buildHealthPayload returns valid shape", () => {
    const payload = buildHealthPayload("learn-mcp-step-18");
    expect(payload.service).toBe("learn-mcp-step-18");
    expect(payload.status).toBe("ok");
  });
});
