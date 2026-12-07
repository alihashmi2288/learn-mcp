-- Step 20: Billing plans, company subscriptions, checkout sessions, and webhook idempotency
CREATE TABLE IF NOT EXISTS billing_plans (
  plan_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  monthly_price_usd NUMERIC(10, 2) NOT NULL,
  monthly_tool_limit INTEGER NOT NULL CHECK (monthly_tool_limit > 0),
  monthly_report_limit INTEGER NOT NULL CHECK (monthly_report_limit > 0),
  stripe_price_id TEXT
);

INSERT INTO billing_plans (plan_id, display_name, monthly_price_usd, monthly_tool_limit, monthly_report_limit, stripe_price_id)
VALUES
  ('free', 'Free Starter', 0.00, 100, 5, NULL),
  ('pro', 'Pro Growth', 29.00, 2000, 50, 'price_test_pro'),
  ('team', 'Team Scale', 99.00, 10000, 250, 'price_test_team')
ON CONFLICT (plan_id) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  monthly_price_usd = EXCLUDED.monthly_price_usd,
  monthly_tool_limit = EXCLUDED.monthly_tool_limit,
  monthly_report_limit = EXCLUDED.monthly_report_limit;

GRANT SELECT ON TABLE billing_plans TO stockroom_app;

CREATE TABLE IF NOT EXISTS company_subscriptions (
  org_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES billing_plans(plan_id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  last_event_created INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_subscriptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_isolation_subscriptions ON company_subscriptions;
CREATE POLICY org_isolation_subscriptions ON company_subscriptions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE company_subscriptions TO stockroom_app;

CREATE TABLE IF NOT EXISTS checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  target_plan_id TEXT NOT NULL REFERENCES billing_plans(plan_id),
  created_by_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_isolation_checkout_sessions ON checkout_sessions;
CREATE POLICY org_isolation_checkout_sessions ON checkout_sessions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE checkout_sessions TO stockroom_app;

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_created INTEGER NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE stripe_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_webhook_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_isolation_stripe_events ON stripe_webhook_events;
CREATE POLICY org_isolation_stripe_events ON stripe_webhook_events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON TABLE stripe_webhook_events TO stockroom_app;

-- Narrow SECURITY DEFINER lookups for unauthenticated Stripe webhooks:
-- returns ONLY the org_id recorded when the server created the session/subscription.
CREATE OR REPLACE FUNCTION resolve_checkout_session_org(p_session_id TEXT)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT org_id FROM checkout_sessions WHERE session_id = p_session_id LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION resolve_subscription_org(p_subscription_id TEXT)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT org_id FROM company_subscriptions WHERE stripe_subscription_id = p_subscription_id LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_checkout_session_org(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_subscription_org(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_checkout_session_org(TEXT) TO stockroom_app;
GRANT EXECUTE ON FUNCTION resolve_subscription_org(TEXT) TO stockroom_app;
