/** Append once, as the schema owner. Give workflow roles INSERT/SELECT on
 * both tables and UPDATE only on the decision columns of model_bill_lines. */
export const postgresBillSchema = `
CREATE TABLE dsh_app.model_bill_batches (
  tenant text COLLATE "C" NOT NULL,
  period text COLLATE "C" NOT NULL,
  application text COLLATE "C" NOT NULL,
  batch_id text COLLATE "C" NOT NULL,
  fingerprint text NOT NULL,
  imported_by text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (tenant,period,application,batch_id)
);
CREATE TABLE dsh_app.model_bill_lines (
  tenant text COLLATE "C" NOT NULL,
  period text COLLATE "C" NOT NULL,
  application text COLLATE "C" NOT NULL,
  batch_id text COLLATE "C" NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 199),
  charge_id text COLLATE "C" NOT NULL,
  ref jsonb NOT NULL,
  bill_id text COLLATE "C" NOT NULL,
  provider_request_id text COLLATE "C",
  billed bigint NOT NULL CHECK (billed BETWEEN 0 AND 9007199254740991),
  estimated bigint CHECK (estimated BETWEEN 0 AND 9007199254740991),
  status text NOT NULL CHECK (status IN ('matched','conflict','difference','accepted','rejected')),
  reason text CHECK (reason IN ('MISSING_RECEIPT','NOT_DISPATCHED','IN_PROGRESS',
    'PROVIDER_MISMATCH','PENDING_DIFFERENCE','BILL_CONFLICT')),
  decided_by text,
  decided_at timestamptz,
  note text,
  PRIMARY KEY (tenant,period,application,batch_id,bill_id),
  UNIQUE (tenant,period,application,batch_id,charge_id),
  UNIQUE (tenant,period,application,batch_id,position),
  FOREIGN KEY (tenant,period,application,batch_id)
    REFERENCES dsh_app.model_bill_batches (tenant,period,application,batch_id),
  CHECK ((status='conflict') = (reason IS NOT NULL)),
  CHECK ((status IN ('accepted','rejected')) = (note IS NOT NULL)),
  CHECK ((decided_at IS NOT NULL) = (note IS NOT NULL)),
  CHECK ((decided_by IS NOT NULL) = (note IS NOT NULL))
);
CREATE UNIQUE INDEX model_bill_pending_charge ON dsh_app.model_bill_lines (tenant,period,charge_id)
  WHERE status='difference';
CREATE UNIQUE INDEX model_bill_pending_id ON dsh_app.model_bill_lines (tenant,bill_id)
  WHERE status='difference';
CREATE INDEX model_bill_history ON dsh_app.model_bill_batches (tenant,period,application,imported_at DESC);
` + ['model_bill_batches', 'model_bill_lines'].map(table => `
ALTER TABLE dsh_app.${table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.${table} FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_${table} ON dsh_app.${table} FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'workflow')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings WHERE login = session_user AND purpose = 'workflow')
);
`).join('')
