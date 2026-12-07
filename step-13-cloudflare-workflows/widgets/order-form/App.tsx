import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/theme.css";

interface CustomerOption {
  customer_id: string;
  name: string;
  city: string;
}

interface ProductOption {
  product_id: string;
  name: string;
  current_price: string;
}

interface FormSeedPayload {
  organizationName?: string;
  customers?: CustomerOption[];
  products?: ProductOption[];
}

interface CreatedOrderResult {
  order_id: string;
  customer_name: string;
  order_total: string;
}

export function OrderFormWidget() {
  const appRef = useRef<App | null>(null);
  const [orgName, setOrgName] = useState("Stockroom");
  const [customers, setCustomers] = useState<CustomerOption[]>([
    { customer_id: "cust-1", name: "Karachi Foods", city: "Karachi" },
  ]);
  const [products, setProducts] = useState<ProductOption[]>([
    { product_id: "prod-1", name: "Cooking Oil 5L", current_price: "19.50" },
  ]);
  const [customerId, setCustomerId] = useState("cust-1");
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [lines, setLines] = useState<Array<{ product_id: string; quantity: number }>>([
    { product_id: "prod-1", quantity: 1 },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedOrderResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const app = new App({ name: "OrderForm", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;
    app.ontoolresult = (result) => {
      const sc = result.structuredContent as FormSeedPayload | undefined;
      if (sc?.organizationName) setOrgName(sc.organizationName);
      if (sc?.customers && sc.customers.length > 0) {
        setCustomers(sc.customers);
        setCustomerId(sc.customers[0].customer_id);
      }
      if (sc?.products && sc.products.length > 0) {
        setProducts(sc.products);
        setLines([{ product_id: sc.products[0].product_id, quantity: 1 }]);
      }
    };
    app.connect().catch((err: Error) => setError(err.message));
  }, []);

  const priceLookup = new Map(products.map((p) => [p.product_id, Number(p.current_price)]));
  const estimatedTotal = lines
    .reduce((sum, l) => sum + (priceLookup.get(l.product_id) ?? 0) * l.quantity, 0)
    .toFixed(2);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!appRef.current) return;
    setSubmitting(true);
    setError(null);
    setCreated(null);

    try {
      const res = await appRef.current.callServerTool({
        name: "create_order",
        arguments: { customer_id: customerId, order_date: orderDate, status: "confirmed", items: lines },
      });
      if (res.isError) {
        const msg = res.content?.find((c) => c.type === "text")?.text ?? "Order creation failed";
        setError(msg);
      } else {
        const sc = res.structuredContent as CreatedOrderResult | undefined;
        if (sc) {
          setCreated(sc);
          await appRef.current.sendMessage({
            role: "user",
            content: [{ type: "text", text: `Created order ${sc.order_id} for ${sc.customer_name} ($${sc.order_total})` }],
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit order");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="card">
      <div className="header">
        <div>
          <h2 className="title">Create Order — {orgName}</h2>
          <div className="subtitle">Transactional order entry (prices locked from catalog)</div>
        </div>
        <span className="badge">Est. ${estimatedTotal}</span>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="grid-2">
          <div>
            <label htmlFor="customer">Customer</label>
            <select id="customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              {customers.map((c) => (
                <option key={c.customer_id} value={c.customer_id}>
                  {c.name} ({c.city})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="date">Order Date</label>
            <input id="date" type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} required />
          </div>
        </div>

        {lines.map((line, idx) => (
          <div className="grid-2" key={idx}>
            <div>
              <label>Product</label>
              <select
                value={line.product_id}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...line, product_id: e.target.value };
                  setLines(next);
                }}
              >
                {products.map((p) => (
                  <option key={p.product_id} value={p.product_id}>
                    {p.name} (${p.current_price})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label>Quantity</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={line.quantity}
                  onChange={(e) => {
                    const next = [...lines];
                    next[idx] = { ...line, quantity: Math.max(1, Number(e.target.value) || 1) };
                    setLines(next);
                  }}
                />
                {lines.length > 1 && (
                  <button
                    type="button"
                    className="btn secondary"
                    onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}

        <div className="row-actions">
          <button
            type="button"
            className="btn secondary"
            onClick={() =>
              setLines([...lines, { product_id: products[0]?.product_id ?? "prod-1", quantity: 1 }])
            }
          >
            + Add Item
          </button>
          <button type="submit" className="btn" disabled={submitting}>
            {submitting ? "Creating..." : "Create Order"}
          </button>
        </div>
      </form>

      {created && (
        <div className="success">
          Order <strong>{created.order_id}</strong> created for {created.customer_name} — Total ${created.order_total}.
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<OrderFormWidget />);
}
