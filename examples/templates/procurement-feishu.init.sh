#!/bin/sh
# First-run PostgreSQL bootstrap for the procurement-feishu template.
# Runs inside the postgres:16 container (docker-entrypoint-initdb.d) with psql.
set -eu
: "${POSTGRES_USER:=postgres}"
: "${POSTGRES_DB:=procurement}"
: "${PROCUREMENT_TENANT:=demo}"
: "${PROCUREMENT_DB_PASSWORD:?set PROCUREMENT_DB_PASSWORD}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v tenant="$PROCUREMENT_TENANT" -v pw="$PROCUREMENT_DB_PASSWORD" <<'SQL'
CREATE SCHEMA dsh_app;
REVOKE ALL ON SCHEMA dsh_app FROM PUBLIC;

CREATE TABLE dsh_app.bindings (
  login name PRIMARY KEY,
  tenant text COLLATE "C" NOT NULL CHECK (length(trim(tenant)) > 0),
  purpose text NOT NULL CHECK (purpose IN ('read', 'ingest', 'workflow'))
);
ALTER TABLE dsh_app.bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_binding ON dsh_app.bindings FOR SELECT
  USING (login = session_user AND session_user = current_user);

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

CREATE ROLE procurement_workflow LOGIN PASSWORD :'pw';
INSERT INTO dsh_app.bindings (login, tenant, purpose)
  VALUES ('procurement_workflow', :'tenant', 'workflow');
GRANT USAGE ON SCHEMA dsh_app TO procurement_workflow;
GRANT SELECT ON dsh_app.bindings TO procurement_workflow;
GRANT SELECT, INSERT, UPDATE ON dsh_app.checkpoints TO procurement_workflow;
SQL
