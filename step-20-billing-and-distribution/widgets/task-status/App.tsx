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

interface TaskResultData {
  taskId?: string;
  run_id?: string;
  year?: number;
  months?: number;
  status?: string;
  current_step?: string;
  progress_percent?: number;
  statusMessage?: string;
  summary?: {
    year: number;
    total_orders: number;
    total_revenue: string;
    by_month?: Array<{ month: string; revenue: string; orders: number }>;
  } | null;
}

export function TaskStatusApp() {
  const { app } = useApp({
    appInfo: { name: "stockroom-task-status", version: "1.0.0" },
  });
  const [data, setData] = useState<TaskResultData | null>(null);

  useEffect(() => {
    if (!app) return;
    app.ontoolresult = (params) => {
      const parsed = parseToolPayload<TaskResultData>(params);
      if (parsed) setData(parsed);
    };
  }, [app]);

  const status = data?.status ?? "working";
  const percent = data?.progress_percent ?? (status === "completed" || status === "published" ? 100 : 15);
  const id = data?.taskId ?? data?.run_id ?? "—";

  return (
    <WidgetShell
      title="Sales Report Task"
      subtitle={`ID: ${id} · Step: ${data?.current_step ?? "queued"}`}
      actions={<StatusBadge status={status} />}
    >
      <ProgressBar percent={percent} label="Workflow Progress" />
      {data?.statusMessage && (
        <p className="subtitle" style={{ marginBottom: 12 }}>
          {data.statusMessage}
        </p>
      )}
      {data?.summary ? (
        <KpiGrid>
          <KpiCard label="Report Year" value={data.summary.year} />
          <KpiCard label="Total Orders" value={data.summary.total_orders} />
          <KpiCard label="Total Revenue" value={`$${data.summary.total_revenue}`} tone="positive" />
        </KpiGrid>
      ) : (
        !data?.statusMessage && <EmptyState message="Report run queued; poll or refresh to view totals." />
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<TaskStatusApp />);
}
