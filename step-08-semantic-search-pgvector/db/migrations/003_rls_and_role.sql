-- Step 06: Least-privilege connector role, indexes, anti-truncate triggers, and Forced RLS

-- 1. Create least-privilege connector role in SQL with NOBYPASSRLS (never via Neon console/API)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- 2. Indexes for keyset pagination and tenant-scoped lookups
CREATE INDEX IF NOT EXISTS idx_orders_org_date_id
  ON orders (org_id, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_order_items_org_product
  ON order_items (org_id, product_id);

-- 3. Block TRUNCATE for ALL roles (including table owner), since RLS does not apply to TRUNCATE
CREATE OR REPLACE FUNCTION prevent_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'TRUNCATE is disabled on tenant-isolated table %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'public.customers',
    'public.categories',
    'public.products',
    'public.orders',
    'public.order_items',
    'staging.flat_sales'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_prevent_truncate ON %s', tbl);
    EXECUTE format('CREATE TRIGGER trg_prevent_truncate BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate()', tbl);
  END LOOP;
END
$$;

-- 4. Least-privilege grants for stockroom_app (DML only, no DDL, no TRUNCATE)
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;
GRANT USAGE ON SCHEMA staging TO stockroom_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.customers, public.categories, public.products, public.orders, public.order_items TO stockroom_app;
GRANT SELECT, INSERT ON staging.flat_sales TO stockroom_app;

REVOKE TRUNCATE ON public.customers, public.categories, public.products, public.orders, public.order_items, staging.flat_sales FROM PUBLIC, stockroom_app;

-- 5. Enable AND Force Row-Level Security on every business table (applies to ALL roles including owner)
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;

-- 6. Policies for ALL roles: fail closed when app.tenant_id is unset
DROP POLICY IF EXISTS tenant_isolation ON public.customers;
CREATE POLICY tenant_isolation ON public.customers
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.categories;
CREATE POLICY tenant_isolation ON public.categories
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.products;
CREATE POLICY tenant_isolation ON public.products
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.orders;
CREATE POLICY tenant_isolation ON public.orders
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.order_items;
CREATE POLICY tenant_isolation ON public.order_items
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON staging.flat_sales;
CREATE POLICY tenant_isolation ON staging.flat_sales
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
