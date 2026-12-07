import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";

interface SummaryRow {
  label: string;
  order_count: number;
  units_sold: number;
  revenue: string;
}

interface SummaryPayload {
  organizationName?: string;
  group_by?: "month" | "product" | "customer";
  grand_total?: string;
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
      const parsed = parsePayload(result);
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
      const parsed = parsePayload(res);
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
    <div className="card">
      <div className="header">
        <div>
          <h2 className="title">Sales Summary — {data?.organizationName ?? "Stockroom"}</h2>
          <div className="subtitle">
            {data?.grand_total ? `Grand Total: $${data.grand_total}` : "Waiting for summary data..."}
          </div>
        </div>
        <div className="row-actions" style={{ marginTop: 0 }}>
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
        </div>
      </div>

      {rows.map((r) => {
        const pct = Math.max(4, Math.round(((Number(r.revenue) || 0) / maxRev) * 100));
        return (
          <div className="bar-row" key={r.label}>
            <div className="bar-meta">
              <span><strong>{r.label}</strong> ({r.order_count} orders, {r.units_sold} units)</span>
              <span>${r.revenue}</span>
            </div>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}

      {error && <div className="error">{error}</div>}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<SalesChartWidget />);
}
