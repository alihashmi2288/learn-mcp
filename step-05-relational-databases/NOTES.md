# Step 05: Relational Databases and Normal Forms with Neon

- **Live MCP URL:** https://learn-mcp-step-05.hashmi-ali2288.workers.dev/mcp
- **Worker Name:** `learn-mcp-step-05`
- **D1 Auth DB:** `learn-mcp-step-05-auth` (`28885374-1086-4d67-b5b3-7048bde959e1`)
- **Business DB:** Neon Postgres (`DATABASE_URL` stored in Wrangler secret & gitignored `.dev.vars`)
- **Compatibility Date:** `2026-12-05` (no `nodejs_compat` flag; TypeScript `7.0.2`)

## 1NF → 2NF → 3NF Normalization Walkthrough

1. **Unnormalized (`staging.flat_sales`):**
   - Stores one flat row per order line with repeating customer (`customer_name`, `customer_email`, `customer_city`) and product/category columns, plus a multi-value `product_items` column (`"Cooking Oil 5L, Basmati Rice 10kg"`).
   - **Update anomaly:** Updating `Karachi Foods`'s city on `ORD-1003` to `"Lahore"` leaves `ORD-1001` and `ORD-1007` saying `"Karachi"`.
   - **Insert anomaly:** Cannot add a new product or category without inventing an order row.
   - **Delete anomaly:** Deleting `ORD-1004` removes the `Beverages` category and `Green Tea 500g` product entirely.

2. **First Normal Form (1NF):**
   - *Rule:* One atomic value per cell; no repeating groups.
   - *Fix:* Removed multi-value `product_items` and gave each order line its own row in `order_items (org_id, order_id, product_id)`.

3. **Second Normal Form (2NF):**
   - *Rule:* Every non-key column must depend on the **whole** composite primary key.
   - *Fix:* In `(org_id, order_id, product_id)`, `product_name` and `current_price` depend only on `product_id`, while `order_date` and `customer_id` depend only on `order_id`. Split them into `orders` and `products`.

4. **Third Normal Form (3NF) + Copy on Purpose:**
   - *Rule:* No non-key column depends on another non-key column.
   - *Fix:* `category_name` depends on `category_id` (moved to `categories`), and `customer_city`/`customer_email` depend on `customer_id` (moved to `customers`).
   - **Deliberate copy on purpose:** `order_items.unit_price` is kept alongside `products.current_price` so historical order revenue never shifts when catalog prices change.
   - **Tenant isolation:** Every table includes `org_id` in its `PRIMARY KEY` and every `FOREIGN KEY`, so no row can reference another company's row.

```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  categories ||--o{ products : groups
  products ||--o{ order_items : "ordered in"

  customers {
    text org_id PK
    text customer_id PK
    text name
    text email
    text city
  }
  categories {
    text org_id PK
    text category_id PK
    text name
  }
  products {
    text org_id PK
    text product_id PK
    text category_id FK
    text name
    numeric current_price
  }
  orders {
    text org_id PK
    text order_id PK
    text customer_id FK
    date order_date
    text status
  }
  order_items {
    text org_id PK
    text order_id PK,FK
    text product_id PK,FK
    int quantity
    numeric unit_price
  }
```

## Read-Only Tools (Fixed Parameterized SQL)

- `describe_schema`: Inspects `staging.flat_sales` and the 5 normalized 3NF tables.
- `answer_business_question`: Runs one of 10 named, parameterized queries (`monthly_revenue`, `top_products_by_revenue`, `top_customers_by_spend`, `revenue_by_category`, `revenue_by_city`, `order_count_by_status`, `average_order_value`, `price_history_vs_current`, `customers_with_multiple_orders`, `recent_orders`) scoped to `authCtx.orgId`.
- `compare_designs`: Compares `staging.flat_sales` vs. 3NF tables (`customer_city_anomaly`, `multi_product_1nf_violation`, `monthly_revenue_comparison`).

## Reflection

- **What I learned:** How 1NF, 2NF, and 3NF eliminate update/insert/delete anomalies, why `order_items.unit_price` is an intentional historical copy, and why putting `org_id` in every PK and FK prevents cross-tenant references.
- **What was hard and how I got past it:** Handling `pg.Client` socket close events cleanly in Cloudflare Workers (`client.on("error", ...)`), and seeding demo sales data per signed-in `org_id` so newly registered companies can immediately query real data.
- **What I will learn next on my own:** Adding Cloudflare Hyperdrive connection pooling, pagination, transactional writes, and forced Row-Level Security (RLS) on Neon in Step 06.
