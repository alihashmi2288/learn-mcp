/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { beforeAll, describe, expect, it } from "vitest";
import { callMcp, callTool, initAuthSchema, seedTestOrgs } from "./helpers";

const ORG = `org-tools-${Date.now()}`;
const ADMIN = `u-tools-admin-${Date.now()}`;
const STAFF = `u-tools-staff-${Date.now()}`;

beforeAll(async () => {
  await initAuthSchema();
  await seedTestOrgs([
    {
      orgId: ORG,
      orgName: "Tools Test Distributors",
      slug: `tools-dist-${Date.now()}`,
      users: [
        { userId: ADMIN, name: "Tools Admin", email: `admin-${Date.now()}@tools.test`, role: "admin" },
        { userId: STAFF, name: "Tools Staff", email: `staff-${Date.now()}@tools.test`, role: "member" },
      ],
    },
  ]);
});

describe("Step 21 Capstone — Per-Tool Coverage (All 14 Tools, Validation & State Machine)", () => {
  it("registers all 14 tools with proper widget metadata and zero tenant-ID input fields", async () => {
    const res = await callMcp(STAFF, ORG, "tools/list", {});
    const tools = (res.result as {
      tools: Array<{
        name: string;
        inputSchema?: { properties?: Record<string, unknown> };
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        _meta?: { ui?: { resourceUri?: string } };
      }>;
    }).tools;

    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_to_po_draft",
      "approve_purchase_order",
      "cancel_purchase_order",
      "clear_po_draft",
      "create_purchase_order",
      "get_inventory_kpis",
      "get_reorder_playbook",
      "list_inventory",
      "list_purchase_orders",
      "list_suppliers",
      "open_reorder_form",
      "receive_purchase_order",
      "record_stock_movement",
      "view_po_draft",
    ]);

    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      expect(props).not.toContain("orgId");
      expect(props).not.toContain("org_id");
      expect(props).not.toContain("companyId");
      expect(props).not.toContain("company_id");
      expect(props).not.toContain("userId");
      expect(props).not.toContain("user_id");
    }

    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.list_inventory._meta?.ui?.resourceUri).toBe("ui://stockroom-inv/stock-table.html");
    expect(byName.open_reorder_form._meta?.ui?.resourceUri).toBe("ui://stockroom-inv/reorder-form.html");
    expect(byName.create_purchase_order._meta?.ui?.resourceUri).toBe("ui://stockroom-inv/po-card.html");
    expect(byName.list_purchase_orders._meta?.ui?.resourceUri).toBe("ui://stockroom-inv/po-card.html");
    expect(byName.get_inventory_kpis._meta?.ui?.resourceUri).toBe("ui://stockroom-inv/inventory-kpi.html");
    expect(byName.cancel_purchase_order.annotations?.destructiveHint).toBe(true);
    expect(byName.list_inventory.annotations?.readOnlyHint).toBe(true);
  });

  it("list_inventory supports full catalog, low_stock_only, and case-insensitive category filters", async () => {
    const all = await callTool(STAFF, ORG, "list_inventory", {});
    expect(all.isError).toBeFalsy();
    const allItems = (all.structuredContent?.items ?? []) as Array<{
      product_id: string;
      category: string;
      stock_on_hand: number;
      reorder_point: number;
      low_stock: boolean;
    }>;
    expect(allItems.length).toBeGreaterThanOrEqual(5);

    const lowOnly = await callTool(STAFF, ORG, "list_inventory", { low_stock_only: true });
    const lowItems = (lowOnly.structuredContent?.items ?? []) as Array<{
      stock_on_hand: number;
      reorder_point: number;
      low_stock: boolean;
    }>;
    expect(lowItems.length).toBeGreaterThan(0);
    expect(lowItems.every((i) => i.stock_on_hand <= i.reorder_point && i.low_stock)).toBe(true);

    const grains = await callTool(STAFF, ORG, "list_inventory", { category: "grains" });
    const grainItems = (grains.structuredContent?.items ?? []) as Array<{ category: string }>;
    expect(grainItems.length).toBeGreaterThan(0);
    expect(grainItems.every((i) => i.category.toLowerCase() === "grains")).toBe(true);

    const empty = await callTool(STAFF, ORG, "list_inventory", { category: "NonExistentCategory" });
    expect(((empty.structuredContent?.items ?? []) as unknown[]).length).toBe(0);
  });

  it("record_stock_movement handles restock, outbound deduction, unknown SKU, over-deduction, and zero delta", async () => {
    const before = await callTool(STAFF, ORG, "list_inventory", {});
    const inv1 = ((before.structuredContent?.items ?? []) as Array<{ product_id: string; stock_on_hand: number }>)
      .find((i) => i.product_id === "inv-1")!;
    expect(inv1).toBeDefined();

    const plus = await callTool(STAFF, ORG, "record_stock_movement", {
      product_id: "inv-1",
      delta_qty: 10,
      reason: "Manual restock audit",
    });
    expect(plus.isError).toBeFalsy();
    expect(plus.structuredContent?.stock_on_hand).toBe(inv1.stock_on_hand + 10);

    const minus = await callTool(STAFF, ORG, "record_stock_movement", {
      product_id: "inv-1",
      delta_qty: -4,
      reason: "Damaged units write-off",
    });
    expect(minus.isError).toBeFalsy();
    expect(minus.structuredContent?.stock_on_hand).toBe(inv1.stock_on_hand + 6);

    const unknown = await callTool(STAFF, ORG, "record_stock_movement", {
      product_id: "inv-does-not-exist",
      delta_qty: 5,
      reason: "Invalid SKU check",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.content?.[0]?.text).toContain("not found");

    const overDeduct = await callTool(STAFF, ORG, "record_stock_movement", {
      product_id: "inv-1",
      delta_qty: -99999,
      reason: "Should fail negative stock",
    });
    expect(overDeduct.isError).toBe(true);
    expect(overDeduct.content?.[0]?.text).toContain("Insufficient stock");

    const zeroDelta = await callTool(STAFF, ORG, "record_stock_movement", {
      product_id: "inv-1",
      delta_qty: 0,
      reason: "Zero delta rejected",
    });
    expect(Boolean(zeroDelta.isError || zeroDelta.rpcError)).toBe(true);
  });

  it("list_suppliers frames untrusted terms_summary and open_reorder_form returns suppliers + SKUs", async () => {
    const sup = await callTool(STAFF, ORG, "list_suppliers", {});
    expect(sup.isError).toBeFalsy();
    const suppliers = (sup.structuredContent?.suppliers ?? []) as Array<{ supplier_id: string; name: string }>;
    expect(suppliers.length).toBeGreaterThanOrEqual(3);
    expect(sup.content?.[0]?.text).toContain("[UNTRUSTED_DATA:supplier_terms]");
    expect(sup.content?.[0]?.text).toContain("[/UNTRUSTED_DATA:supplier_terms]");

    const form = await callTool(STAFF, ORG, "open_reorder_form", {});
    expect(form.isError).toBeFalsy();
    expect(((form.structuredContent?.suppliers ?? []) as unknown[]).length).toBeGreaterThanOrEqual(3);
    expect(((form.structuredContent?.products ?? []) as unknown[]).length).toBeGreaterThanOrEqual(5);
  });

  it("create_purchase_order, list_purchase_orders, approve_purchase_order, and receive_purchase_order enforce state machine & idempotency", async () => {
    const badSupplier = await callTool(STAFF, ORG, "create_purchase_order", {
      supplier_id: "sup-unknown",
      items: [{ product_id: "inv-1", quantity: 5 }],
    });
    expect(badSupplier.isError).toBe(true);
    expect(badSupplier.content?.[0]?.text).toContain("Supplier 'sup-unknown' not found");

    const badProduct = await callTool(STAFF, ORG, "create_purchase_order", {
      supplier_id: "sup-1",
      items: [{ product_id: "inv-unknown", quantity: 5 }],
    });
    expect(badProduct.isError).toBe(true);
    expect(badProduct.content?.[0]?.text).toContain("Product 'inv-unknown' not found");

    const emptyItems = await callTool(STAFF, ORG, "create_purchase_order", {
      supplier_id: "sup-1",
      items: [],
    });
    expect(Boolean(emptyItems.isError || emptyItems.rpcError)).toBe(true);

    const created = await callTool(STAFF, ORG, "create_purchase_order", {
      supplier_id: "sup-1",
      notes: "State machine test PO",
      items: [{ product_id: "inv-2", quantity: 12 }],
    });
    expect(created.isError).toBeFalsy();
    const poId = String(created.structuredContent?.po_id);
    expect(poId.startsWith("PO-")).toBe(true);
    expect(created.structuredContent?.status).toBe("pending_approval");

    const pendingList = await callTool(STAFF, ORG, "list_purchase_orders", { status: "pending_approval" });
    const pendingPos = (pendingList.structuredContent?.purchase_orders ?? []) as Array<{ po_id: string }>;
    expect(pendingPos.some((p) => p.po_id === poId)).toBe(true);

    // Receiving before approval must be refused
    const earlyReceive = await callTool(STAFF, ORG, "receive_purchase_order", { po_id: poId });
    expect(earlyReceive.isError).toBe(true);
    expect(earlyReceive.content?.[0]?.text).toContain("must be in 'approved' status");

    // Admin approves
    const approved = await callTool(ADMIN, ORG, "approve_purchase_order", { po_id: poId });
    expect(approved.isError).toBeFalsy();
    expect(approved.structuredContent?.status).toBe("approved");

    // Re-approving an already approved PO must fail
    const duplicateApprove = await callTool(ADMIN, ORG, "approve_purchase_order", { po_id: poId });
    expect(duplicateApprove.isError).toBe(true);

    // Check stock before receive
    const beforeRecv = await callTool(STAFF, ORG, "list_inventory", {});
    const inv2Before = ((beforeRecv.structuredContent?.items ?? []) as Array<{ product_id: string; stock_on_hand: number }>)
      .find((i) => i.product_id === "inv-2")!.stock_on_hand;

    // Receive once -> increments stock by 12
    const received = await callTool(STAFF, ORG, "receive_purchase_order", { po_id: poId });
    expect(received.isError).toBeFalsy();
    expect(received.structuredContent?.status).toBe("received");

    // Duplicate receive -> refused, stock NOT double-counted
    const duplicateRecv = await callTool(STAFF, ORG, "receive_purchase_order", { po_id: poId });
    expect(duplicateRecv.isError).toBe(true);

    const afterRecv = await callTool(STAFF, ORG, "list_inventory", {});
    const inv2After = ((afterRecv.structuredContent?.items ?? []) as Array<{ product_id: string; stock_on_hand: number }>)
      .find((i) => i.product_id === "inv-2")!.stock_on_hand;
    expect(inv2After).toBe(inv2Before + 12);

    const receivedList = await callTool(STAFF, ORG, "list_purchase_orders", { status: "received" });
    const receivedPos = (receivedList.structuredContent?.purchase_orders ?? []) as Array<{ po_id: string }>;
    expect(receivedPos.some((p) => p.po_id === poId)).toBe(true);
  });

  it("add_to_po_draft, view_po_draft, clear_po_draft, get_inventory_kpis, and get_reorder_playbook work end to end", async () => {
    const emptyClear = await callTool(STAFF, ORG, "clear_po_draft", {});
    expect(emptyClear.structuredContent?.cleared).toBe(false);

    const kpiBefore = await callTool(STAFF, ORG, "get_inventory_kpis", {});
    expect(kpiBefore.isError).toBeFalsy();
    expect(kpiBefore.structuredContent?.draft_po).toBeNull();
    expect(Number(kpiBefore.structuredContent?.total_skus)).toBeGreaterThanOrEqual(5);

    const turn1 = await callTool(STAFF, ORG, "add_to_po_draft", {
      supplier_id: "sup-1",
      notes: "Urgent Monday delivery",
      items: [{ product_id: "inv-1", quantity: 10 }],
    });
    expect(turn1.isError).toBeFalsy();

    // Multi-turn accumulation merges duplicate SKU quantity and adds second SKU
    await callTool(STAFF, ORG, "add_to_po_draft", {
      items: [
        { product_id: "inv-1", quantity: 5 },
        { product_id: "inv-3", quantity: 8 },
      ],
    });

    const viewed = await callTool(STAFF, ORG, "view_po_draft", {});
    const draft = viewed.structuredContent?.draft as {
      supplier_id: string;
      notes: string;
      items: Array<{ product_id: string; quantity: number }>;
    };
    expect(draft.supplier_id).toBe("sup-1");
    expect(draft.notes).toBe("Urgent Monday delivery");
    expect(draft.items.find((i) => i.product_id === "inv-1")?.quantity).toBe(15);
    expect(draft.items.find((i) => i.product_id === "inv-3")?.quantity).toBe(8);

    const kpiWithDraft = await callTool(STAFF, ORG, "get_inventory_kpis", {});
    const draftKpi = kpiWithDraft.structuredContent?.draft_po as { item_count: number; supplier_id: string };
    expect(draftKpi.item_count).toBe(2);
    expect(draftKpi.supplier_id).toBe("sup-1");

    const cleared = await callTool(STAFF, ORG, "clear_po_draft", {});
    expect(cleared.structuredContent?.cleared).toBe(true);

    const afterClear = await callTool(STAFF, ORG, "view_po_draft", {});
    expect(afterClear.structuredContent?.draft).toBeNull();

    const playbook = await callTool(STAFF, ORG, "get_reorder_playbook", {});
    expect(playbook.isError).toBeFalsy();
    expect(playbook.content?.[0]?.text).toContain("Tools Test Distributors");
    expect(playbook.content?.[0]?.text).toContain("Inventory Playbook");
    expect(playbook.content?.[0]?.text).toContain("Reorder Rule:");
    expect(playbook.content?.[0]?.text).toContain("Approval Rule:");
  });
});
