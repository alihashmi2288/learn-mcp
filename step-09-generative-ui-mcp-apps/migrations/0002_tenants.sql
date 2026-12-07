-- Step 07: Tenant tier and Hyperdrive routing metadata in D1 AUTH_DB
CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'dedicated')),
  hyperdrive_binding TEXT NOT NULL DEFAULT 'HYPERDRIVE',
  created_at INTEGER NOT NULL
);
