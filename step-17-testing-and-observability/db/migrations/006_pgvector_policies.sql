-- Step 08: pgvector extension, policy_documents, policy_passages, product descriptions, HNSW indexes, and Forced RLS

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line >= 1),
  content TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents(org_id, document_id) ON DELETE CASCADE
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- HNSW cosine indexes for large-scale vector search
CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_products_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops);

-- Block TRUNCATE for all roles (RLS does not apply to TRUNCATE)
DROP TRIGGER IF EXISTS trg_prevent_truncate ON public.policy_documents;
CREATE TRIGGER trg_prevent_truncate
  BEFORE TRUNCATE ON public.policy_documents
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate();

DROP TRIGGER IF EXISTS trg_prevent_truncate ON public.policy_passages;
CREATE TRIGGER trg_prevent_truncate
  BEFORE TRUNCATE ON public.policy_passages
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate();

-- Least-privilege grants for stockroom_app
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_documents, public.policy_passages TO stockroom_app;
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM PUBLIC, stockroom_app;

-- Enable AND Force Row-Level Security on policy_documents and policy_passages
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.policy_documents;
CREATE POLICY tenant_isolation ON public.policy_documents
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.policy_passages;
CREATE POLICY tenant_isolation ON public.policy_passages
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
