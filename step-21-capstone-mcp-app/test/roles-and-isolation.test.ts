/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveTenantContext } from "../src/tenant";
import { callMcp, callTool, initAuthSchema, seedTestOrgs } from "./helpers";

const TS = Date.now();
const ORG_A = `org-role-a-${TS}`;
const ORG_B = `org-role-b-${TS}`;
const OWNER_A = `u-owner-a-${TS}`;
const ADMIN_A = `u-admin-a-${TS}`;
const STAFF_A = `u-staff-a-${TS}`;
const ADMIN_B = `u-admin-b-${TS}`;
const OUTSIDER = `u-outsider-${TS}`;

beforeAll(async () => {
  await initAuthSchema();
  await seedTestOrgs([
    {
      orgId: ORG_A,
      orgName: "Alpha Wholesale",
      slug: `alpha-wh-${TS}`,
      users: [
        { userId: OWNER_A, name: "Owner A", email: `owner-a-${TS}@role.test`, role: "owner" },
        { userId: ADMIN_A, name: "Admin A", email: `admin-a-${TS}@role.test`, role: "admin" },
        { userId: STAFF_A, name: "Staff A", email: `staff-a-${TS}@role.test`, role: "member" },
      ],
    },
    {
      orgId: ORG_B,
      orgName: "Beta Mart",
      slug: `beta-mart-${TS}`,
      users: [{ userId: ADMIN_B, name: "Admin B", email: `admin-b-${TS}@role.test`, role: "admin" }],
    },
  ]);

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind(OUTSIDER, "Outsider", `outsider-${TS}@role.test`, TS, TS)
    .run();
});

describe("Step 21 Capstone — Per-Role RBAC & Cross-Tenant Isolation", () => {
  it("rejects unauthenticated and invalid-token /mcp requests with 401 WWW-Authenticate", async () => {
    const unauth = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("oauth-protected-resource");

    const badBearer = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer not-a-real-opaque-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(badBearer.status).toBe(401);
  });

  it("resolveTenantContext rejects non-members, cross-org claims, and immediately reflects role demotion", async () => {
    expect(await resolveTenantContext(env.AUTH_DB, OUTSIDER)).toBeNull();
    expect(await resolveTenantContext(env.AUTH_DB, ADMIN_B, ORG_A)).toBeNull();

    const adminCtx = await resolveTenantContext(env.AUTH_DB, ADMIN_A, ORG_A);
    expect(adminCtx?.role).toBe("admin");

    const ownerCtx = await resolveTenantContext(env.AUTH_DB, OWNER_A, ORG_A);
    expect(ownerCtx?.role).toBe("owner");

    // Simulate runtime demotion of ADMIN_A -> member and verify immediate effect
    await env.AUTH_DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`)
      .bind(ADMIN_A, ORG_A)
      .run();
    try {
      const demoted = await resolveTenantContext(env.AUTH_DB, ADMIN_A, ORG_A);
      expect(demoted?.role).toBe("member");
    } finally {
      await env.AUTH_DB.prepare(`UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?`)
        .bind(ADMIN_A, ORG_A)
        .run();
    }
  });

  it("enforces member vs admin vs owner permissions across approval and cancellation tools", async () => {
    const po1Res = await callTool(STAFF_A, ORG_A, "create_purchase_order", {
      supplier_id: "sup-1",
      notes: "Owner approval test",
      items: [{ product_id: "inv-1", quantity: 5 }],
    });
    const po1Id = String(po1Res.structuredContent?.po_id);

    // Staff (member) is refused on approve_purchase_order and cancel_purchase_order
    const staffApprove = await callTool(STAFF_A, ORG_A, "approve_purchase_order", { po_id: po1Id });
    expect(staffApprove.isError).toBe(true);
    expect(staffApprove.content?.[0]?.text).toContain("Refused: Forbidden");

    const staffCancel = await callTool(STAFF_A, ORG_A, "cancel_purchase_order", { po_id: po1Id });
    expect(staffCancel.isError).toBe(true);
    expect(staffCancel.content?.[0]?.text).toContain("Refused: Forbidden");

    // Owner is allowed to approve
    const ownerApprove = await callTool(OWNER_A, ORG_A, "approve_purchase_order", { po_id: po1Id });
    expect(ownerApprove.isError).toBeFalsy();
    expect(ownerApprove.structuredContent?.status).toBe("approved");

    // Admin is allowed to approve a second PO
    const po2Res = await callTool(STAFF_A, ORG_A, "create_purchase_order", {
      supplier_id: "sup-2",
      notes: "Admin approval test",
      items: [{ product_id: "inv-5", quantity: 10 }],
    });
    const po2Id = String(po2Res.structuredContent?.po_id);
    const adminApprove = await callTool(ADMIN_A, ORG_A, "approve_purchase_order", { po_id: po2Id });
    expect(adminApprove.isError).toBeFalsy();
    expect(adminApprove.structuredContent?.status).toBe("approved");

    // Owner is allowed to cancel an approved PO via 2-step confirmation
    const challenge = await callTool(OWNER_A, ORG_A, "cancel_purchase_order", { po_id: po1Id });
    expect(challenge.structuredContent?.confirmation_required).toBe(true);
    const token = String(challenge.structuredContent?.confirmation_token);

    const ownerCancel = await callTool(OWNER_A, ORG_A, "cancel_purchase_order", {
      po_id: po1Id,
      confirm_text: "CANCEL",
      confirmation_token: token,
    });
    expect(ownerCancel.isError).toBeFalsy();
    expect(ownerCancel.structuredContent?.status).toBe("cancelled");
  });

  it("blocks cross-tenant PO approval, receipt, cancellation, drafts, and resources between Company A and Company B", async () => {
    const poARes = await callTool(STAFF_A, ORG_A, "create_purchase_order", {
      supplier_id: "sup-1",
      notes: "Secret Company A PO",
      items: [{ product_id: "inv-1", quantity: 7 }],
    });
    const poAId = String(poARes.structuredContent?.po_id);

    // Company B admin cannot see, approve, receive, or cancel Company A's PO
    const listB = await callTool(ADMIN_B, ORG_B, "list_purchase_orders", {});
    const posB = (listB.structuredContent?.purchase_orders ?? []) as Array<{ po_id: string }>;
    expect(posB.some((p) => p.po_id === poAId)).toBe(false);

    const approveCross = await callTool(ADMIN_B, ORG_B, "approve_purchase_order", { po_id: poAId });
    expect(approveCross.isError).toBe(true);

    const receiveCross = await callTool(ADMIN_B, ORG_B, "receive_purchase_order", { po_id: poAId });
    expect(receiveCross.isError).toBe(true);

    const challengeB = await callTool(ADMIN_B, ORG_B, "cancel_purchase_order", { po_id: poAId });
    const tokenB = String(challengeB.structuredContent?.confirmation_token);
    const cancelCross = await callTool(ADMIN_B, ORG_B, "cancel_purchase_order", {
      po_id: poAId,
      confirm_text: "CANCEL",
      confirmation_token: tokenB,
    });
    expect(cancelCross.isError).toBe(true);
    expect(cancelCross.content?.[0]?.text).toContain("cannot be cancelled");

    // Draft isolation across companies and across users inside the same company
    await callTool(STAFF_A, ORG_A, "add_to_po_draft", {
      supplier_id: "sup-1",
      notes: "Staff A private draft",
      items: [{ product_id: "inv-1", quantity: 3 }],
    });
    const draftAdminA = await callTool(ADMIN_A, ORG_A, "view_po_draft", {});
    expect(draftAdminA.structuredContent?.draft).toBeNull();
    const draftAdminB = await callTool(ADMIN_B, ORG_B, "view_po_draft", {});
    expect(draftAdminB.structuredContent?.draft).toBeNull();

    // Reference resources return tenant-scoped JSON
    const catB = await callMcp(ADMIN_B, ORG_B, "resources/read", { uri: "inventory://catalog" });
    const catBText = (catB.result as { contents: Array<{ text: string }> }).contents[0].text;
    expect(JSON.parse(catBText).length).toBeGreaterThanOrEqual(5);
  });
});
