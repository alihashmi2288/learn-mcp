-- 3NF Normalized Business Schema (every table keyed by org_id for tenant isolation)

CREATE TABLE IF NOT EXISTS customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  current_price NUMERIC(10, 2) NOT NULL CHECK (current_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories(org_id, category_id)
);

CREATE TABLE IF NOT EXISTS orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  -- Intentional copy on purpose: historical unit_price at time of sale
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, product_id)
);

-- Seed 3NF tables for demo-org
INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
  ('demo-org', 'cust-1', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi'),
  ('demo-org', 'cust-2', 'Lahore Mart', 'buyer@lahoremart.pk', 'Lahore'),
  ('demo-org', 'cust-3', 'Islamabad Grocers', 'supply@isbgrocers.pk', 'Islamabad'),
  ('demo-org', 'cust-4', 'Multan Cash & Carry', 'ops@multancc.pk', 'Multan')
ON CONFLICT DO NOTHING;

INSERT INTO categories (org_id, category_id, name) VALUES
  ('demo-org', 'cat-1', 'Pantry'),
  ('demo-org', 'cat-2', 'Grains'),
  ('demo-org', 'cat-3', 'Beverages')
ON CONFLICT DO NOTHING;

INSERT INTO products (org_id, product_id, category_id, name, current_price) VALUES
  ('demo-org', 'prod-1', 'cat-1', 'Cooking Oil 5L', 19.50),
  ('demo-org', 'prod-2', 'cat-2', 'Basmati Rice 10kg', 22.00),
  ('demo-org', 'prod-3', 'cat-2', 'Wheat Flour 20kg', 14.00),
  ('demo-org', 'prod-4', 'cat-3', 'Green Tea 500g', 9.50),
  ('demo-org', 'prod-5', 'cat-1', 'Sugar 50kg', 34.00)
ON CONFLICT DO NOTHING;

INSERT INTO orders (org_id, order_id, customer_id, order_date, status) VALUES
  ('demo-org', 'ORD-1001', 'cust-1', DATE '2026-01-12', 'delivered'),
  ('demo-org', 'ORD-1002', 'cust-2', DATE '2026-02-05', 'delivered'),
  ('demo-org', 'ORD-1003', 'cust-1', DATE '2026-03-18', 'delivered'),
  ('demo-org', 'ORD-1004', 'cust-3', DATE '2026-04-09', 'delivered'),
  ('demo-org', 'ORD-1005', 'cust-2', DATE '2026-05-22', 'delivered'),
  ('demo-org', 'ORD-1006', 'cust-4', DATE '2026-06-14', 'delivered'),
  ('demo-org', 'ORD-1007', 'cust-1', DATE '2026-07-03', 'delivered'),
  ('demo-org', 'ORD-1008', 'cust-3', DATE '2026-08-19', 'confirmed')
ON CONFLICT DO NOTHING;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES
  ('demo-org', 'ORD-1001', 'prod-1', 20, 18.50),
  ('demo-org', 'ORD-1001', 'prod-2', 15, 22.00),
  ('demo-org', 'ORD-1002', 'prod-3', 30, 14.00),
  ('demo-org', 'ORD-1003', 'prod-1', 25, 19.00),
  ('demo-org', 'ORD-1004', 'prod-4', 40, 9.50),
  ('demo-org', 'ORD-1005', 'prod-1', 18, 19.00),
  ('demo-org', 'ORD-1005', 'prod-5', 10, 34.00),
  ('demo-org', 'ORD-1006', 'prod-2', 22, 22.00),
  ('demo-org', 'ORD-1007', 'prod-5', 12, 34.00),
  ('demo-org', 'ORD-1008', 'prod-1', 35, 19.50)
ON CONFLICT DO NOTHING;
