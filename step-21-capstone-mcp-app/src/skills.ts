import {
  SkillsExtension,
  skillEntry,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import { ensureInventorySeeded } from "./db";
import type { TenantContext } from "./tenant";
import { routeTenant } from "./tenant-router";

export const WEEKLY_REORDER_SKILL_MD = `---
name: weekly-reorder-review
description: Run a weekly stockroom reorder check using inventory levels, supplier lead times, and the company's reorder playbook.
---

# Weekly Reorder Review Playbook

1. **Inspect KPIs & low-stock alerts:** Call \`get_inventory_kpis\` to see total stock value, low-stock SKU count, open POs, and any active PO draft.
2. **List low-stock items:** Call \`list_inventory\` with \`low_stock_only: true\` to render the \`StockTable\` widget.
3. **Check company reorder rules:** Read the \`inv-playbook\` skill (or call \`get_reorder_playbook\` if the client does not support Skills over MCP).
4. **Propose or create POs:** Use \`open_reorder_form\` for interactive reordering, or \`add_to_po_draft\` / \`create_purchase_order\` when the user specifies quantities.
5. **Manager approval:** Purchase orders exceeding the company's approval threshold must be approved by a manager/admin via \`approve_purchase_order\`.
`;

export async function renderInventoryPlaybookMarkdown(env: Env, authCtx: TenantContext): Promise<string> {
  return routeTenant(env, authCtx, async (client) => {
    await ensureInventorySeeded(client, authCtx.orgId);
    const res = await client.query<{
      reorder_rule: string;
      approval_rule: string;
      monthly_budget_usd: string;
    }>(`SELECT reorder_rule, approval_rule, monthly_budget_usd::text FROM inv_playbook WHERE org_id = $1`, [
      authCtx.orgId,
    ]);
    const row = res.rows[0] ?? {
      reorder_rule: "Reorder when stock_on_hand <= reorder_point.",
      approval_rule: "Manager/admin approval required above $500.",
      monthly_budget_usd: "15000.00",
    };
    return `---
name: inv-playbook
description: Per-company inventory reorder and purchasing approval playbook for ${authCtx.orgName}.
---

# ${authCtx.orgName} — Inventory Playbook

- **Reorder Rule:** ${row.reorder_rule}
- **Approval Rule:** ${row.approval_rule}
- **Monthly Purchasing Budget:** $${row.monthly_budget_usd}
`;
  });
}

export function createInventorySkillsExtension(env: Env, authCtx: TenantContext): SkillsExtension {
  async function buildSkillMap(): Promise<Map<string, { entry: Skill; files: Record<string, string> }>> {
    const playbookMd = await renderInventoryPlaybookMarkdown(env, authCtx);
    const sharedFiles = { "SKILL.md": WEEKLY_REORDER_SKILL_MD };
    const playbookFiles = { "SKILL.md": playbookMd };
    const sharedEntry = await skillEntry("weekly-reorder-review", sharedFiles);
    const playbookEntry = await skillEntry("inv-playbook", playbookFiles);
    return new Map([
      [sharedEntry.uri, { entry: sharedEntry, files: sharedFiles }],
      [playbookEntry.uri, { entry: playbookEntry, files: playbookFiles }],
    ]);
  }

  const source: SkillSource = {
    async list() {
      const map = await buildSkillMap();
      return { skills: Array.from(map.values()).map((v) => v.entry) };
    },
    async get(uri: string) {
      const map = await buildSkillMap();
      return map.get(uri)?.entry;
    },
    async read(uri: string): Promise<SkillReadResult | undefined> {
      const map = await buildSkillMap();
      for (const item of map.values()) {
        if (uri === item.entry.uri) {
          return { text: item.files["SKILL.md"], mimeType: "text/markdown" };
        }
      }
      return undefined;
    },
  };

  return new SkillsExtension({
    source,
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
}
