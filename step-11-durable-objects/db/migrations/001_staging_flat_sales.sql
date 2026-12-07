CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_items TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL,
  quantity INTEGER NOT NULL
);

INSERT INTO staging.flat_sales
  (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity)
SELECT * FROM (
  VALUES
    ('demo-org', 'ORD-1001', DATE '2026-01-12', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 5L, Basmati Rice 10kg', 'Cooking Oil 5L', 'Pantry', 18.50, 20),
    ('demo-org', 'ORD-1001', DATE '2026-01-12', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 5L, Basmati Rice 10kg', 'Basmati Rice 10kg', 'Grains', 22.00, 15),
    ('demo-org', 'ORD-1002', DATE '2026-02-05', 'Lahore Mart', 'buyer@lahoremart.pk', 'Lahore', 'Wheat Flour 20kg', 'Wheat Flour 20kg', 'Grains', 14.00, 30),
    ('demo-org', 'ORD-1003', DATE '2026-03-18', 'Karachi Foods', 'orders@karachifoods.pk', 'Lahore', 'Cooking Oil 5L', 'Cooking Oil 5L', 'Pantry', 19.00, 25),
    ('demo-org', 'ORD-1004', DATE '2026-04-09', 'Islamabad Grocers', 'supply@isbgrocers.pk', 'Islamabad', 'Green Tea 500g', 'Green Tea 500g', 'Beverages', 9.50, 40),
    ('demo-org', 'ORD-1005', DATE '2026-05-22', 'Lahore Mart', 'buyer@lahoremart.pk', 'Lahore', 'Cooking Oil 5L, Sugar 50kg', 'Cooking Oil 5L', 'Pantry', 19.00, 18),
    ('demo-org', 'ORD-1005', DATE '2026-05-22', 'Lahore Mart', 'buyer@lahoremart.pk', 'Lahore', 'Cooking Oil 5L, Sugar 50kg', 'Sugar 50kg', 'Pantry', 34.00, 10),
    ('demo-org', 'ORD-1006', DATE '2026-06-14', 'Multan Cash & Carry', 'ops@multancc.pk', 'Multan', 'Basmati Rice 10kg', 'Basmati Rice 10kg', 'Grains', 22.00, 22),
    ('demo-org', 'ORD-1007', DATE '2026-07-03', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Sugar 50kg', 'Sugar 50kg', 'Pantry', 34.00, 12),
    ('demo-org', 'ORD-1008', DATE '2026-08-19', 'Islamabad Grocers', 'supply@isbgrocers.pk', 'Islamabad', 'Cooking Oil 5L', 'Cooking Oil 5L', 'Pantry', 19.50, 35)
) AS v(org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_items, product_name, category_name, unit_price, quantity)
WHERE NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = 'demo-org');
