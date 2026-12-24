# Write recipes + mock ERP sandbox

Declarative **write recipes** for common business systems + a local, deterministic
mock ERP sandbox. This is a **contract-skeleton library**: every recipe is marked
`"status": "contract-skeleton"` and `"verified": false` and is **not verified**
against a real SAP/NetSuite/Dynamics/Salesforce/金蝶/用友/钉钉/企微/飞书/Jira/
ServiceNow/payment tenant or API. Paths, fields, auth, statuses and receipt
lookups are typical mappings and must be adapted to your vendor API version.

The recipes contain **no credentials, secrets or URLs**. The host injects
authenticated headers at runtime and owns authorization, reviewer identity and any
multi-step approval chain.

## Library

| Recipe id | System | Example write tools | Business key field(s) | Approval policy |
| --- | --- | --- | --- | --- |
| `sap-s4hana` | SAP S/4HANA | `sap.purchaseOrder.create`, `sap.purchaseOrder.approve` | `purchaseOrderId` | always; manager → finance chain; high-value dual-control metadata |
| `netsuite` | Oracle NetSuite | `netsuite.purchaseOrder.create`, `netsuite.vendorBill.create` | `purchaseOrderId`, `vendorBillId` | always; manager → finance chain; high-value dual-control metadata |
| `dynamics` | Microsoft Dynamics 365 | `dynamics.salesOrder.create`, `dynamics.invoice.create` | `orderId`, `invoiceId` | always; manager → finance chain; high-value dual-control metadata |
| `salesforce` | Salesforce | `salesforce.opportunity.update`, `salesforce.order.create` | `opportunityId`, `orderId` | always; manager; high-value dual-control metadata |
| `kingdee` | 金蝶 Kingdee | `kingdee.purchaseOrder.create`, `kingdee.payment.create` | `billNo`, `paymentNo` | always; manager → finance; dual-control metadata |
| `yonyou` | 用友 Yonyou | `yonyou.purchaseOrder.create`, `yonyou.payment.create` | `billNo`, `paymentNo` | always; manager → finance; dual-control metadata |
| `dingtalk-approval` | 钉钉审批 | `dingtalk.approval.create`, `dingtalk.approval.cancel` | `requestId` | always; manager; target system is itself an approval workflow |
| `wecom-approval` | 企微审批 | `wecom.approval.create`, `wecom.approval.cancel` | `requestId` | always; manager; target system is itself an approval workflow |
| `feishu-approval` | 飞书审批 | `feishu.approval.create`, `feishu.approval.cancel` | `requestId` | always; manager; target system is itself an approval workflow |
| `jira-servicenow` | Jira / ServiceNow | `jira.change.create`, `servicenow.change.create`, `servicenow.incident.create`, `servicenow.request.create` | `changeId`, `incidentId`, `requestId` | always; manager; CAB/change chain is host metadata |
| `payment-refund` | Payment / Refund | `payment.refund.create`, `payment.payout.create` | `refundId`, `payoutId` | threshold: > 5,000 cents requires approval; > 500,000 declares finance/dual-control escalation |

Each recipe also has a read-only list tool (e.g. `sap.purchaseOrder.list`) that
executes after authorization with no approval, receipt or idempotency key.

Each recipe lives as JSON in this directory (`<id>.json`). The same validated data
is compiled into `guardrails/src/recipes.ts` (`WRITE_RECIPES`); the test
`test/guardrails-recipes.test.mjs` asserts the JSON files and built-ins match.

### Recipe contract

- Recipe: `{ id, name, system, version, status: 'contract-skeleton', verified: false, description, risk: { level, reasons }, approval, sandbox: { supported: true, basePath, lostReply, notes }, tools, notes }`.
- Tool: `{ name, description, operation: 'create'|'update'|'list'|'approve'|'cancel', readOnly, write, method: 'GET'|'POST'|'PATCH', path, input: [{ name, type: 'string'|'integer'|'number'|'boolean', required, description, maxLength?, min?, max? }], idempotencyKey?: { field, description }, receipt?: { method: 'GET', path, statusField, outputField, idField, statusMap: { completed[], failed[], pending[] } }, notes? }`.
- Write tools require `idempotencyKey` (the field must be one of the tool inputs) and a `receipt` contract; read-only tools must not declare them. `write = !readOnly`, `operation: 'list'` is read-only, `create` uses `POST`, `update` uses `PATCH`; `update/approve/cancel` paths contain `{idempotencyKey}`.
- `receipt.statusMap` lists system statuses mapped to `completed`, `failed`, `pending`; unknown statuses/404/errors leave the kernel receipt pending (reconcile returns `null`). Write `execute` maps `completed` to the receipt output field, `failed` to a known-failure `TOOL_FAILED`, and unknown/pending to an unknown `TOOL_FAILED` (kernel keeps the receipt pending for reconcile).
- Approval: `mode: 'always'` requires approval for every write (`required` returns `true`); `mode: 'threshold'` requires approval only when a threshold matches (missing/non-numeric threshold field fails closed as required). `reviewerRoles` are role labels (not host users) used when the host supplies a role lookup; `chain` and `dualControl` are host escalation metadata — the kernel supports one approval step, so multi-reviewer chains/dual control must be implemented by the host (e.g. via `reviewer`/routing or multiple approvals).
- Strict validation: unknown keys, duplicate names/fields/statuses, bad paths (`..`, absolute URLs, placeholders in create), unknown operation/method combinations, secrets/URLs in recipe strings, oversized files (> 256 KiB) and non-contract-skeleton/verified recipes fail with `INVALID_INPUT` before any tool runs.

## Adapter

```ts
import {
  createRecipeTool,
  createRecipeTools,
  createWriteGuardrail,
  createMemoryReceiptStore,
  getRecipe,
} from '@yuhangwu97/dsh-app-guardrails'
import { startMockErp } from '../../examples/guardrails/mock-erp.mjs'

const mock = await startMockErp() // local loopback only; never calls a real ERP
const guardrail = createWriteGuardrail({
  tenant: 'shop',
  receiptStore: createMemoryReceiptStore(),
  tools: createRecipeTools(getRecipe('payment-refund'), {
    baseURL: mock.baseURL, // loopback only unless allowRemote: true
    headers: { Authorization: 'Bearer ' + process.env.ERP_TOKEN }, // host-injected; never audited
    authorize: (principal, input) => principal.tenant === 'shop' && canRefund(principal, input),
    reviewerRoles: (who) => (who.user === 'manager' ? ['manager'] : []),
  }),
})
```

`createRecipeTool(recipe, toolName, options)` returns one kernel `GuardrailTool`;
`createRecipeTools(recipe, options)` returns all tools in the recipe.
`options`: `baseURL` (required; `http:`/`https:`; loopback only unless
`allowRemote: true`; credentials/search/hash rejected), `fetch` (injectable,
default global fetch), `authorize` (host predicate; **default denies**), `reviewer`
(host predicate; overrides role lookup), `reviewerRoles` (maps a reviewer to role
label(s) matched against `recipe.approval.reviewerRoles`), `summary` (reviewer summary
override; default names the tool/system and business key), `headers` (host auth
headers; `idempotency-key`, `x-mock-lost-reply`, `host` and `content-length` are
reserved/rejected; never audited), `lostReply` (mock helper: boolean or
`(input, tool) => boolean`; adds `x-mock-lost-reply: 1`), `idempotencyKey` (optional
business-key override), `allowRemote` (explicit opt-in for non-loopback base URLs).

Mapping to the kernel:

- Read tool → `readOnly: true`, `destructive: false`, `execute` GETs the list path
  after `authorize`; no approval/receipt.
- Write tool → `destructive: true`, `approval.idempotencyKey` reads the recipe
  business field (or override), `approval.required` comes from the recipe threshold
  policy, `approval.reviewer` from options/reviewer roles, `approval.summary` from
  options/default; `execute` POST/PATCHes with `Idempotency-Key` and maps the
  receipt; `reconcile` GETs the receipt path and returns completed/failed/`null`.
- Kernel receipt key includes tenant/tool/business key; the raw business key is sent
  to the ERP as `Idempotency-Key` (not audited; audit carries only the hashed
  kernel receipt key). The host must ensure the downstream ERP scopes idempotency by
  tenant/account when multiple tenants share one endpoint.
- Kernel same-key/different-args mismatch rejection and `knownFailure` apply; unknown
  write replies stay pending and are resolved only by read-only reconcile (never
  resubmitted).

## Mock ERP sandbox

`examples/guardrails/mock-erp.mjs` is an offline, deterministic `node:http`
in-memory server used by the tests/examples; it never calls a real ERP:

- `startMockErp({ port?: 0, host?: '127.0.0.1' })` → `{ server, port, baseURL, store, close() }`.
- Endpoints per recipe base path: `POST <base>/<collection>` create (requires
  `Idempotency-Key`; same key replays the stored record), `PATCH <base>/<collection>/<key>`
  update (same key replays), `GET <base>/<collection>` list (optional `?status=`),
  `GET <base>/<collection>/<key>` receipt (404 when absent),
  `POST <base>/<collection>/<key>/approve` (status `approved`; 409 if failed),
  `POST <base>/<collection>/<key>/cancel` (status `cancelled`).
- `x-mock-lost-reply: 1` commits/stores the record and drops the socket reply (lost
  reply); `x-mock-status: completed|pending|failed` sets the stored status;
  `x-mock-status` is for sandbox tests only. Errors/unknown statuses are
  `not_found`/`failed`/`method_not_allowed`.
- CLI: `node examples/guardrails/mock-erp.mjs --port 0` prints `{ok, port, baseURL}`
  and serves until SIGINT/SIGTERM; `--demo` runs a loopback create/receipt/approve/list
  demo and exits with `{ok, port, baseURL, demo}`.

## Limitations (honest)

- **Not real vendor verification**: all recipes are contract skeletons with typical
  paths/fields/status mappings; no real SAP/NetSuite/Dynamics/Salesforce/金蝶/用友/
  钉钉/企微/飞书/Jira/ServiceNow/payment API, tenant, credential, OAuth flow, version
  or error/receipt format was tested. Adapt and verify against your vendor API before
  production use.
- **No real credentials/secrets in recipes**: host injects headers; the adapter never
  logs/audits headers; use a fetch wrapper for dynamic auth if needed.
- **Approval chain/dual control** beyond one kernel approval is host metadata/design,
  not enforced by the kernel; `reviewerRoles` requires host role lookup; owner and
  tenant separation are enforced by the kernel.
- **Mock is single-tenant and in-memory**: it dedupes by raw `Idempotency-Key` per
  collection path across tenants; kernel receipt keys are tenant-scoped, but a real
  multi-tenant ERP must scope idempotency by tenant/account. Mock has no TTL,
  persistence, auth, retries, rate limits or real vendor validation; `store` is
  in-memory and resets on restart.
- **Network/SSRF**: the adapter restricts `baseURL` to loopback unless `allowRemote:
  true` is explicitly set; it still does not implement a general SSRF allowlist,
  redirect following (`redirect: 'error'`), proxy support or TLS pinning; the mock is
  loopback-only.
- **Bounds**: recipe files ≤ 256 KiB; arguments are validated against the recipe's
  input fields and the kernel's 8 KiB/16 KiB limits; responses > 64 KiB are rejected;
  receipt output must be a successful mapped output or reconcile stays pending.
- **No auto-reconcile**: unknown/lost replies stay pending until the host calls
  `reconcile`; no background worker.
- **Not shipped as separate package exports yet**: recipes are exported from the
  guardrails root entry (`WRITE_RECIPES`, `createRecipeTool`, `createRecipeTools`,
  `parseRecipe`, `loadRecipeFile`, `loadRecipes`, `getRecipe`, `recipeCatalog`) but
  the JSON files under `guardrails/recipes/` are reference data; package `files`/
  exports wiring for the JSON directory is owned by the release owner (see
  `docs/guardrails-package.md`).
