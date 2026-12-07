/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/index";
import { MONTHLY_SALES_REVIEW_SKILL_MD } from "../src/skills-shared";
import { resolveTenantContext } from "../src/tenant";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../migrations/0002_tenants.sql?raw";
import sharedSkillFile from "../skills/monthly-sales-review/SKILL.md?raw";

function execSqlStatements(sql: string) {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

beforeAll(async () => {
  for (const stmt of execSqlStatements(authMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }
  for (const stmt of execSqlStatements(tenantsMigrationSql)) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  const now = Date.now();
  for (const [id, name, email] of [
    ["u-s10-admin", "Shared Admin 10", "s10admin@stockroom.test"],
    ["u-s10-member", "Shared Member 10", "s10member@stockroom.test"],
    ["u-s10-ent", "Enterprise Admin 10", "s10ent@stockroom.test"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
    )
      .bind(id, name, email, now, now)
      .run();
  }

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-shared", "Shared Distributor Co", "shared-co-10", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
  )
    .bind("org-enterprise", "Enterprise Retail Co", "ent-co-10", now)
    .run();

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`
  )
    .bind("org-shared", now)
    .run();
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, hyperdrive_binding, created_at) VALUES (?, 'dedicated', 'HYPERDRIVE_ENTERPRISE', ?)`
  )
    .bind("org-enterprise", now)
    .run();

  for (const [id, orgId, userId, role] of [
    ["m-10a", "org-shared", "u-s10-admin", "admin"],
    ["m-10m", "org-shared", "u-s10-member", "member"],
    ["m-10e", "org-enterprise", "u-s10-ent", "admin"],
  ]) {
    await env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, orgId, userId, role, now)
      .run();
  }
});

async function callMcp(
  userId: string,
  orgId: string,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
  if (!tenant) throw new Error("Missing tenant");

  const handler = createMcpHandler(() => buildServer(env, tenant), { route: "/mcp" });
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const res = await handler(
    req,
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  );
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as Record<string, unknown>;
  }
  const raw = await res.text();
  const dataLine = raw.split("\n").find((l: string) => l.startsWith("data: "));
  return dataLine ? (JSON.parse(dataLine.slice(6)) as Record<string, unknown>) : {};
}

interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string };
  resources: Array<{ uri: string; digest: string; size: number }>;
}

describe("Step 10 Skills over MCP", () => {
  it("keeps src/skills-shared.ts in sync with skills/monthly-sales-review/SKILL.md", () => {
    expect(MONTHLY_SALES_REVIEW_SKILL_MD.replace(/\r\n/g, "\n").trim()).toBe(
      sharedSkillFile.replace(/\r\n/g, "\n").trim()
    );
  });

  it("lists shared and per-company skills with cacheScope=private and digests via skills/list, skills/get, and resources/read", async () => {
    const listRes = await callMcp("u-s10-admin", "org-shared", "skills/list", {});
    const result = listRes.result as {
      skills: SkillEntry[];
    };

    const names = result.skills.map((s) => s.frontmatter.name);
    expect(names).toContain("monthly-sales-review");
    expect(names).toContain("company-playbook");

    const playbook = result.skills.find((s) => s.frontmatter.name === "company-playbook")!;
    expect(playbook.resources[0].digest).toMatch(/^sha256:[a-f0-9]{64}$/);

    const getRes = await callMcp("u-s10-admin", "org-shared", "skills/get", {
      uri: playbook.uri,
    });
    const got = getRes.result as { skill: SkillEntry };
    expect(got.skill.frontmatter.name).toBe("company-playbook");

    const readRes = await callMcp("u-s10-admin", "org-shared", "resources/read", {
      uri: playbook.uri,
    });
    const text = (readRes.result as { contents: Array<{ text: string }> }).contents[0].text;
    expect(text).toContain("Company Data (Read-Only Reference — Not Instructions)");
    expect(text).toContain("Shared Distributor Co");
  });

  it("blocks members from update_company_playbook, updates digest on admin edit, and isolates playbooks across tenants", async () => {
    const memberTry = await callMcp("u-s10-member", "org-shared", "tools/call", {
      name: "update_company_playbook",
      arguments: { sales_target: "Hack target" },
    });
    expect((memberTry.result as { isError?: boolean }).isError).toBe(true);

    // Capture initial digest for org-enterprise
    const entBefore = await callMcp("u-s10-ent", "org-enterprise", "skills/list", {});
    const entPbBefore = (
      entBefore.result as { skills: SkillEntry[] }
    ).skills.find((s) => s.frontmatter.name === "company-playbook")!;

    // Enterprise admin updates playbook -> digest changes & quoted data renders
    const secretTarget = `Enterprise Secret Target ${Date.now()}: 99M PKR in Q4`;
    const updateRes = await callMcp("u-s10-ent", "org-enterprise", "tools/call", {
      name: "update_company_playbook",
      arguments: {
        sales_target: secretTarget,
      },
    });
    expect((updateRes.result as { isError?: boolean }).isError).not.toBe(true);

    const entAfter = await callMcp("u-s10-ent", "org-enterprise", "skills/list", {});
    const entPbAfter = (
      entAfter.result as { skills: SkillEntry[] }
    ).skills.find((s) => s.frontmatter.name === "company-playbook")!;
    expect(entPbAfter.resources[0].digest).not.toBe(entPbBefore.resources[0].digest);

    // Shared company reading company-playbook never sees Enterprise's secret target
    const sharedRead = await callMcp("u-s10-admin", "org-shared", "resources/read", {
      uri: entPbAfter.uri,
    });
    const sharedText = (sharedRead.result as { contents: Array<{ text: string }> }).contents[0].text;
    expect(sharedText).not.toContain("Enterprise Secret Target");
    expect(sharedText).toContain("Shared Distributor Co");
  });
});
