import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";
import { EmptyState, StatusBadge, WidgetShell, parseToolPayload } from "../shared/components";

interface PurchaseOrderRow {
  po_id: string;
  supplier_name: string;
  status: string;
  notes: string;
  total_cost: string;
  created_by: string;
  approved_by?: string | null;
}

interface PoCardPayload {
  organizationName?: string;
  purchase_orders?: PurchaseOrderRow[];
  po?: PurchaseOrderRow;
}

export function PoCardWidget() {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<PoCardPayload | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "PurchaseOrderCard", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const parsed = parseToolPayload<PoCardPayload>(result);
      if (parsed) {
        setData(parsed);
        setError(null);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  async function approvePo(poId: string) {
    if (!appRef.current) return;
    setBusyId(poId);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "approve_purchase_order",
        arguments: { po_id: poId },
      });
      if (res.isError) {
        setError(res.content?.find((c) => c.type === "text")?.text ?? "Approval failed");
      } else {
        const refreshed = await appRef.current.callServerTool({
          name: "list_purchase_orders",
          arguments: {},
        });
        const parsed = parseToolPayload<PoCardPayload>(refreshed);
        if (parsed) setData(parsed);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve PO");
    } finally {
      setBusyId(null);
    }
  }

  const list = data?.purchase_orders ?? (data?.po ? [data.po] : []);

  return (
    <WidgetShell
      title={`Purchase Orders — ${data?.organizationName ?? "Stockroom"}`}
      subtitle={`${list.length} purchase order(s)`}
      error={error}
    >
      {list.length === 0 ? (
        <EmptyState message="No purchase orders found." />
      ) : (
        <table>
          <thead>
            <tr>
              <th>PO</th>
              <th>Supplier</th>
              <th>Notes</th>
              <th>Total</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {list.map((po) => (
              <tr key={po.po_id}>
                <td><strong>{po.po_id}</strong></td>
                <td>{po.supplier_name}</td>
                <td>{po.notes}</td>
                <td>${po.total_cost}</td>
                <td><StatusBadge status={po.status} /></td>
                <td>
                  {po.status === "pending_approval" && (
                    <button
                      className="btn secondary"
                      disabled={busyId === po.po_id}
                      onClick={() => approvePo(po.po_id)}
                    >
                      {busyId === po.po_id ? "Approving..." : "Approve"}
                    </button>
                  )}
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
  createRoot(rootEl).render(<PoCardWidget />);
}
