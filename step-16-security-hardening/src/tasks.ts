import { resolveTenantContext, type TenantContext } from "./tenant";
import { routeTenant } from "./tenant-router";

export type McpTaskStatus =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

export interface McpTaskView {
  taskId: string;
  status: McpTaskStatus;
  statusMessage: string;
  progress: { step: string; percent: number };
  year: number;
  months: number;
  summary: Record<string, unknown> | null;
  approved_by: string | null;
  refused_reason: string | null;
}

export function mapReportStatusToTaskStatus(status: string): McpTaskStatus {
  switch (status) {
    case "running":
      return "working";
    case "input_required":
    case "awaiting_approval":
      return "input_required";
    case "published":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "refused":
    case "failed":
    default:
      return "failed";
  }
}

export async function getTaskForTenant(
  env: Env,
  authCtx: Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">,
  taskId: string
): Promise<McpTaskView | null> {
  const report = await routeTenant(env, authCtx, async (client) => {
    const res = await client.query<{
      run_id: string;
      year: number;
      months: number;
      status: string;
      current_step: string;
      progress_percent: number;
      summary_json: Record<string, unknown> | null;
      approved_by: string | null;
      refused_reason: string | null;
    }>(
      `SELECT run_id, year, months, status, current_step, progress_percent, summary_json, approved_by, refused_reason
       FROM reports
       WHERE org_id = $1 AND run_id = $2`,
      [authCtx.orgId, taskId]
    );
    return res.rows[0] ?? null;
  });

  if (!report) return null;

  let effectiveStatus = mapReportStatusToTaskStatus(report.status);
  let statusMessage = `Step: ${report.current_step}`;
  if (report.refused_reason) {
    statusMessage = report.refused_reason;
  } else if (effectiveStatus === "input_required" && report.status === "input_required") {
    statusMessage = `Report spans ${report.months} months (>12 months). Confirmation required via tasks/update.`;
  } else if (effectiveStatus === "input_required" && report.status === "awaiting_approval") {
    statusMessage = "Report draft ready; awaiting admin approval to publish.";
  } else if (effectiveStatus === "completed") {
    statusMessage = `Sales report for ${report.year} published.`;
  }

  try {
    const instance = await env.GENERATE_SALES_REPORT.get(taskId);
    const st = await instance.status();
    if (st.status === "errored" && effectiveStatus === "working") {
      effectiveStatus = "failed";
      statusMessage = st.error?.message ?? "Workflow failed";
    } else if (st.status === "terminated" && effectiveStatus !== "completed" && effectiveStatus !== "failed") {
      effectiveStatus = "cancelled";
      statusMessage = "Task cancelled.";
    }
  } catch {
    // Workflow instance may not exist in unit tests that seed reports directly
  }

  return {
    taskId: report.run_id,
    status: effectiveStatus,
    statusMessage,
    progress: {
      step: report.current_step,
      percent: Number(report.progress_percent ?? 0),
    },
    year: report.year,
    months: Number(report.months ?? 12),
    summary: report.summary_json,
    approved_by: report.approved_by,
    refused_reason: report.refused_reason,
  };
}

export async function cancelTaskForTenant(
  env: Env,
  authCtx: Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">,
  taskId: string
): Promise<{ taskId: string; status: "cancelled" } | null> {
  const existing = await routeTenant(env, authCtx, async (client) => {
    const res = await client.query<{ run_id: string }>(
      `SELECT run_id FROM reports WHERE org_id = $1 AND run_id = $2`,
      [authCtx.orgId, taskId]
    );
    return res.rows[0] ?? null;
  });

  if (!existing) return null;

  try {
    const instance = await env.GENERATE_SALES_REPORT.get(taskId);
    await instance.terminate();
  } catch {
    // Ignore if already terminated or not started in unit test
  }

  await routeTenant(env, authCtx, async (client) => {
    await client.query(
      `UPDATE reports
       SET status = 'cancelled',
           current_step = 'cancelled',
           refused_reason = COALESCE(refused_reason, 'Cancelled by user.'),
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [authCtx.orgId, taskId]
    );
  });

  return { taskId, status: "cancelled" };
}

export async function updateTaskInputForTenant(
  env: Env,
  authCtx: TenantContext,
  input: { taskId: string; confirm: boolean }
): Promise<
  | { ok: true; taskId: string; status: McpTaskStatus; statusMessage: string }
  | { ok: false; reason: "not_found" | "wrong_user" }
> {
  const report = await routeTenant(env, authCtx, async (client) => {
    const res = await client.query<{ run_id: string; user_id: string; status: string }>(
      `SELECT run_id, user_id, status FROM reports WHERE org_id = $1 AND run_id = $2`,
      [authCtx.orgId, input.taskId]
    );
    return res.rows[0] ?? null;
  });

  if (!report) {
    return { ok: false, reason: "not_found" };
  }
  if (report.user_id !== authCtx.userId) {
    return { ok: false, reason: "wrong_user" };
  }

  // Re-check live membership in D1 when the answer arrives
  const liveCtx = await resolveTenantContext(env.AUTH_DB, authCtx.userId, authCtx.orgId);
  if (!liveCtx) {
    try {
      const instance = await env.GENERATE_SALES_REPORT.get(input.taskId);
      await instance.terminate();
    } catch {
      // ignore
    }
    await routeTenant(env, authCtx, async (client) => {
      await client.query(
        `UPDATE reports
         SET status = 'cancelled',
             current_step = 'cancelled',
             refused_reason = 'User was removed from the company while task waited in input_required.',
             updated_at = NOW()
         WHERE org_id = $1 AND run_id = $2`,
        [authCtx.orgId, input.taskId]
      );
    });
    return {
      ok: true,
      taskId: input.taskId,
      status: "cancelled",
      statusMessage: "User was removed from the company while task waited in input_required.",
    };
  }

  if (!input.confirm) {
    await cancelTaskForTenant(env, authCtx, input.taskId);
    return {
      ok: true,
      taskId: input.taskId,
      status: "cancelled",
      statusMessage: "User declined large report confirmation.",
    };
  }

  const instance = await env.GENERATE_SALES_REPORT.get(input.taskId);
  await instance.sendEvent({
    type: "large-report-confirm",
    payload: { confirmed: true, userId: authCtx.userId },
  });

  await routeTenant(env, authCtx, async (client) => {
    await client.query(
      `UPDATE reports
       SET status = 'running',
           current_step = 'fetching_sales',
           progress_percent = 25,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [authCtx.orgId, input.taskId]
    );
  });

  return {
    ok: true,
    taskId: input.taskId,
    status: "working",
    statusMessage: "Confirmation received; report generation resumed.",
  };
}
