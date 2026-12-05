import fs from "node:fs";
import path from "node:path";
import pg from "pg";

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    const match = /^DATABASE_URL=(.+)$/m.exec(content);
    if (match) return match[1].trim();
  }
  throw new Error("DATABASE_URL not found in environment or .dev.vars");
}

async function main() {
  const targetOrgId = process.argv[2];
  if (!targetOrgId) {
    console.error("Usage: npm run seed -- <target_org_id>");
    process.exit(1);
  }

  const client = new pg.Client({ connectionString: loadDatabaseUrl() });
  client.on("error", (err) => console.error("Postgres client error:", err.message));
  await client.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity)
       SELECT $1, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity
       FROM staging.flat_sales WHERE org_id = 'demo-org'
       AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)`,
      [targetOrgId]
    );
    await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );
    await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM categories WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );
    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price)
       SELECT $1, product_id, category_id, name, current_price FROM products WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status FROM orders WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );
    await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-org' ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );
    await client.query("COMMIT");
    console.log(`Seeded demo sales data into org_id=${targetOrgId}`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
