import { createHash } from 'node:crypto'
import { AppError } from '../contracts/errors.js'

// Visible in the finance audit trail. The host supplies public aliases only.
export function settlementCode(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 160) throw new AppError('INVALID_INPUT')
  const code = value
  if (!/^[\p{L}\p{N}_.:-]+$/u.test(code) ||
      /^(?:sk[-_]|gh[pousr]_|github_pat_|eyJ|bearer:|basic:|(?:AKIA|ASIA)[A-Z0-9]{16}$)/i.test(code)) throw new AppError('INVALID_INPUT')
  return code
}

export type SettlementScope = Readonly<{ supplier: string; account: string }>

/** The same key as the checkpoint ledger. Changing modes must never silently
 * allow an unconfigured or older worker to settle an enrolled period. */
export function settlementPeriod(tenant: string, period: string, scope?: SettlementScope) {
  const key = 'budget.v1.' + createHash('sha256').update(JSON.stringify([tenant, period])).digest('hex')
  if (scope === undefined) return { key, value: JSON.stringify({ postgresModelCosts: 1 }) }
  if (!scope) throw new AppError('INVALID_INPUT')
  const supplier = settlementCode(scope.supplier)
  const account = settlementCode(scope.account)
  return { key, value: JSON.stringify({
    postgresModelCosts: 2, supplier, account, currency: 'CNY',
  }) }
}

/** Apply once to existing per-call PostgreSQL ledgers. New installations
 * already include this migration in postgresModelLedgerSchema. */
export const postgresSettlementMigration = `
ALTER TABLE dsh_app.model_bill_batches
  ADD COLUMN supplier text COLLATE "C",
  ADD COLUMN supplier_account text COLLATE "C",
  ADD COLUMN statement_sha256 text COLLATE "C",
  ADD CONSTRAINT model_bill_source_complete CHECK (
    (supplier IS NULL AND supplier_account IS NULL AND statement_sha256 IS NULL) OR
    (supplier IS NOT NULL AND supplier_account IS NOT NULL AND statement_sha256 IS NOT NULL AND
      statement_sha256 ~ '^[0-9a-f]{64}$')
  );
ALTER TABLE dsh_app.model_bill_lines
  DROP CONSTRAINT model_bill_lines_status_check,
  ADD COLUMN source_scope text COLLATE "C",
  ADD COLUMN source_usage jsonb,
  ADD CONSTRAINT model_bill_lines_status_check CHECK (
    status IN ('matched','conflict','difference','pending_review','accepted','rejected')
  ),
  ADD CONSTRAINT model_bill_lines_source_check CHECK (
    (source_scope IS NULL AND source_usage IS NULL AND status <> 'pending_review') OR
    (source_scope IS NOT NULL AND source_usage IS NOT NULL AND provider_request_id IS NOT NULL AND
     jsonb_typeof(source_usage)='object')
  );
DROP INDEX dsh_app.model_bill_pending_charge;
DROP INDEX dsh_app.model_bill_pending_id;
CREATE UNIQUE INDEX model_bill_pending_charge ON dsh_app.model_bill_lines (tenant,period,charge_id)
  WHERE status IN ('difference','pending_review');
CREATE UNIQUE INDEX model_bill_pending_id ON dsh_app.model_bill_lines (tenant,bill_id)
  WHERE status IN ('difference','pending_review');
CREATE UNIQUE INDEX model_bill_supplier_once
  ON dsh_app.model_bill_lines (tenant,source_scope,provider_request_id)
  WHERE source_scope IS NOT NULL AND status IN ('difference','pending_review','accepted');
CREATE FUNCTION dsh_app.protect_bill_decision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
DECLARE
  maker text;
  formal boolean;
  paid boolean;
BEGIN
  SELECT imported_by, statement_sha256 IS NOT NULL INTO STRICT maker, formal
    FROM dsh_app.model_bill_batches
    WHERE tenant=NEW.tenant AND period=NEW.period AND application=NEW.application AND batch_id=NEW.batch_id;
  IF formal <> (NEW.source_scope IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid statement scope' USING ERRCODE='23514';
  END IF;
  IF NOT formal THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status IN ('accepted','rejected')
       OR (NEW.status='pending_review' AND NEW.estimated IS DISTINCT FROM NEW.billed)
       OR (NEW.status='difference' AND NEW.estimated IS NOT DISTINCT FROM NEW.billed) THEN
      RAISE EXCEPTION 'Invalid initial review state' USING ERRCODE='23514';
    END IF;
  ELSIF OLD.status NOT IN ('difference','pending_review') OR NEW.status NOT IN ('accepted','rejected')
     OR NEW.decided_by IS NULL OR btrim(NEW.decided_by) IN ('',maker) OR btrim(NEW.note)='' THEN
    RAISE EXCEPTION 'Invalid financial review' USING ERRCODE='23514';
  END IF;
  IF NEW.status IN ('matched','accepted') THEN
    SELECT EXISTS (
      SELECT 1 FROM dsh_app.model_costs
      WHERE tenant=NEW.tenant AND period=NEW.period AND application=NEW.application AND charge_id=NEW.charge_id
        AND bill_id=NEW.bill_id AND billed=NEW.billed AND provider_request_id=NEW.provider_request_id
    ) INTO paid;
    IF NOT paid THEN RAISE EXCEPTION 'Missing settlement' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$guard$;
CREATE TRIGGER protect_bill_decision BEFORE INSERT OR UPDATE ON dsh_app.model_bill_lines
  FOR EACH ROW EXECUTE FUNCTION dsh_app.protect_bill_decision();
`
