/** Apply once as the schema owner after postgresConsoleSchema or postgresSchema.
 * Runtime requests use the existing tenant-bound workflow role, never the owner. */
export const postgresModelCostSchema = `
CREATE TABLE dsh_app.model_costs (
  tenant text COLLATE "C" NOT NULL,
  period text COLLATE "C" NOT NULL,
  charge_id text COLLATE "C" NOT NULL,
  entry_id bigint GENERATED ALWAYS AS IDENTITY,
  application text COLLATE "C" NOT NULL,
  department text NOT NULL,
  actor text NOT NULL,
  provider text NOT NULL,
  request_id text COLLATE "C" NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  node_id text COLLATE "C" NOT NULL,
  model text NOT NULL,
  rates jsonb CHECK (jsonb_typeof(rates) = 'object'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  interrupted_at timestamptz,
  observation text NOT NULL DEFAULT 'pending' CHECK (observation IN ('pending','not_dispatched','observed')),
  provider_request_id text COLLATE "C",
  response_model text,
  input_tokens bigint,
  output_tokens bigint,
  cache_read_tokens bigint,
  estimated bigint CHECK (estimated BETWEEN 0 AND 9007199254740991),
  billed bigint CHECK (billed BETWEEN 0 AND 9007199254740991),
  bill_id text COLLATE "C",
  status text GENERATED ALWAYS AS (
    CASE WHEN observation = 'not_dispatched' THEN 'not_dispatched'
         WHEN billed IS NOT NULL THEN 'billed'
         WHEN estimated IS NOT NULL THEN 'estimated'
         ELSE 'unknown' END
  ) STORED,
  PRIMARY KEY (tenant, period, charge_id),
  UNIQUE (tenant, application, request_id, revision, node_id),
  CHECK ((input_tokens IS NULL) = (output_tokens IS NULL)),
  CHECK (input_tokens > 0 AND output_tokens > 0 AND input_tokens + output_tokens <= 9007199254740991),
  CHECK (cache_read_tokens IS NULL OR (input_tokens IS NOT NULL AND cache_read_tokens BETWEEN 0 AND input_tokens)),
  CHECK (estimated IS NULL OR (input_tokens IS NOT NULL AND rates IS NOT NULL)),
  CHECK (observation = 'observed' OR
    (input_tokens IS NULL AND provider_request_id IS NULL AND response_model IS NULL AND interrupted_at IS NULL)),
  CHECK (interrupted_at IS NULL OR (input_tokens IS NULL AND provider_request_id IS NULL AND response_model IS NULL)),
  CHECK (CASE observation
    WHEN 'pending' THEN billed IS NULL AND bill_id IS NULL
    WHEN 'not_dispatched' THEN billed IS NOT DISTINCT FROM 0 AND bill_id IS NULL
    ELSE (billed IS NULL) = (bill_id IS NULL) END)
);
CREATE UNIQUE INDEX model_cost_bill ON dsh_app.model_costs (tenant, bill_id) WHERE bill_id IS NOT NULL;
CREATE INDEX model_cost_period ON dsh_app.model_costs (tenant, period, entry_id DESC);
CREATE INDEX model_cost_application ON dsh_app.model_costs (tenant, period, application, entry_id DESC);
CREATE INDEX model_cost_status ON dsh_app.model_costs (tenant, period, status, entry_id DESC);
ALTER TABLE dsh_app.model_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.model_costs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_model_costs ON dsh_app.model_costs FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'workflow')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'workflow')
);
`
