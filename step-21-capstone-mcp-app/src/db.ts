import pg from "pg";

export type IsolationLevel = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";

export function createPgClient(connectionString: string): pg.Client {
  const client = new pg.Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres client error:", err.message);
  });
  return client;
}

/**
 * Single transaction-scoped tenant helper (`RULE-DB-01`).
 * Uses transaction-local set_config('app.tenant_id', $1, true) so pooled connections never leak.
 */
export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  fn: (client: pg.Client) => Promise<T>,
  options?: { isolationLevel?: IsolationLevel }
): Promise<T> {
  if (!orgId) {
    throw new Error("Tenant orgId is required");
  }
  const client = createPgClient(connectionString);
  await client.connect();
  const isolation = options?.isolationLevel ?? "READ COMMITTED";
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback error if socket closed
    }
    throw err;
  } finally {
    await client.end();
  }
}

const DEMO_SUPPLIERS = [
  ["sup-1", "Indus Agro Mills", "orders@indusagro.pk", 3, "Net 30; min order 10 units"],
  ["sup-2", "Karachi Packaging Co", "sales@khipack.pk", 5, "Net 15; free freight > $300"],
  ["sup-3", "Lahore Beverage Supply", "supply@lahorebev.pk", 4, "COD or Net 30 for approved accounts"],
] as const;

const DEMO_PRODUCTS = [
  ["inv-1", "SKU-OIL-5L", "Cooking Oil 5L", "Pantry", "sup-1", 16.0, 8, 15],
  ["inv-2", "SKU-RICE-10", "Basmati Rice 10kg", "Grains", "sup-1", 18.5, 42, 20],
  ["inv-3", "SKU-FLOUR-20", "Wheat Flour 20kg", "Grains", "sup-1", 11.5, 12, 15],
  ["inv-4", "SKU-TEA-500", "Green Tea 500g", "Beverages", "sup-3", 7.25, 35, 12],
  ["inv-5", "SKU-CARTON-M", "Corrugated Box M", "Packaging", "sup-2", 1.2, 40, 100],
] as const;

export async function ensureInventorySeeded(client: pg.Client, orgId: string): Promise<void> {
  const existing = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM inv_suppliers WHERE org_id = $1`,
    [orgId]
  );
  if (Number(existing.rows[0]?.cnt ?? "0") > 0) {
    return;
  }

  for (const [supplierId, name, email, leadDays, terms] of DEMO_SUPPLIERS) {
    await client.query(
      `INSERT INTO inv_suppliers (org_id, supplier_id, name, contact_email, lead_time_days, terms_summary)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [orgId, supplierId, name, email, leadDays, terms]
    );
  }

  for (const [productId, sku, name, category, supplierId, unitCost, onHand, reorderPt] of DEMO_PRODUCTS) {
    await client.query(
      `INSERT INTO inv_products (org_id, product_id, sku, name, category, supplier_id, unit_cost, stock_on_hand, reorder_point)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
      [orgId, productId, sku, name, category, supplierId, unitCost, onHand, reorderPt]
    );
  }

  await client.query(
    `INSERT INTO inv_purchase_orders (org_id, po_id, supplier_id, status, notes, total_cost, created_by)
     VALUES ($1, 'PO-2001', 'sup-1', 'pending_approval', 'Weekly pantry restock', 320.00, 'system')
     ON CONFLICT DO NOTHING`,
    [orgId]
  );
  await client.query(
    `INSERT INTO inv_po_items (org_id, po_id, product_id, quantity, unit_cost)
     VALUES ($1, 'PO-2001', 'inv-1', 20, 16.00)
     ON CONFLICT DO NOTHING`,
    [orgId]
  );
  await client.query(
    `INSERT INTO inv_playbook (org_id) VALUES ($1) ON CONFLICT DO NOTHING`,
    [orgId]
  );
}
