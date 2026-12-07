import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";
import {
  EmptyState,
  KpiCard,
  KpiGrid,
  ProgressBar,
  WidgetShell,
  parseToolPayload,
} from "../shared/components";

interface InventoryKpiPayload {
  organizationName?: string;
  total_skus?: number;
  low_stock_count?: number;
  total_stock_value?: string;
  open_po_count?: number;
  open_po_value?: string;
  monthly_budget_usd?: number;
  budget_used_percent?: number;
  draft_po?: {
    draft_id: string;
    item_count: number;
    supplier_id: string | null;
  } | null;
}

export function InventoryKpiWidget() {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<InventoryKpiPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "InventoryKpi", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const parsed = parseToolPayload<InventoryKpiPayload>(result);
      if (parsed) {
        setData(parsed);
        setError(null);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  async function askFollowUp(text: string) {
    if (!appRef.current) return;
    await appRef.current.sendMessage({ role: "user", content: [{ type: "text", text }] });
  }

  return (
    <WidgetShell
      title={`Stockroom KPIs — ${data?.organizationName ?? "Stockroom"}`}
      subtitle="Live inventory valuation, reorder alerts & purchasing overview"
      error={error}
    >
      {!data ? (
        <EmptyState message="Loading stockroom KPIs..." />
      ) : (
        <>
          <KpiGrid>
            <KpiCard
              label="Total Stock Value"
              value={`$${data.total_stock_value ?? "0.00"}`}
              delta={`${data.total_skus ?? 0} active SKUs`}
              tone="positive"
            />
            <KpiCard
              label="Low-Stock Alerts"
              value={data.low_stock_count ?? 0}
              delta={data.low_stock_count && data.low_stock_count > 0 ? "Needs reorder" : "All stocked"}
              tone={data.low_stock_count && data.low_stock_count > 0 ? "warning" : "positive"}
            />
            <KpiCard
              label="Open Purchase Orders"
              value={data.open_po_count ?? 0}
              delta={`$${data.open_po_value ?? "0.00"} committed`}
            />
            <KpiCard
              label="Draft PO (DO)"
              value={data.draft_po ? `${data.draft_po.item_count} lines` : "None"}
              delta={data.draft_po?.supplier_id ? `Supplier: ${data.draft_po.supplier_id}` : "No active draft"}
            />
          </KpiGrid>

          {typeof data.monthly_budget_usd === "number" && (
            <ProgressBar
              percent={data.budget_used_percent ?? 0}
              label={`Monthly Purchasing Budget ($${data.open_po_value ?? "0.00"} / $${data.monthly_budget_usd})`}
            />
          )}

          <div className="row-actions">
            <button className="btn secondary" onClick={() => askFollowUp("Show low-stock items")}>
              View Low Stock
            </button>
            <button className="btn secondary" onClick={() => askFollowUp("Show open purchase orders")}>
              View POs
            </button>
            <button className="btn" onClick={() => askFollowUp("Open the reorder form")}>
              New Reorder
            </button>
          </div>
        </>
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<InventoryKpiWidget />);
}
