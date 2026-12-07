import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";

interface OrderRow {
  order_id: string;
  order_date: string;
  status: string;
  customer_id: string;
  customer_name: string;
  total_units: number;
  order_total: string;
}

interface OrdersPayload {
  organizationName?: string;
  orders?: OrderRow[];
  nextCursor?: string | null;
  hasMore?: boolean;
  summary?: { pageCount: number; pageTotalValue: string };
}

function parsePayload(result: { structuredContent?: unknown; content?: Array<{ type: string; text?: string }> }): OrdersPayload | null {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as OrdersPayload;
  }
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as OrdersPayload;
  } catch {
    return null;
  }
}

export function OrdersTableWidget() {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<OrdersPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "OrdersTable", version: "1.0.0" }, {}, { autoResize: true });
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

  async function loadNextPage() {
    if (!appRef.current || !data?.nextCursor) return;
    setLoading(true);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "list_orders",
        arguments: { cursor: data.nextCursor, limit: 10 },
      });
      const next = parsePayload(res);
      if (next) setData(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load next page");
    } finally {
      setLoading(false);
    }
  }

  async function inspectOrder(orderId: string) {
    if (!appRef.current) return;
    await appRef.current.sendMessage({
      role: "user",
      content: [{ type: "text", text: `Show details for order ${orderId}` }],
    });
  }

  const orders = data?.orders ?? [];

  return (
    <div className="card">
      <div className="header">
        <div>
          <h2 className="title">Orders — {data?.organizationName ?? "Stockroom"}</h2>
          <div className="subtitle">
            {data?.summary
              ? `${data.summary.pageCount} orders · Page total $${data.summary.pageTotalValue}`
              : "Waiting for order data..."}
          </div>
        </div>
        {data?.hasMore && (
          <button className="btn" onClick={loadNextPage} disabled={loading}>
            {loading ? "Loading..." : "Next Page →"}
          </button>
        )}
      </div>

      {orders.length === 0 ? (
        <div className="subtitle">No orders match this view.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Date</th>
              <th>Customer</th>
              <th>Status</th>
              <th>Units</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.order_id} className="clickable" onClick={() => inspectOrder(o.order_id)}>
                <td><strong>{o.order_id}</strong></td>
                <td>{o.order_date}</td>
                <td>{o.customer_name}</td>
                <td><span className="badge">{o.status}</span></td>
                <td>{o.total_units}</td>
                <td>${o.order_total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {error && <div className="error">{error}</div>}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<OrdersTableWidget />);
}
