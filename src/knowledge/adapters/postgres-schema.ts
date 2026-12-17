const namespace = `
CREATE SCHEMA dsh_app;
REVOKE ALL ON SCHEMA dsh_app FROM PUBLIC;
`
const bindings = `CREATE TABLE dsh_app.bindings (
  login name PRIMARY KEY,
  tenant text COLLATE "C" NOT NULL CHECK (length(trim(tenant)) > 0),
  purpose text NOT NULL CHECK (purpose IN ('read', 'ingest', 'workflow'))
);
ALTER TABLE dsh_app.bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_binding ON dsh_app.bindings FOR SELECT
  USING (login = session_user AND session_user = current_user);

`
const checkpoints = `CREATE TABLE dsh_app.checkpoints (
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

/** Fresh databases for the console and workflow store only. No vector extension. */
export const postgresConsoleSchema = namespace + bindings + checkpoints

/**
 * Apply once as the schema administrator in a new database with pgvector available.
 * Runtime logins must be unprivileged, distinct per tenant and purpose.
 * No grants are made automatically.
 */
export const postgresSchema = namespace + `CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

` + bindings + `CREATE TABLE dsh_app.passages (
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

` + checkpoints

/**
 * Optional offline migration. Apply once in its own transaction as an administrator
 * who can read all passages. Grant the new table separately before resuming traffic.
 * Keep postgresSchema unchanged for existing installations with a pinned digest.
 */
export const postgresKeywordIndex = `
LOCK TABLE dsh_app.passages IN SHARE ROW EXCLUSIVE MODE;
DO $check$
BEGIN
  IF pg_catalog.row_security_active('dsh_app.passages'::regclass) THEN
    RAISE EXCEPTION 'Keyword backfill requires visibility of all passages';
  END IF;
END
$check$;

CREATE TABLE dsh_app.passage_terms (
  tenant text COLLATE "C" NOT NULL,
  document text COLLATE "C" NOT NULL,
  ordinal integer NOT NULL,
  term_hash uuid NOT NULL,
  PRIMARY KEY (tenant, term_hash, document, ordinal),
  FOREIGN KEY (tenant, document, ordinal)
    REFERENCES dsh_app.passages (tenant, document, ordinal) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX passage_terms_parent ON dsh_app.passage_terms (tenant, document, ordinal);
ALTER TABLE dsh_app.passage_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.passage_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY visible_terms ON dsh_app.passage_terms FOR SELECT USING (
  EXISTS (SELECT 1 FROM dsh_app.passages p
          WHERE p.tenant=passage_terms.tenant AND p.document=passage_terms.document
            AND p.ordinal=passage_terms.ordinal
          -- Retain a per-key ACL check instead of hashing the entire tenant.
          OFFSET 0)
);
CREATE POLICY ingest_terms ON dsh_app.passage_terms FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'ingest')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'ingest')
);

-- Fixed-size keys allow arbitrarily long tokens. The read query checks the original
-- terms for exact equality, so a collision cannot add a hit or change its score.
INSERT INTO dsh_app.passage_terms (tenant,document,ordinal,term_hash)
SELECT DISTINCT tenant,document,ordinal,md5(term)::uuid
FROM dsh_app.passages CROSS JOIN LATERAL unnest(terms) term;

CREATE FUNCTION dsh_app.refresh_passage_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $body$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM dsh_app.passage_terms
      WHERE tenant = NEW.tenant AND document = NEW.document AND ordinal = NEW.ordinal;
  END IF;
  INSERT INTO dsh_app.passage_terms (tenant,document,ordinal,term_hash)
    SELECT DISTINCT NEW.tenant, NEW.document, NEW.ordinal, md5(term)::uuid
    FROM unnest(NEW.terms) term;
  RETURN NEW;
END
$body$;
CREATE TRIGGER refresh_passage_terms AFTER INSERT OR UPDATE OF terms ON dsh_app.passages
  FOR EACH ROW EXECUTE FUNCTION dsh_app.refresh_passage_terms();
ANALYZE dsh_app.passage_terms;
`
