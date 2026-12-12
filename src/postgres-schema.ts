/**
 * Apply once as the schema administrator in a new database with pgvector available.
 * Runtime logins must be unprivileged, distinct per tenant and purpose.
 * No grants are made automatically.
 */
export const postgresSchema = `
CREATE SCHEMA dsh_app;
REVOKE ALL ON SCHEMA dsh_app FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE TABLE dsh_app.bindings (
  login name PRIMARY KEY,
  tenant text COLLATE "C" NOT NULL CHECK (length(trim(tenant)) > 0),
  purpose text NOT NULL CHECK (purpose IN ('read', 'ingest', 'workflow'))
);
ALTER TABLE dsh_app.bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_binding ON dsh_app.bindings FOR SELECT
  USING (login = session_user AND session_user = current_user);

CREATE TABLE dsh_app.passages (
  tenant text COLLATE "C" NOT NULL,
  document text COLLATE "C" NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  revision text COLLATE "C" NOT NULL,
  readers text[] COLLATE "C",
  body text NOT NULL,
  terms text[] NOT NULL,
  model text COLLATE "C",
  embedding public.vector,
  PRIMARY KEY (tenant, document, ordinal),
  CHECK ((embedding IS NULL) = (model IS NULL))
);
ALTER TABLE dsh_app.passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.passages FORCE ROW LEVEL SECURITY;
CREATE POLICY read_passages ON dsh_app.passages FOR SELECT USING (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'read')
  AND nullif(current_setting('dsh_app.reader',true),'') IS NOT NULL
  AND (readers IS NULL OR current_setting('dsh_app.reader',true) = ANY(readers))
);
CREATE POLICY ingest_passages ON dsh_app.passages FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'ingest')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'ingest')
);

CREATE TABLE dsh_app.checkpoints (
  tenant text COLLATE "C" NOT NULL,
  key text COLLATE "C" NOT NULL,
  value text COLLATE "C" NOT NULL,
  PRIMARY KEY (tenant, key)
);
ALTER TABLE dsh_app.checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.checkpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_checkpoints ON dsh_app.checkpoints FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'workflow')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'workflow')
);
`
