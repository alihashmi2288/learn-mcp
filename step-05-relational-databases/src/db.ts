import pg from "pg";

export function createPgClient(connectionString: string): pg.Client {
  const client = new pg.Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres client error:", err.message);
  });
  return client;
}

/**
 * Ensures a newly signed-in company has a copy of the demo Stockroom sales data
 * so read-only tools work immediately in Claude and ChatGPT.
 */
export async function ensureOrgSeeded(client: pg.Client, orgId: string): Promise<void> {
  const check = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customers WHERE org_id = $1`,
    [orgId]
  );
  if (Number(check.rows[0]?.cnt ?? "0") > 0) {
    return;
  }

  await client.query("BEGIN");
  try {
    await client.query(
      `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity)
       SELECT $1, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity
       FROM staging.flat_sales WHERE org_id = 'demo-org'
       AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)`,
      [orgId]
    );
    await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [orgId]
    );
    await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM categories WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [orgId]
    );
    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price)
       SELECT $1, product_id, category_id, name, current_price FROM products WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [orgId]
    );
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status FROM orders WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [orgId]
    );
    await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [orgId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
