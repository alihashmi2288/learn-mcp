import fs from "node:fs";
import path from "node:path";
import pg from "pg";

function loadEnvVar(name) {
  if (process.env[name]) return process.env[name];
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    const match = new RegExp(`^${name}=(.+)$`, "m").exec(content);
    if (match) return match[1].trim();
  }
  return null;
}

async function main() {
  const targetOrgId = process.argv[2];
  if (!targetOrgId) {
    console.error("Usage: npm run seed -- <target_org_id>");
    process.exit(1);
  }

  const connectionString = loadEnvVar("OWNER_DATABASE_URL") ?? loadEnvVar("DATABASE_URL");
  if (!connectionString) {
    throw new Error("OWNER_DATABASE_URL or DATABASE_URL not found in environment or .dev.vars");
  }

  const client = new pg.Client({ connectionString });
  client.on("error", (err) => console.error("Postgres client error:", err.message));
  await client.connect();

  try {
    // 1. Read demo-org template rows under demo-org's tenant context (RLS-compliant)
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'demo-org', true)");
    const flat = await client.query(`SELECT order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity FROM staging.flat_sales WHERE org_id = 'demo-org'`);
    const customers = await client.query(`SELECT customer_id, name, email, city FROM customers WHERE org_id = 'demo-org'`);
    const categories = await client.query(`SELECT category_id, name FROM categories WHERE org_id = 'demo-org'`);
    const products = await client.query(`SELECT product_id, category_id, name, current_price FROM products WHERE org_id = 'demo-org'`);
    const orders = await client.query(`SELECT order_id, customer_id, order_date, status FROM orders WHERE org_id = 'demo-org'`);
    const orderItems = await client.query(`SELECT order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-org'`);
    await client.query("COMMIT");

    // 2. Insert into targetOrgId under targetOrgId's tenant context
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);

    const existingFlat = await client.query(`SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1`, [targetOrgId]);
    if (existingFlat.rowCount === 0) {
      for (const r of flat.rows) {
        await client.query(
          `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [targetOrgId, r.order_ref, r.order_date, r.customer_name, r.customer_email, r.customer_city, r.product_items, r.product_name, r.category_name, r.unit_price, r.quantity]
        );
      }
    }

    for (const r of customers.rows) {
      await client.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.customer_id, r.name, r.email, r.city]
      );
    }
    for (const r of categories.rows) {
      await client.query(
        `INSERT INTO categories (org_id, category_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.category_id, r.name]
      );
    }
    for (const r of products.rows) {
      await client.query(
        `INSERT INTO products (org_id, product_id, category_id, name, current_price) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.product_id, r.category_id, r.name, r.current_price]
      );
    }
    for (const r of orders.rows) {
      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.order_id, r.customer_id, r.order_date, r.status]
      );
    }
    for (const r of orderItems.rows) {
      await client.query(
        `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.order_id, r.product_id, r.quantity, r.unit_price]
      );
    }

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
