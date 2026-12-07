import pg from "pg";
import { embedTexts, toPgVector, type EmbedEnv } from "./embed";
import { PRODUCT_DESCRIPTIONS, SHARED_POLICIES } from "./policies";

export type IsolationLevel = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";

export function createPgClient(connectionString: string): pg.Client {
  const client = new pg.Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres client error:", err.message);
  });
  return client;
}

export function resolveConnectionString(env: {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
}): string {
  const conn = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!conn) {
    throw new Error("No database connection string available (HYPERDRIVE or DATABASE_URL)");
  }
  return conn;
}

/**
 * Runs a unit of work inside a single Postgres transaction scoped to one tenant.
 * Uses set_config('app.tenant_id', $1, true) so the setting is transaction-local
 * and never leaks across pooled Hyperdrive connections.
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
      // ignore rollback errors if connection already closed
    }
    throw err;
  } finally {
    await client.end();
  }
}

const DEMO_CUSTOMERS = [
  ["cust-1", "Karachi Foods", "orders@karachifoods.pk", "Karachi"],
  ["cust-2", "Lahore Mart", "buyer@lahoremart.pk", "Lahore"],
  ["cust-3", "Islamabad Grocers", "supply@isbgrocers.pk", "Islamabad"],
  ["cust-4", "Multan Cash & Carry", "ops@multancc.pk", "Multan"],
] as const;

const DEMO_CATEGORIES = [
  ["cat-1", "Pantry"],
  ["cat-2", "Grains"],
  ["cat-3", "Beverages"],
] as const;

const DEMO_PRODUCTS = [
  ["prod-1", "cat-1", "Cooking Oil 5L", 19.5],
  ["prod-2", "cat-2", "Basmati Rice 10kg", 22.0],
  ["prod-3", "cat-2", "Wheat Flour 20kg", 14.0],
  ["prod-4", "cat-3", "Green Tea 500g", 9.5],
  ["prod-5", "cat-1", "Sugar 50kg", 34.0],
] as const;

const DEMO_ORDERS = [
  ["ORD-1001", "cust-1", "2026-01-12", "delivered"],
  ["ORD-1002", "cust-2", "2026-02-05", "delivered"],
  ["ORD-1003", "cust-1", "2026-03-18", "delivered"],
  ["ORD-1004", "cust-3", "2026-04-09", "delivered"],
  ["ORD-1005", "cust-2", "2026-05-22", "delivered"],
  ["ORD-1006", "cust-4", "2026-06-14", "delivered"],
  ["ORD-1007", "cust-1", "2026-07-03", "delivered"],
  ["ORD-1008", "cust-3", "2026-08-19", "confirmed"],
] as const;

const DEMO_ORDER_ITEMS = [
  ["ORD-1001", "prod-1", 20, 18.5],
  ["ORD-1001", "prod-2", 15, 22.0],
  ["ORD-1002", "prod-3", 30, 14.0],
  ["ORD-1003", "prod-1", 25, 19.0],
  ["ORD-1004", "prod-4", 40, 9.5],
  ["ORD-1005", "prod-1", 18, 19.0],
  ["ORD-1005", "prod-5", 10, 34.0],
  ["ORD-1006", "prod-2", 22, 22.0],
  ["ORD-1007", "prod-5", 12, 34.0],
  ["ORD-1008", "prod-1", 35, 19.5],
] as const;

const DEMO_FLAT_SALES = [
  ["ORD-1001", "2026-01-12", "Karachi Foods", "orders@karachifoods.pk", "Karachi", "Cooking Oil 5L, Basmati Rice 10kg", "Cooking Oil 5L", "Pantry", 18.5, 20],
  ["ORD-1001", "2026-01-12", "Karachi Foods", "orders@karachifoods.pk", "Karachi (Clifton)", "Cooking Oil 5L, Basmati Rice 10kg", "Basmati Rice 10kg", "Grains", 22.0, 15],
  ["ORD-1002", "2026-02-05", "Lahore Mart", "buyer@lahoremart.pk", "Lahore", "Wheat Flour 20kg", "Wheat Flour 20kg", "Grains", 14.0, 30],
  ["ORD-1003", "2026-03-18", "Karachi Foods", "orders@karachifoods.pk", "Karachi", "Cooking Oil 5L", "Cooking Oil 5L", "Pantry", 19.0, 25],
  ["ORD-1004", "2026-04-09", "Islamabad Grocers", "supply@isbgrocers.pk", "Islamabad", "Green Tea 500g", "Green Tea 500g", "Beverages", 9.5, 40],
  ["ORD-1005", "2026-05-22", "Lahore Mart", "buyer@lahoremart.pk", "Lahore", "Cooking Oil 5L, Sugar 50kg", "Cooking Oil 5L", "Pantry", 19.0, 18],
  ["ORD-1005", "2026-05-22", "Lahore Mart", "buyer@lahoremart.pk", "Lahore", "Cooking Oil 5L, Sugar 50kg", "Sugar 50kg", "Pantry", 34.0, 10],
  ["ORD-1006", "2026-06-14", "Multan Cash & Carry", "ops@multancc.pk", "Multan", "Basmati Rice 10kg", "Basmati Rice 10kg", "Grains", 22.0, 22],
  ["ORD-1007", "2026-07-03", "Karachi Foods", "orders@karachifoods.pk", "Karachi", "Sugar 50kg", "Sugar 50kg", "Pantry", 34.0, 12],
  ["ORD-1008", "2026-08-19", "Islamabad Grocers", "supply@isbgrocers.pk", "Islamabad", "Cooking Oil 5L", "Cooking Oil 5L", "Pantry", 19.5, 35],
] as const;

/**
 * Must be called inside forTenant() so app.tenant_id is already set to orgId.
 * Seeds static demo Stockroom data, product descriptions, and default policies
 * without reading any other tenant's rows.
 */
export async function ensureOrgSeeded(
  client: pg.Client,
  orgId: string,
  embedEnv?: EmbedEnv
): Promise<void> {
  const check = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customers WHERE org_id = $1`,
    [orgId]
  );
  if (Number(check.rows[0]?.cnt ?? "0") === 0) {
    for (const [customerId, name, email, city] of DEMO_CUSTOMERS) {
      await client.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [orgId, customerId, name, email, city]
      );
    }

    for (const [categoryId, name] of DEMO_CATEGORIES) {
      await client.query(
        `INSERT INTO categories (org_id, category_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [orgId, categoryId, name]
      );
    }

    for (const [productId, categoryId, name, currentPrice] of DEMO_PRODUCTS) {
      const desc = PRODUCT_DESCRIPTIONS[productId] ?? name;
      await client.query(
        `INSERT INTO products (org_id, product_id, category_id, name, current_price, description) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [orgId, productId, categoryId, name, currentPrice, desc]
      );
    }

    for (const [orderId, customerId, orderDate, status] of DEMO_ORDERS) {
      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status) VALUES ($1, $2, $3, $4::date, $5) ON CONFLICT DO NOTHING`,
        [orgId, orderId, customerId, orderDate, status]
      );
    }

    for (const [orderId, productId, quantity, unitPrice] of DEMO_ORDER_ITEMS) {
      await client.query(
        `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [orgId, orderId, productId, quantity, unitPrice]
      );
    }

    const existingFlat = await client.query(
      `SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1`,
      [orgId]
    );
    if ((existingFlat.rowCount ?? 0) === 0) {
      for (const [orderRef, orderDate, customerName, customerEmail, customerCity, productItems, productName, categoryName, unitPrice, quantity] of DEMO_FLAT_SALES) {
        await client.query(
          `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity)
           VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [orgId, orderRef, orderDate, customerName, customerEmail, customerCity, productItems, productName, categoryName, unitPrice, quantity]
        );
      }
    }
  }

  if (embedEnv) {
    const prodNull = await client.query<{ product_id: string; description: string | null; name: string }>(
      `SELECT product_id, description, name FROM products WHERE org_id = $1 AND description_embedding IS NULL`,
      [orgId]
    );
    if ((prodNull.rowCount ?? 0) > 0) {
      const texts = prodNull.rows.map((r) => r.description ?? PRODUCT_DESCRIPTIONS[r.product_id] ?? r.name);
      const vecs = await embedTexts(embedEnv, texts);
      for (let i = 0; i < prodNull.rows.length; i++) {
        await client.query(
          `UPDATE products SET description = $3, description_embedding = $4::vector WHERE org_id = $1 AND product_id = $2`,
          [orgId, prodNull.rows[i].product_id, texts[i], toPgVector(vecs[i])]
        );
      }
    }

    const policyCheck = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM policy_documents WHERE org_id = $1`,
      [orgId]
    );
    if (Number(policyCheck.rows[0]?.cnt ?? "0") === 0) {
      for (const doc of SHARED_POLICIES) {
        await client.query(
          `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [orgId, doc.documentId, doc.title]
        );
        const vecs = await embedTexts(embedEnv, doc.lines);
        for (let i = 0; i < doc.lines.length; i++) {
          await client.query(
            `INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector) ON CONFLICT DO NOTHING`,
            [orgId, doc.documentId, i + 1, doc.lines[i], toPgVector(vecs[i])]
          );
        }
      }
    }
  }
}

/**
 * Narrow unauthenticated lookup for Stripe webhooks:
 * calls SECURITY DEFINER functions that return ONLY the org_id recorded when the server created the session/subscription.
 */
export async function resolveWebhookOrg(
  connectionString: string,
  opts: { sessionId?: string | null; subscriptionId?: string | null }
): Promise<string | null> {
  const client = createPgClient(connectionString);
  await client.connect();
  try {
    if (opts.sessionId) {
      const res = await client.query<{ org_id: string | null }>(
        `SELECT resolve_checkout_session_org($1) AS org_id`,
        [opts.sessionId]
      );
      if (res.rows[0]?.org_id) return res.rows[0].org_id;
    }
    if (opts.subscriptionId) {
      const res = await client.query<{ org_id: string | null }>(
        `SELECT resolve_subscription_org($1) AS org_id`,
        [opts.subscriptionId]
      );
      if (res.rows[0]?.org_id) return res.rows[0].org_id;
    }
    return null;
  } finally {
    await client.end();
  }
}
