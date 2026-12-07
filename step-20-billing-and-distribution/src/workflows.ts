import { WorkflowEntrypoint, WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { ensureOrgSeeded } from "./db";
import { resolveTenantContext, type TenantContext, type TenantEnvelope } from "./tenant";
import { routeTenant } from "./tenant-router";

export type SalesReportWorkflowParams = TenantEnvelope<{ year: number; months?: number }>;

export interface LargeReportConfirmPayload {
  confirmed: boolean;
  userId: string;
}

export interface ApprovalEventPayload {
  approverUserId: string;
}

export interface SalesReportSummary {
  year: number;
  total_orders: number;
  total_revenue: string;
  by_month: Array<{ month: string; revenue: string; orders: number }>;
  top_products: Array<{ product_id: string; product_name: string; revenue: string; units: number }>;
  top_customers: Array<{ customer_id: string; customer_name: string; spend: string; orders: number }>;
}

const REPORT_PAGE_SIZE = 100;

export async function fetchAndComputeYearReport(
  env: Env,
  tenantCtx: Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">,
  year: number
): Promise<SalesReportSummary> {
  return await routeTenant(env, tenantCtx, async (client) => {
    await ensureOrgSeeded(client, tenantCtx.orgId);

    const monthMap = new Map<string, { revenue: number; orderIds: Set<string> }>();
    const productMap = new Map<string, { name: string; revenue: number; units: number }>();
    const customerMap = new Map<string, { name: string; spend: number; orderIds: Set<string> }>();
    const allOrders = new Set<string>();
    let totalRevenue = 0;

    let lastOrderId = "";
    while (true) {
      const res = await client.query<{
        order_id: string;
        order_month: string;
        customer_id: string;
        customer_name: string;
        product_id: string;
        product_name: string;
        quantity: number;
        line_total: string;
      }>(
        `SELECT o.order_id,
                TO_CHAR(o.order_date, 'YYYY-MM') AS order_month,
                cu.customer_id,
                cu.name AS customer_name,
                p.product_id,
                p.name AS product_name,
                oi.quantity::int AS quantity,
                (oi.quantity * oi.unit_price)::text AS line_total
         FROM orders o
         JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
         WHERE o.org_id = $1
           AND EXTRACT(YEAR FROM o.order_date) = $2
           AND o.order_id > $3
         ORDER BY o.order_id ASC, oi.product_id ASC
         LIMIT $4`,
        [tenantCtx.orgId, year, lastOrderId, REPORT_PAGE_SIZE]
      );

      if (res.rows.length === 0) break;

      for (const row of res.rows) {
        const lineAmt = Number(row.line_total);
        totalRevenue += lineAmt;
        allOrders.add(row.order_id);

        const m = monthMap.get(row.order_month) ?? { revenue: 0, orderIds: new Set<string>() };
        m.revenue += lineAmt;
        m.orderIds.add(row.order_id);
        monthMap.set(row.order_month, m);

        const p = productMap.get(row.product_id) ?? { name: row.product_name, revenue: 0, units: 0 };
        p.revenue += lineAmt;
        p.units += row.quantity;
        productMap.set(row.product_id, p);

        const c = customerMap.get(row.customer_id) ?? {
          name: row.customer_name,
          spend: 0,
          orderIds: new Set<string>(),
        };
        c.spend += lineAmt;
        c.orderIds.add(row.order_id);
        customerMap.set(row.customer_id, c);

        lastOrderId = row.order_id;
      }

      if (res.rows.length < REPORT_PAGE_SIZE) break;
    }

    const by_month = Array.from(monthMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({
        month,
        revenue: v.revenue.toFixed(2),
        orders: v.orderIds.size,
      }));

    const top_products = Array.from(productMap.entries())
      .sort(([, a], [, b]) => b.revenue - a.revenue)
      .slice(0, 10)
      .map(([product_id, v]) => ({
        product_id,
        product_name: v.name,
        revenue: v.revenue.toFixed(2),
        units: v.units,
      }));

    const top_customers = Array.from(customerMap.entries())
      .sort(([, a], [, b]) => b.spend - a.spend)
      .slice(0, 10)
      .map(([customer_id, v]) => ({
        customer_id,
        customer_name: v.name,
        spend: v.spend.toFixed(2),
        orders: v.orderIds.size,
      }));

    return {
      year,
      total_orders: allOrders.size,
      total_revenue: totalRevenue.toFixed(2),
      by_month,
      top_products,
      top_customers,
    };
  });
}

async function resolveOrgRouting(
  env: Env,
  orgId: string
): Promise<Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">> {
  const row = await env.AUTH_DB.prepare(
    `SELECT tier, hyperdrive_binding AS hyperdriveBinding FROM tenants WHERE org_id = ? LIMIT 1`
  )
    .bind(orgId)
    .first<{ tier: "shared" | "dedicated"; hyperdriveBinding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE" }>();

  return {
    orgId,
    tier: row?.tier ?? "shared",
    hyperdriveBinding: row?.hyperdriveBinding ?? "HYPERDRIVE",
  };
}

export async function publishReportWithAuthorityCheck(
  env: Env,
  input: {
    orgId: string;
    starterUserId: string;
    approverUserId: string;
    runId: string;
  }
): Promise<{ published: boolean; refused_reason?: string }> {
  const { orgId, starterUserId, approverUserId, runId } = input;
  const [approverCtx, starterCtx] = await Promise.all([
    resolveTenantContext(env.AUTH_DB, approverUserId, orgId),
    resolveTenantContext(env.AUTH_DB, starterUserId, orgId),
  ]);

  let refusedReason: string | null = null;
  if (!approverCtx || (approverCtx.role !== "admin" && approverCtx.role !== "owner")) {
    refusedReason = "Approver is no longer an admin or owner of this company.";
  } else if (!starterCtx) {
    refusedReason = "Report starter is no longer an active member of this company.";
  }

  const orgRouting = await resolveOrgRouting(env, orgId);
  await routeTenant(env, orgRouting, async (client) => {
    if (!refusedReason) {
      const subRes = await client.query<{ status: string }>(
        `SELECT status FROM company_subscriptions WHERE org_id = $1`,
        [orgId]
      );
      if (subRes.rows[0]?.status === "canceled") {
        refusedReason = "Subscription canceled: report stopped at runtime plan check.";
      }
    }
    if (refusedReason) {
      await client.query(
        `UPDATE reports
         SET status = 'refused',
             current_step = 'refused',
             refused_reason = $3,
             updated_at = NOW()
         WHERE org_id = $1 AND run_id = $2`,
        [orgId, runId, refusedReason]
      );
    } else {
      await client.query(
        `UPDATE reports
         SET status = 'published',
             current_step = 'published',
             progress_percent = 100,
             approved_by = $3,
             updated_at = NOW()
         WHERE org_id = $1 AND run_id = $2`,
        [orgId, runId, approverUserId]
      );
    }
  });

  if (refusedReason) {
    return { published: false, refused_reason: refusedReason };
  }
  return { published: true };
}

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<Env, SalesReportWorkflowParams> {
  async run(event: WorkflowEvent<SalesReportWorkflowParams>, step: WorkflowStep) {
    const { orgId, userId, payload } = event.payload;
    const runId = event.instanceId;
    const months = payload.months ?? 12;

    const starterCtx = await step.do("verify-starter-membership", async () => {
      const ctx = await resolveTenantContext(this.env.AUTH_DB, userId, orgId);
      if (!ctx) {
        const orgRouting = await resolveOrgRouting(this.env, orgId);
        await routeTenant(this.env, orgRouting, async (client) => {
          await client.query(
            `UPDATE reports
             SET status = 'refused',
                 current_step = 'refused',
                 refused_reason = 'User is no longer an active member of this company.',
                 updated_at = NOW()
             WHERE org_id = $1 AND run_id = $2`,
            [orgId, runId]
          );
        });
        return null;
      }
      const stopped = await routeTenant(this.env, ctx, async (client) => {
        const subRes = await client.query<{ status: string }>(
          `SELECT status FROM company_subscriptions WHERE org_id = $1`,
          [orgId]
        );
        if (subRes.rows[0]?.status === "canceled") {
          await client.query(
            `UPDATE reports
             SET status = 'refused',
                 current_step = 'refused',
                 refused_reason = 'Subscription canceled: report stopped at runtime plan check.',
                 updated_at = NOW()
             WHERE org_id = $1 AND run_id = $2`,
            [orgId, runId]
          );
          return true;
        }
        await client.query(
          `UPDATE reports
           SET current_step = 'verified_membership',
               progress_percent = 15,
               updated_at = NOW()
           WHERE org_id = $1 AND run_id = $2`,
          [orgId, runId]
        );
        return false;
      });
      return stopped ? null : ctx;
    });

    if (!starterCtx) {
      return { status: "refused", reason: "Starter is no longer an active member." };
    }

    if (months > 12) {
      await step.do("mark-input-required", async () => {
        await routeTenant(this.env, starterCtx, async (client) => {
          await client.query(
            `UPDATE reports
             SET status = 'input_required',
                 current_step = 'input_required',
                 progress_percent = 20,
                 updated_at = NOW()
             WHERE org_id = $1 AND run_id = $2`,
            [orgId, runId]
          );
        });
      });

      const confirmation = await step.waitForEvent<LargeReportConfirmPayload>(
        "wait-for-large-report-confirm",
        { type: "large-report-confirm", timeout: "1 day" }
      );

      if (!confirmation.payload.confirmed || confirmation.payload.userId !== userId) {
        return { status: "cancelled", reason: "Large report confirmation was declined or invalid." };
      }
    }

    const summary = await step.do(
      "fetch-and-summarize-sales",
      {
        retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
      },
      async () => {
        await routeTenant(this.env, starterCtx, async (client) => {
          await client.query(
            `UPDATE reports
             SET status = 'running',
                 current_step = 'fetching_sales',
                 progress_percent = 50,
                 updated_at = NOW()
             WHERE org_id = $1 AND run_id = $2`,
            [orgId, runId]
          );
        });
        return await fetchAndComputeYearReport(this.env, starterCtx, payload.year);
      }
    );

    await step.do("save-draft-report", async () => {
      await routeTenant(this.env, starterCtx, async (client) => {
        await client.query(
          `INSERT INTO reports (org_id, run_id, user_id, year, months, status, current_step, progress_percent, summary_json)
           VALUES ($1, $2, $3, $4, $5, 'awaiting_approval', 'awaiting_approval', 85, $6::jsonb)
           ON CONFLICT (org_id, run_id) DO UPDATE SET
             status = 'awaiting_approval',
             current_step = 'awaiting_approval',
             progress_percent = 85,
             summary_json = excluded.summary_json,
             updated_at = NOW()`,
          [orgId, runId, userId, payload.year, months, JSON.stringify(summary)]
        );
      });
    });

    const approval = await step.waitForEvent<ApprovalEventPayload>("wait-for-approval", {
      type: "report-approval",
      timeout: "7 days",
    });

    const publishResult = await step.do("publish-report", async () => {
      return await publishReportWithAuthorityCheck(this.env, {
        orgId,
        starterUserId: userId,
        approverUserId: approval.payload.approverUserId,
        runId,
      });
    });

    return {
      runId,
      year: payload.year,
      ...publishResult,
    };
  }
}
