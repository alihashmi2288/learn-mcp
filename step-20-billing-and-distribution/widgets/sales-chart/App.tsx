import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";
import { EmptyState, StatusBadge, WidgetShell, parseToolPayload } from "../shared/components";

interface SummaryRow {
  label: string;
  order_count: number;
  units_sold: number;
  revenue: string;
  is_forecast?: boolean;
}

interface SummaryPayload {
  organizationName?: string;
  group_by?: "month" | "product" | "customer";
  grand_total?: string;
  forecast_total?: string;
  is_forecast?: boolean;
  rows?: SummaryRow[];
}

function parsePayload(result: { structuredContent?: unknown; content?: Array<{ type: string; text?: string }> }): SummaryPayload | null {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as SummaryPayload;
  }
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as SummaryPayload;
  } catch {
    return null;
  }
}

export function SalesChartWidget() {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<SummaryPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "SalesChart", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const parsed = parseToolPayload<SummaryPayload>(result);
      if (parsed) {
        setData(parsed);
        setError(null);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  async function switchGroup(groupBy: "month" | "product" | "customer") {
    if (!appRef.current) return;
    setLoading(true);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "get_sales_summary",
        arguments: { group_by: groupBy },
      });
      const parsed = parseToolPayload<SummaryPayload>(res);
      if (parsed) setData(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh chart");
    } finally {
      setLoading(false);
    }
  }

  const rows = data?.rows ?? [];
  const maxRev = Math.max(...rows.map((r) => Number(r.revenue) || 0), 1);

  return (
    <WidgetShell
      title={`${data?.is_forecast ? "Sales Forecast" : "Sales Summary"} — ${data?.organizationName ?? "Stockroom"}`}
      subtitle={
        data?.forecast_total
          ? `Historical: $${data.grand_total ?? "0.00"} · Projected: $${data.forecast_total}`
          : data?.grand_total
            ? `Grand Total: $${data.grand_total}`
            : "Waiting for summary data..."
      }
      error={error}
      actions={
        <>
          {(["month", "product", "customer"] as const).map((dim) => (
            <button
              key={dim}
              className={`btn secondary ${data?.group_by === dim ? "active" : ""}`}
              onClick={() => switchGroup(dim)}
              disabled={loading}
            >
              By {dim[0].toUpperCase() + dim.slice(1)}
            </button>
          ))}
        </>
      }
    >
      {rows.length === 0 ? (
        <EmptyState message="No sales data found for this period." />
      ) : (
        rows.map((r) => {
          const pct = Math.max(4, Math.round(((Number(r.revenue) || 0) / maxRev) * 100));
          return (
            <div className="bar-row" key={r.label}>
              <div className="bar-meta">
                <span>
                  <strong>{r.label}</strong>{" "}
                  {r.is_forecast ? (
                    <StatusBadge status="forecast" tone="info" />
                  ) : (
                    `(${r.order_count} orders, ${r.units_sold} units)`
                  )}
                </span>
                <span>${r.revenue}</span>
              </div>
              <div className="bar-track">
                <div className={`bar-fill ${r.is_forecast ? "forecast" : ""}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<SalesChartWidget />);
}
