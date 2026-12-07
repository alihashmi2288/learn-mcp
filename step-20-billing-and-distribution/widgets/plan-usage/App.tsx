import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import "../shared/theme.css";
import {
  EmptyState,
  KpiCard,
  KpiGrid,
  ProgressBar,
  StatusBadge,
  WidgetShell,
  parseToolPayload,
} from "../shared/components";

interface PlanUsagePayload {
  organizationName?: string;
  plan_id?: string;
  display_name?: string;
  status?: string;
  monthly_price_usd?: number;
  monthly_tool_limit?: number;
  monthly_report_limit?: number;
  tool_calls_used?: number;
  report_runs_used?: number;
  period?: string;
  chatgpt_listing_mode?: boolean;
  upgrade_url?: string | null;
}

export function PlanUsageWidget() {
  const { app } = useApp({
    appInfo: { name: "stockroom-plan-usage", version: "1.0.0" },
  });
  const [data, setData] = useState<PlanUsagePayload | null>(null);

  useEffect(() => {
    if (!app) return;
    app.ontoolresult = (params) => {
      const parsed = parseToolPayload<PlanUsagePayload>(params);
      if (parsed) setData(parsed);
    };
  }, [app]);

  const toolPct =
    data?.monthly_tool_limit && data.monthly_tool_limit > 0
      ? Math.round(((data.tool_calls_used ?? 0) / data.monthly_tool_limit) * 100)
      : 0;
  const reportPct =
    data?.monthly_report_limit && data.monthly_report_limit > 0
      ? Math.round(((data.report_runs_used ?? 0) / data.monthly_report_limit) * 100)
      : 0;

  return (
    <WidgetShell
      title={`Plan & Usage — ${data?.organizationName ?? "Stockroom"}`}
      subtitle={data?.period ? `Billing period: ${data.period}` : "Current subscription & limits"}
      actions={data?.status ? <StatusBadge status={data.status} /> : undefined}
    >
      {!data ? (
        <EmptyState message="Loading subscription details..." />
      ) : (
        <>
          <KpiGrid>
            <KpiCard
              label="Current Plan"
              value={data.display_name ?? "Free Starter"}
              delta={`$${data.monthly_price_usd ?? 0}/month`}
              tone="positive"
            />
            <KpiCard
              label="Tool Calls"
              value={`${data.tool_calls_used ?? 0} / ${data.monthly_tool_limit ?? 100}`}
              delta="Monthly quota"
            />
            <KpiCard
              label="Report Runs"
              value={`${data.report_runs_used ?? 0} / ${data.monthly_report_limit ?? 2}`}
              delta="Workflow quota"
            />
          </KpiGrid>

          <ProgressBar percent={toolPct} label="Tool Calls Used" />
          <ProgressBar percent={reportPct} label="Report Runs Used" />

          {!data.chatgpt_listing_mode && data.upgrade_url && data.plan_id !== "team" && (
            <div className="row-actions">
              <a
                className="btn"
                href={data.upgrade_url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: "none" }}
              >
                Manage / Upgrade Plan on Stripe →
              </a>
            </div>
          )}
        </>
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<PlanUsageWidget />);
}
