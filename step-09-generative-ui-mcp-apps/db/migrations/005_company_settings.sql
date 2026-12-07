-- Step 07: Per-company settings table with Forced RLS and anti-truncate protection
CREATE TABLE IF NOT EXISTS company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'PKR',
  fiscal_year_start INTEGER NOT NULL DEFAULT 7 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold NUMERIC(12, 2) NOT NULL DEFAULT 10000.00 CHECK (sales_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_prevent_truncate ON public.company_settings;
CREATE TRIGGER trg_prevent_truncate
  BEFORE TRUNCATE ON public.company_settings
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_settings TO stockroom_app;
REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, stockroom_app;

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_settings;
CREATE POLICY tenant_isolation ON public.company_settings
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
