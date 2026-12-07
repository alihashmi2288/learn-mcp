-- Stockroom Inventory 3NF Schema with Forced Row-Level Security
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION prevent_truncate()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'TRUNCATE is prohibited on Stockroom Inventory tables';
END;
$$;

CREATE TABLE IF NOT EXISTS inv_suppliers (
  org_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 5 CHECK (lead_time_days >= 0),
  terms_summary TEXT NOT NULL DEFAULT 'Net 30',
  PRIMARY KEY (org_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS inv_products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  supplier_id TEXT NOT NULL,
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  stock_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  reorder_point INTEGER NOT NULL DEFAULT 10 CHECK (reorder_point >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inv_suppliers(org_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS inv_stock_movements (
  org_id TEXT NOT NULL,
  movement_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  delta_qty INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inv_products(org_id, product_id)
);

CREATE TABLE IF NOT EXISTS inv_purchase_orders (
  org_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'approved', 'received', 'cancelled')),
  notes TEXT NOT NULL DEFAULT '',
  total_cost NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  created_by TEXT NOT NULL,
  approved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inv_suppliers(org_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS inv_po_items (
  org_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES inv_purchase_orders(org_id, po_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES inv_products(org_id, product_id)
);

CREATE TABLE IF NOT EXISTS inv_playbook (
  org_id TEXT PRIMARY KEY,
  reorder_rule TEXT NOT NULL DEFAULT 'Reorder when stock_on_hand <= reorder_point to cover 14 days of demand.',
  approval_rule TEXT NOT NULL DEFAULT 'Purchase orders above $500 require manager/admin approval.',
  monthly_budget_usd NUMERIC(12, 2) NOT NULL DEFAULT 15000.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable & Force RLS + Grant least-privilege permissions on every table
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'inv_suppliers',
    'inv_products',
    'inv_stock_movements',
    'inv_purchase_orders',
    'inv_po_items',
    'inv_playbook'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS org_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY org_isolation ON %I USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO stockroom_app', t);
    EXECUTE format('REVOKE TRUNCATE ON TABLE %I FROM PUBLIC, stockroom_app', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_prevent_truncate ON %I', t);
    EXECUTE format('CREATE TRIGGER trg_prevent_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate()', t);
  END LOOP;
END
$$;
