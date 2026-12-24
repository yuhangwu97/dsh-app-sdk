# Connect your ERP in 30 minutes: procurement approval with Feishu

Build a purchase-approval Agent from the `procurement-feishu` template: an employee checks a cost centre budget and submits a purchase request, `buyer` and `finance` approve in order, the Agent writes **one** purchase order to your ERP, and the team gets a Feishu approval card. The offline demo takes about 10 minutes; connecting a real ERP, approvals and receipts fits in the remaining 20.

Related: [Template guide](../examples/templates/procurement-feishu.md) · [Audit report sample](audit-report-sample.md) · [Design partners](design-partners.md) · [Template convergence](template-convergence.md) · [Tool approval](tool-approval.md) · [Inbox](inbox.md) · [Audit journal](audit.md)

> **Version.** `procurement-feishu` is new in the current `main` branch; it is **not** in the published `0.12.0` package. Build from source or use a release that includes it (`0.13.0` or later). The template uses a host-mode scripted model, so the offline demo needs no DSH runtime and no model key; Node.js 22+ works for host mode, while DSH-backed features require Node.js `^24.22.3 || >=26.13.1`.

| Minute | Task |
| --- | --- |
| 0–5 | Generate the project, install, read `README.md` |
| 5–11 | Run the offline demo (`--memory`), check the summary |
| 11–19 | Point `defineConnector` at your ERP, set env and auth |
| 19–25 | Configure reviewers, thresholds and idempotency |
| 25–28 | Verify receipts, reconciliation and audit evidence |
| 28–30 | Run the production checklist |

## 1. What you will build

The template generates a self-contained Node.js project:

| File | Purpose |
| --- | --- |
| `app.mjs` | The whole flow: storage selection, demo or real ERP, identity, approval routing, Feishu notifier, deterministic JSON output. |
| `package.json` | `npm start` (`node app.mjs`), `npm run demo` (`node app.mjs --memory`), `pg@8.23.1` and the bundled SDK archive. |
| `README.md` | The same setup, env and limits in the generated project; keep it beside the code. |
| `compose.yaml`, `db/init.sh`, `.env.example` | Local PostgreSQL 16 bootstrap and commented env template for production storage. |
| `.gitignore` | Ignores `node_modules`, `.env*` (keeps `.env.example`), `.studio`. |
| `dsh-app-sdk-<version>.tgz` | The SDK snapshot this project is pinned to; keep it. |

The flow uses the `office` preset with `defineConnector`:

1. `getBudget` reads the cost centre budget (`IT`) and revision.
2. `requestPurchase` is an approval-gated write. The default request is `2 × LAPTOP-14`, cost centre `IT`, total cap `120000` cents (CNY 1,200), quote `Q-001`.
3. `maxTotalCents <= 50000` (CNY 500) needs `buyer` only; above that, `buyer` then `finance`. The applicant `employee` cannot approve.
4. After the final approval the Agent POSTs the purchase order with the approval's idempotency key; the ERP returns `{ reference: "PO-Q-001" }` and the Agent prints a receipt, an audit summary and notification results.

This template always takes the **approval** path: even the `small` mode (buyer only) is a human approval, not an automatic write. The company's real purchase data, approvers and ERP remain yours; the demo uses synthetic identities (`employee`, `buyer`, `finance`), a local ERP stand-in and a scripted model.

## 2. Run the offline demo

From a source checkout:

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init procurement-feishu ./procurement-agent
cd procurement-agent
npm install --ignore-scripts
npm start -- --memory
```

Once a release includes the template, replace the first three commands with `npx --package=@yuhangwu97/dsh-app-sdk@<version> dsh-app init procurement-feishu ./procurement-agent`.

`npm run demo` is the same as `npm start -- --memory`. `--demo` and `PROCUREMENT_FEISHU_DEMO=1` are equivalent; `--reject`, `--small` and `--pending` match the positional modes. `npm start -- --help` prints the modes.

Expected result (default `approve`): `status: "completed"`, `receipt: { "reference": "PO-Q-001", "status": "completed" }`, five `audit` entries (`approval.pending` buyer, `approval.approved` buyer, `approval.pending` finance, `approval.approved` finance, `receipt.completed`), and three dry-run notifications (two `approval.pending`, one `run.completed`). `small` produces `PO-Q-002` with one approval. `reject` stops with no purchase order and no receipt. `pending` stops at the first approval.

The demo uses **memory** checkpoints/receipts and a deterministic clock (`2026-01-01T00:00:00.000Z`); repeated runs print identical JSON. It makes no network calls and does not read `FEISHU_WEBHOOK_URL`. The ERP is an in-process loopback stand-in; it is not a real ERP.

## 3. Connect your ERP

### Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | Production | PostgreSQL connection URL for the `dsh_app.checkpoints` store. Missing in production mode → fail closed. |
| `PROCUREMENT_TENANT` | Optional | Tenant for storage/identity, default `demo`; `[a-zA-Z0-9_-]{1,64}`; must match the database binding. |
| `PROCUREMENT_ERP_BASE_URL` | Production | HTTPS or loopback HTTP ERP base URL; missing in production fails closed. |
| `PROCUREMENT_ERP_TOKEN` | With the base URL | Bearer token for the ERP; setting the base URL without it fails closed. |
| `FEISHU_WEBHOOK_URL` | To send notifications | Feishu custom-bot webhook URL; no hardcoded URL. If unset, production notifications are skipped (`NOT_CONFIGURED`), not fatal. |
| `FEISHU_WEBHOOK_SECRET` | Optional | Feishu custom-bot signing secret. |
| `PROCUREMENT_FEISHU_DEMO` | Demo only | `1`/`true` forces the offline demo. Never set it in production. |

**Production requires both ERP variables.** In production mode (PostgreSQL storage) the template does not start the demo ERP: a missing `PROCUREMENT_ERP_BASE_URL` exits with `PROCUREMENT_ERP_BASE_URL is required for production ERP; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo`; a missing token exits with `PROCUREMENT_ERP_TOKEN is required when PROCUREMENT_ERP_BASE_URL is set`. The loopback demo ERP is used only with `--memory`/`--demo`/`PROCUREMENT_FEISHU_DEMO=1` (`--memory` overrides `DATABASE_URL`). The template does not create database tables or run migrations; provision the schema and binding first (below), or let a DBA do it.

### PostgreSQL is the production default

Production (no `--memory`/`--demo` and no `PROCUREMENT_FEISHU_DEMO=1`) requires `DATABASE_URL`; otherwise the process exits with:

```text
DATABASE_URL is required for production storage; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo
```

The store is `postgresCheckpointStore({ tenant, pool })` from `@yuhangwu97/dsh-app-sdk/postgres`, using `dsh_app.checkpoints` for checkpoints **and** receipts. It is the only PostgreSQL store export; there is no separate receipt table. The pool is a `pg.Pool` with `max: 5`, 5 s connect timeout, 10 s statement timeout and `application_name: 'procurement-feishu'`. The generated project depends on `pg@8.23.1`; install it with the SDK archive.

For a local database, the generated `compose.yaml` and `db/init.sh` create `dsh_app`, `bindings`, `checkpoints`, the non-superuser workflow role `procurement_workflow` and its tenant binding. The init script runs only when the PostgreSQL data volume is first initialised; do not re-run it on an existing database. It creates a role with a password from the environment, so treat those values as secrets.

```sh
export POSTGRES_PASSWORD='<local postgres admin password>'
export PROCUREMENT_DB_PASSWORD='<local workflow role password>'
docker compose up -d db
export DATABASE_URL="postgres://procurement_workflow:${PROCUREMENT_DB_PASSWORD}@127.0.0.1:5432/procurement"
npm start
```

For a managed or production database, ask a DBA/operator to apply the same schema and role pattern with least privilege; the application reads only `DATABASE_URL`. Do not create roles or store admin passwords in application code. The workflow login must be a `workflow`-purpose principal bound to `PROCUREMENT_TENANT`; RLS restricts it to that tenant. See [PostgreSQL knowledge and approvals](postgres.md) for the schema, bindings and grants, and [PostgreSQL HA](postgres-ha.zh-CN.md) for replicas. Changing the tenant after the binding exists requires a new database or a planned migration.

### ERP endpoints and mapping

The template's `defineConnector` mapping is in `app.mjs`:

| Operation | Method and path (relative to the base URL) | Request | Response |
| --- | --- | --- | --- |
| `getBudget` | `GET /finance/getBudget?costCenter=IT` | `Authorization: Bearer <token>` | `{ "costCenter": "IT", "availableCents": 500000, "revision": 1 }` |
| `requestPurchase` | `POST /procurement/requestPurchase` | `Authorization: Bearer <token>`, `idempotency-key: <key>`, JSON `{ sku, quantity, costCenter, maxTotalCents, quoteId }` | `201` (or `200`) with `{ "reference": "PO-Q-001" }` |
| receipt lookup | `GET /procurement/requestPurchase/receipts/{idempotencyKey}` | `Authorization: Bearer <token>` | `200 { "status": "completed", "output": { "reference": "PO-Q-001" } }`, `{ "status": "failed" }`, or `404` for unknown |

The connector sends `idempotency-key` (HTTP header names are case-insensitive) on the POST and reuses the same key in the receipt path. The ERP must persist the receipt under that key in the same transaction as the write. The Agent never retries a POST; after a lost reply it reads the receipt with the original key. `requestPurchase` rejects `401`/`403`/`404` as `DENIED` and other non-200/201 responses as `TOOL_FAILED`; reads require exactly one budget row matching `costCenter` and fail with `INVALID_OUTPUT` otherwise. Requests have a 5 s timeout, no redirects and no cookies; reads are capped at 256 KiB.

To point at your ERP, set `PROCUREMENT_ERP_BASE_URL` and `PROCUREMENT_ERP_TOKEN` and edit the two paths in `operations` if your routes differ. `defineConnector` maps only catalog operations (`getBudget`, `requestPurchase`, and the other `business` operations). For a different ERP operation, use a custom `tool()` with `approval` and `readReceipt` (see [Tool approval](tool-approval.md) and [Connector mapping](connector-mapping.md)), or `businessHttp` directly. Never put an ERP token, webhook secret or customer payload in `app.mjs`, `README.md`, logs or the audit report.

### Identity and permissions

`createProcurementIdentity(tenant)` uses `enterpriseIdentity` with a static demo directory: users `employee`, `buyer`, `finance`, all active for the tenant. It grants `getBudget` and `requestPurchase` to `employee`; `buyer` and `finance` are reviewers for `requestPurchase`. The connector's token callback returns the ERP token only for an active `employee` of the tenant. Replace this directory and these reviewers with your current staff directory and real roles before production; the demo's `employee-session`/`buyer-session`/`finance-session` tokens are synthetic and must not be accepted by a real server. See [Employee identity and access](office-identity.md).

## 4. Approval policy and idempotency

The approval route is `procurementRoutes()`:

- `requestPurchase` up to `50000` cents (CNY 500): `buyer` only.
- Above `50000` cents: `buyer`, then `finance`.
- `receiptAttempts: 1`: after a successful write, the inbox may read the original receipt once more to confirm it. A lost reply is reconciled by the original key; never resubmit the POST.

The default demo request (`120000` cents) uses both stages; `small` (`20000` cents) uses `buyer` only. The applicant is `employee`; an applicant cannot approve their own request; the reviewer must be a different active user. For a real deployment, keep the route table and thresholds in server code, not in the model prompt, and recheck reviewer identity and resource permissions on every decision. If you change the request shape, add a route stage or update the reviewer roles in `enterpriseIdentity`; the SDK's `defineApproval` rejects missing stage coverage. See [Inbox](inbox.md).

### Idempotency keys

The template passes a **business idempotency key** to `defineConnector`:

```ts
const connector = defineConnector({
  baseURL: erp.baseURL,
  token,
  authorize: identity.authorize,
  reviewer: identity.reviewer,
  // A stable business key, e.g. the quote ID. The default approval route still
  // uses the approval workflow's own run key; this key is for direct conditional writes.
  idempotencyKey: ({ quoteId }) => quoteId,
  operations: {
    getBudget: { path: '/finance/getBudget' },
    requestPurchase: {
      path: '/procurement/requestPurchase',
      receiptPath: '/procurement/requestPurchase/receipts/{idempotencyKey}',
    },
  },
})
```

`defineConnector` accepts `required` and `idempotencyKey` at the top level, or as `approval: { required, idempotencyKey }`; `businessTools`/`businessBindings` accept the same (the nested `approval` object accepts only those two keys). This connector-level business-key option is in this source tree; it is not in the published `0.12.0` package. Do not specify the same option in both forms; invalid configuration or callbacks fail closed with `INVALID_INPUT`. `required` defaults to `true`.

**Default: approval path.** With `required` omitted (or `true`), `requestPurchase` still pauses for `buyer`/`finance` and executes under the durable approval workflow. Its key is derived from the tenant, workflow name, version, run ID, owner and step (`sha256(JSON.stringify([...]))` in `src/orchestration/durable.ts`) and forwarded as `Idempotency-Key`; the `idempotencyKey` callback is validated but not called. A retry of the same approval run gets the same key; the ERP must deduplicate on it. The template's demo ERP stores the receipt once per key and returns the stored `{ reference }` on a duplicate POST. The default demo (`PO-Q-001`, two stages) is unchanged by the business-key configuration.

**Direct conditional writes.** `idempotencyKey` is used only when `required` is `false` or a predicate returns `false` for the input, for example a custom auto-approval threshold:

```ts
const connector = defineConnector({
  baseURL, token, authorize, reviewer,
  required: ({ maxTotalCents }) => maxTotalCents > 50_000,
  idempotencyKey: ({ quoteId }) => quoteId,
  operations: { /* getBudget, requestPurchase */ },
})
```

A below-threshold request then writes directly (no durable approval record) using the business key. The SDK derives `idempotencyKey = sha256(JSON.stringify(["business", tenant, scope, tool, businessKey]))` and a UUID-shaped run ID; retries with the same business key share one write, and two same-args purchase orders with different `quoteId`s remain two writes. Above the threshold, the request still takes the approval path and its durable key. The callback receives parsed input and the principal; return a non-empty string matching `^[A-Za-z0-9][A-Za-z0-9._:@/#+-]{0,255}$` (for example `input.quoteId`). Invalid declarations or callback results throw `INVALID_INPUT` and never execute.

If you omit `idempotencyKey` for a direct write, the SDK keeps the args-hash fallback for compatibility but emits `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` once per scope+tool in development (`NODE_ENV !== "production"`); in production the fallback is silent. Two legitimate same-args purchase orders can then merge into one write. Give a business key to every direct write. See [Tool approval](tool-approval.md) and [Connector mapping](connector-mapping.md).

For a custom `tool()` (not a catalog connector), the same option is `approval.idempotencyKey`; `approval.required` and `approval.idempotencyKey` live inside the tool's `approval` block. The template itself uses the connector form above and does not replace its catalog tools with a custom `tool()`.

The approval path key and the business key are different derivations; do not mix them. The downstream ERP should treat the key as an opaque string and make the (write, receipt) pair atomic.

## 5. Receipts, reconciliation and audit evidence

**Receipt.** On success the summary contains `receipt: { reference: "PO-Q-001", status: "completed" }`; `reference` comes from the ERP's POST response. On rejection or pending approval `receipt` is `null`. The ERP's receipt lookup must return the standard envelope (`{ status: "completed", output: { reference } }`), `{ status: "failed" }`, or `404` for unknown; the template's demo ERP follows that envelope.

**Reconciliation.** The template's local demo covers the happy path, rejection and pending modes; it does not include a `lost-reply` mode. For your ERP, make the write commit the receipt atomically under the idempotency key, then drop or corrupt the response in a staging drill. The approval record remains `running`; use the inbox/app to reconcile with the original key:

```js
// The original attempt has stopped. Do not POST again.
const item = await app.inbox.get('finance-session', runId)
if (item.status === 'running') {
  await app.inbox.review('finance-session', runId, { decision: 'reconcile' })
}
```

`receiptAttempts: 1` also asks the inbox to confirm the receipt after a successful write. A `null`/`404`/timeout result leaves the outcome unknown: keep the original claim and query the same key again later; only an authoritative terminal failure is `failed`. Never create a second approval or resubmit the write. See [Inbox](inbox.md) and the lost-reply flow in [Replenishment](replenishment.md) or [Returns](../examples/templates/returns.mjs). Some existing examples (`examples/tool-approval.mjs lost-reply`, `examples/templates/replenishment.mjs` lost-reply/all modes) demonstrate the pattern offline.

**Audit evidence.** The template's `audit` array is a **local summary**, not the signed SDK audit journal: it lists `approval.pending`, `approval.approved`, `approval.rejected` and `receipt.completed` with the quote ID, stage, reviewer and reference, but no timestamps (the same summary is printed in production) and no signatures. In production, add the tenant audit journal for tamper-evident evidence: wire `createAuditJournal` into `createTenantGateway` (with `onAudit` to capture the request ID; see [Audit journal](audit.md)) or `createApp({ audit })` and obtain the request ID from `journal.read(...)`; validate the approval and receipt against the business system, then call `journal.record(...)` with `kind: "approval"` and `kind: "receipt"`. The journal fingerprints users, tools and references, and excludes prompts, arguments and raw receipts; use the [audit report sample](audit-report-sample.md) to join it with Studio approvals/events and your receipt record. The template's `notifications` array records each attempt as dry-run, delivered, skipped, or failed (`delivered: false` with a code); it is best-effort evidence, not an approval record.

**Feishu.** Production reads `FEISHU_WEBHOOK_URL` and optional `FEISHU_WEBHOOK_SECRET`; no URL is hardcoded. The notifier builds a Feishu interactive card from `notificationEvents.approvalPending` (`approval.pending`), `runCompleted` (`run.completed`, includes the receipt reference) and `system` (rejection). Sends use the SDK `notifyChannel({ kind: 'feishu', format: 'card' })` with `retries: 1` and a 5 s timeout. Missing config or a send failure only sets `skipped`/`delivered: false` and a fixed code in `notifications`; it never blocks the approval or the purchase-order write. In the offline demo every notification is a deterministic dry-run card preview (`dryRun: true`, fixed `at` and IDs). Treat the webhook URL and signing secret as bot credentials: inject them from a secret manager, never print them, and never put them in `app.mjs` or a ticket.

## 6. Production checklist

- [ ] Use a release that includes `procurement-feishu` (or build the source), and keep `dsh-app-sdk-<version>.tgz` beside `package.json`.
- [ ] Provision PostgreSQL: `dsh_app` schema, `bindings`, `checkpoints`, a workflow-only login bound to `PROCUREMENT_TENANT`, and least-privilege grants. Do not run `db/init.sh` on an existing database.
- [ ] Set `DATABASE_URL` (secret manager); verify the tenant matches the binding; do not set `PROCUREMENT_FEISHU_DEMO` or pass `--memory`/`--demo`.
- [ ] Set `PROCUREMENT_ERP_BASE_URL` and `PROCUREMENT_ERP_TOKEN`; verify the ERP paths, request/response mapping and receipt envelope; do not rely on the local demo ERP.
- [ ] Replace the static demo directory and `employee-session`/`buyer-session`/`finance-session` tokens with your real login and staff directory; keep applicant and reviewer identities separate.
- [ ] Review thresholds (`50000` cents), stage order (`buyer` → `finance`), `receiptAttempts` and group/role scope with finance/procurement.
- [ ] Make the ERP write and receipt atomic under the idempotency key; run a lost-reply drill; confirm one write and one receipt lookup; never retry a POST blindly.
- [ ] Set `FEISHU_WEBHOOK_URL` and, if used, `FEISHU_WEBHOOK_SECRET`; review the card recipients and content; verify a missing webhook only skips notifications.
- [ ] Add the signed audit journal (`createAuditJournal`) and a retained export of the [audit report](audit-report-sample.md); define retention, backup and archive with the partner.
- [ ] Configure backups/restore for `dsh_app.checkpoints`, TLS, origin/host restrictions, log redaction, monitoring for `MISSING_RECEIPT`/uncertain writes and an on-call owner.
- [ ] Test in staging with production-like settings; get a real reviewer to approve one low-value write; then enable production.

## 7. Troubleshooting

| Symptom | Check |
| --- | --- |
| `NOT_CONFIGURED · DATABASE_URL is required...` | Set `DATABASE_URL`, or use `--memory`/`--demo` only for the offline demo. Ensure `PROCUREMENT_FEISHU_DEMO` is not set in production. |
| `NOT_CONFIGURED · PostgreSQL storage requires the pg package` | Run `npm install --ignore-scripts`; the generated project depends on `pg@8.23.1`. |
| `NOT_CONFIGURED · PostgreSQL storage is not available` | Check the URL, database reachability, the workflow login/password, `dsh_app` tables, the `bindings` row for `PROCUREMENT_TENANT`, and the `workflow` purpose. |
| `NOT_CONFIGURED · PROCUREMENT_ERP_TOKEN is required...` | Set the token when `PROCUREMENT_ERP_BASE_URL` is set; both are server-side secrets. |
| `DENIED` from a tool | Check the session identity, the tenant, the `enterpriseIdentity` grant, the connector token callback and whether the caller is an active `employee`. |
| `INVALID_OUTPUT` or `TOOL_FAILED` from the ERP | Check the budget response fields, the POST response `{ reference }`, the receipt envelope `{ status, output }`, status codes, and the 5 s timeout. |
| Approval stays pending | Check `inbox.get`, the current stage, the reviewer session (`buyer`/`finance`), stage order and route coverage. The applicant cannot approve their own request. |
| `running`/`MISSING_RECEIPT` after a write | Do not resubmit. Query the ERP receipt with the original idempotency key, then reconcile the original approval; verify only one purchase order exists. |
| Feishu notification `skipped` or `delivered: false` | Check `FEISHU_WEBHOOK_URL`/`FEISHU_WEBHOOK_SECRET`, the Feishu bot host/path and network; approval and receipt are independent of notification success. |
| `dsh-app init procurement-feishu` says invalid input | The template is new in `main`/`0.13.0`; `0.12.0` does not include it. Use a source build or a release that includes it. |
| `NOT_CONFIGURED · PROCUREMENT_ERP_BASE_URL is required for production ERP...` | Set `PROCUREMENT_ERP_BASE_URL` and `PROCUREMENT_ERP_TOKEN`; the loopback demo ERP is used only with `--memory`/`--demo`/`PROCUREMENT_FEISHU_DEMO=1` (`--memory` overrides `DATABASE_URL`). |

## 8. Limits and next steps

- No real ERP, Feishu bot, reviewer or model is contacted by the demo. The scripted model and the local ERP are synthetic; the Feishu dry-run prints a deterministic card preview, not a sent message.
- The template's `audit` array is a local summary, not a signed audit journal; add `createAuditJournal` for tamper-evident evidence. Its `notifications` are best-effort delivery records.
- The demo ERP is not a reference ERP implementation; it only demonstrates one write and a receipt envelope. The idempotency, receipt and audit rules are the integration contract you must reproduce in the real system.
- The template has no `lost-reply` mode; use the inbox `reconcile` flow, [Replenishment](replenishment.md) or [Returns](../examples/templates/returns.mjs) for a lost-reply drill, and test your own ERP's receipt lookup.
- Next: [Audit report sample](audit-report-sample.md) for the evidence page, [Design partners](design-partners.md) for a staging-first pilot, and [Template convergence](template-convergence.md) for the primary/secondary template order.
