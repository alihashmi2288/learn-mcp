-- Step 10: Per-company playbook settings stored as plain data under Forced RLS
CREATE TABLE IF NOT EXISTS company_playbooks (
  org_id TEXT PRIMARY KEY,
  sales_target TEXT NOT NULL DEFAULT 'Achieve 15% month-over-month revenue growth.',
  product_terms TEXT NOT NULL DEFAULT 'Prioritize core pantry staples (Cooking Oil 5L, Basmati Rice 10kg).',
  signoff_steps TEXT NOT NULL DEFAULT 'Regional manager sign-off required for discounts above 15%.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_prevent_truncate ON public.company_playbooks;
CREATE TRIGGER trg_prevent_truncate
  BEFORE TRUNCATE ON public.company_playbooks
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_playbooks TO stockroom_app;
REVOKE TRUNCATE ON public.company_playbooks FROM PUBLIC, stockroom_app;

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_playbooks;
CREATE POLICY tenant_isolation ON public.company_playbooks
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
