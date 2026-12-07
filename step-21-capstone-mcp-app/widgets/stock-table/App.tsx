import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";
import { EmptyState, StatusBadge, WidgetShell, parseToolPayload } from "../shared/components";

interface StockItem {
  product_id: string;
  sku: string;
  name: string;
  category: string;
  supplier_name: string;
  unit_cost: string;
  stock_on_hand: number;
  reorder_point: number;
  low_stock: boolean;
}

interface StockPayload {
  organizationName?: string;
  low_stock_only?: boolean;
  items?: StockItem[];
}

export function StockTableWidget() {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<StockPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "StockTable", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const parsed = parseToolPayload<StockPayload>(result);
      if (parsed) {
        setData(parsed);
        setError(null);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  async function toggleLowStock(lowOnly: boolean) {
    if (!appRef.current) return;
    setLoading(true);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "list_inventory",
        arguments: { low_stock_only: lowOnly },
      });
      const parsed = parseToolPayload<StockPayload>(res);
      if (parsed) setData(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh stock");
    } finally {
      setLoading(false);
    }
  }

  async function requestReorder(item: StockItem) {
    if (!appRef.current) return;
    await appRef.current.sendMessage({
      role: "user",
      content: [{ type: "text", text: `Open the reorder form for ${item.sku} (${item.name})` }],
    });
  }

  const items = data?.items ?? [];

  return (
    <WidgetShell
      title={`Inventory — ${data?.organizationName ?? "Stockroom"}`}
      subtitle={data?.low_stock_only ? "Showing low-stock SKUs only" : `${items.length} SKU(s) in stockroom`}
      error={error}
      actions={
        <>
          <button
            className={`btn secondary ${!data?.low_stock_only ? "active" : ""}`}
            onClick={() => toggleLowStock(false)}
            disabled={loading}
          >
            All SKUs
          </button>
          <button
            className={`btn secondary ${data?.low_stock_only ? "active" : ""}`}
            onClick={() => toggleLowStock(true)}
            disabled={loading}
          >
            Low Stock
          </button>
        </>
      }
    >
      {items.length === 0 ? (
        <EmptyState message="No matching inventory items found." />
      ) : (
        <table>
          <thead>
            <tr>
              <th>SKU</th>
              <th>Product</th>
              <th>Supplier</th>
              <th>On Hand</th>
              <th>Reorder Pt</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.product_id}>
                <td><strong>{item.sku}</strong></td>
                <td>{item.name}</td>
                <td>{item.supplier_name}</td>
                <td>{item.stock_on_hand}</td>
                <td>{item.reorder_point}</td>
                <td>
                  <StatusBadge
                    status={item.low_stock ? "Low Stock" : "Healthy"}
                    tone={item.low_stock ? "warning" : "success"}
                  />
                </td>
                <td>
                  <button className="btn secondary" onClick={() => requestReorder(item)}>
                    Reorder
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<StockTableWidget />);
}
