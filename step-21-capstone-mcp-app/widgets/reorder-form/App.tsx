import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";
import { ErrorBanner, WidgetShell, parseToolPayload } from "../shared/components";

interface SupplierOption {
  supplier_id: string;
  name: string;
  lead_time_days: number;
}

interface ProductOption {
  product_id: string;
  sku: string;
  name: string;
  supplier_id: string;
  unit_cost: string;
  stock_on_hand: number;
  reorder_point: number;
}

interface ReorderSeedPayload {
  organizationName?: string;
  suppliers?: SupplierOption[];
  products?: ProductOption[];
}

interface CreatedPoResult {
  po_id: string;
  supplier_name: string;
  total_cost: string;
  status: string;
}

export function ReorderFormWidget() {
  const appRef = useRef<App | null>(null);
  const [orgName, setOrgName] = useState("Stockroom");
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [supplierId, setSupplierId] = useState("sup-1");
  const [productId, setProductId] = useState("inv-1");
  const [quantity, setQuantity] = useState(20);
  const [notes, setNotes] = useState("Restock low inventory");
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedPoResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "ReorderForm", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const sc = parseToolPayload<ReorderSeedPayload>(result);
      if (sc?.organizationName) setOrgName(sc.organizationName);
      if (sc?.suppliers && sc.suppliers.length > 0) {
        setSuppliers(sc.suppliers);
        setSupplierId(sc.suppliers[0].supplier_id);
      }
      if (sc?.products && sc.products.length > 0) {
        setProducts(sc.products);
        setProductId(sc.products[0].product_id);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  const selectedProd = products.find((p) => p.product_id === productId);
  const estTotal = selectedProd ? (Number(selectedProd.unit_cost) * quantity).toFixed(2) : "0.00";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!appRef.current) return;
    setSubmitting(true);
    setError(null);
    setCreated(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "create_purchase_order",
        arguments: {
          supplier_id: supplierId,
          notes,
          items: [{ product_id: productId, quantity }],
        },
      });
      if (res.isError) {
        setError(res.content?.find((c) => c.type === "text")?.text ?? "Failed to create purchase order");
      } else {
        const po = parseToolPayload<CreatedPoResult>(res);
        if (po) {
          setCreated(po);
          await appRef.current.sendMessage({
            role: "user",
            content: [{ type: "text", text: `Created PO ${po.po_id} with ${po.supplier_name} ($${po.total_cost})` }],
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit purchase order");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <WidgetShell title={`Reorder Form — ${orgName}`} subtitle="Create a supplier purchase order" error={error}>
      <form onSubmit={handleSubmit}>
        <div className="grid-2">
          <div>
            <label>Supplier</label>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              {suppliers.map((s) => (
                <option key={s.supplier_id} value={s.supplier_id}>
                  {s.name} ({s.lead_time_days}d lead)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label>Product (SKU)</label>
            <select value={productId} onChange={(e) => setProductId(e.target.value)}>
              {products.map((p) => (
                <option key={p.product_id} value={p.product_id}>
                  {p.sku} — {p.name} ({p.stock_on_hand} on hand)
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid-2">
          <div>
            <label>Quantity</label>
            <input
              type="number"
              min={1}
              value={quantity}
              onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
            />
          </div>
          <div>
            <label>Notes</label>
            <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={200} />
          </div>
        </div>
        <div className="row-actions">
          <button className="btn" type="submit" disabled={submitting}>
            {submitting ? "Submitting..." : `Create PO ($${estTotal})`}
          </button>
        </div>
      </form>
      {error && <ErrorBanner message={error} />}
      {created && (
        <div className="success">
          Created PO <strong>{created.po_id}</strong> ({created.status}) · Total ${created.total_cost}
        </div>
      )}
    </WidgetShell>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ReorderFormWidget />);
}
