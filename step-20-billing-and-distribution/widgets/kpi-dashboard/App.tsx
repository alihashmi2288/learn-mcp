import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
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

type Period = "month" | "quarter" | "year" | "all";

interface KpiDashboardPayload {
  organizationName?: string;
  period?: Period;
  currency?: string;
  revenue?: string;
  order_count?: number;
  average_order_value?: string;
  sales_threshold?: number;
  target_attainment_percent?: number;
  top_product?: { name: string; revenue: string } | null;
  pending_imports?: number;
  failed_imports?: number;
  draft_order?: {
    draft_id: string;
    item_count: number;
    status: string;
  } | null;
  latest_report?: {
    run_id: string;
    year: number;
    status: string;
    progress_percent: number;
  } | null;
}

export function KpiDashboardWidget() {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<KpiDashboardPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "KpiDashboard", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const parsed = parseToolPayload<KpiDashboardPayload>(result);
      if (parsed) {
        setData(parsed);
        setError(null);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  async function switchPeriod(period: Period) {
    if (!appRef.current) return;
    setLoading(true);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "get_dashboard_kpis",
        arguments: { period },
      });
      const parsed = parseToolPayload<KpiDashboardPayload>(res);
      if (parsed) setData(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load KPIs");
    } finally {
      setLoading(false);
    }
  }

  async function askFollowUp(prompt: string) {
    if (!appRef.current) return;
    await appRef.current.sendMessage({
      role: "user",
      content: [{ type: "text", text: prompt }],
    });
  }

  const currency = data?.currency ?? "USD";
  const periodLabel = data?.period ? `Period: ${data.period}` : "Executive KPI Overview";

  return (
    <WidgetShell
      title={`Executive Dashboard — ${data?.organizationName ?? "Stockroom"}`}
      subtitle={periodLabel}
      error={error}
      actions={
        <>
          {(["month", "quarter", "year", "all"] as const).map((p) => (
            <button
              key={p}
              className={`btn secondary ${data?.period === p ? "active" : ""}`}
              onClick={() => switchPeriod(p)}
              disabled={loading}
            >
              {p[0].toUpperCase() + p.slice(1)}
            </button>
          ))}
        </>
      }
    >
      {!data ? (
        <EmptyState message="Waiting for live KPI data..." />
      ) : (
        <>
          <KpiGrid>
            <KpiCard
              label={`Revenue (${currency})`}
              value={`$${data.revenue ?? "0.00"}`}
              delta={data.top_product ? `Top: ${data.top_product.name}` : undefined}
              tone="positive"
            />
            <KpiCard
              label="Orders & AOV"
              value={`${data.order_count ?? 0}`}
              delta={`Avg $${data.average_order_value ?? "0.00"} / order`}
            />
            <KpiCard
              label="Pending Imports"
              value={data.pending_imports ?? 0}
              delta={
                data.failed_imports && data.failed_imports > 0
                  ? `${data.failed_imports} failed`
                  : "Queue healthy"
              }
              tone={data.failed_imports && data.failed_imports > 0 ? "warning" : "positive"}
            />
            <KpiCard
              label="Draft Order (DO)"
              value={data.draft_order ? `${data.draft_order.item_count} lines` : "None"}
              delta={data.draft_order ? `Status: ${data.draft_order.status}` : "No active draft"}
            />
          </KpiGrid>

          {typeof data.sales_threshold === "number" && (
            <ProgressBar
              percent={data.target_attainment_percent ?? 0}
              label={`Target Attainment ($${data.revenue ?? "0.00"} / $${data.sales_threshold})`}
            />
          )}

          {data.latest_report && (
            <div className="bar-meta" style={{ marginTop: 10 }}>
              <span>
                Latest {data.latest_report.year} Report Run ({data.latest_report.progress_percent}%)
              </span>
              <StatusBadge status={data.latest_report.status} />
            </div>
          )}

          <div className="row-actions">
            <button
              className="btn secondary"
              onClick={() => askFollowUp("Chart our monthly sales and next 3 months forecast")}
            >
              View Forecast Chart
            </button>
            <button
              className="btn secondary"
              onClick={() => askFollowUp("Show me our recent orders in a table")}
            >
              View Orders Table
            </button>
            <button
              className="btn"
              onClick={() => askFollowUp("Open the interactive order entry form")}
            >
              New Order
            </button>
          </div>
        </>
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<KpiDashboardWidget />);
}
