# @yuhangwu97/dsh-app-guardrails

Framework-agnostic **write guardrail kernel** for agent tools: **authorize → approve → execute(business idempotency key) → reconcile → receipt/audit**.

It is an **independent package**: no DSH runtime and no `@yuhangwu97/dsh-app-sdk` dependency. The root entry is self-contained; the MCP adapter lives in `./mcp` and adds `@modelcontextprotocol/client` 2.2.0; the HTTP sidecar/OpenAPI gateway lives in `./http` (self-contained `node:http`, spec in `guardrails/openapi.json`); the Write-Safe conformance suite lives in `./conformance`; optional real/structural adapters live in `./adapters/*`.

Status: **0.13.0, independent package ready for release integration; not published yet.** The core SDK in this repository is still 0.12.0 until the release branch bumps versions. **Real-framework evidence (offline):** the Vercel AI SDK adapter is tested with real `ai@7.1.20` (`tool()` + `generateText` + `MockLanguageModelV4`); the LangGraph node adapter is tested with real `@langchain/langgraph@1.8.2` (`StateGraph` + `interrupt()` + `Command(resume)`); Mastra and Dify remain structural-only (see the verification matrix below). See [docs/guardrails-package.md](../docs/guardrails-package.md) for release/publish wiring notes and limitations, and [docs/write-guardrail-kernel.md](../docs/write-guardrail-kernel.md) for the framework-agnostic spec.

## Why

Agents write to business systems. Approvals alone do not prevent duplicate writes after a timeout or lost reply, unapproved execution paths, unreconciled unknowns, secret/PII leaks in logs, or cross-tenant access. This package makes the write path explicit:

- **Authorize first** with an authenticated host principal (`{tenant, user}`); tenant is the isolation boundary.
- **Approve writes by default**; the owner cannot self-approve, the reviewer must be a different user in the same tenant, and a host predicate may further restrict reviewers.
- **Use a business idempotency key** (`orderId`, `refundId`, `invoiceId`, …), never an args hash for non-idempotent writes; missing/invalid keys fail closed with `INVALID_INPUT`.
- **Claim a pending receipt by CAS**, execute once, then CAS to `completed` or `failed`; replay of the same key returns the same receipt and never dispatches twice.
- **Lost reply / timeout / abort means unknown**, not failed: the pending receipt stays and **reconcile** (read-only, never resubmit) resolves it from the receipt store and the business system. The default reconcile is `null`.
- **Audit without arguments, output, summaries or secrets**: events carry allowlisted metadata only and are best-effort/bounded.
- **26 error code names, no 27th**: the self-contained `GuardrailError` mirrors the existing SDK table (no `CAPABILITY_UNAVAILABLE`). `knownFailure: true` on a write `execute` throw is the only way to record a confirmed failed receipt; other throws leave the outcome unknown/pending.
- **Bounded by default**: arguments 8 KiB, output 16 KiB (limit 64 KiB), summaries 512 chars, approvals 500, audit 500, MCP timeout 15 s. Limits are configurable within bounds.

Exactly-once **effects** still require the downstream business system or MCP/Dify tool to be idempotent under the key and record its receipt atomically. The kernel provides at-most-once dispatch per `(tenant, tool, businessKey)` while its receipt store is authoritative and CAS holds; it does not claim distributed exactly-once transactions.

## Install

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-guardrails@0.13.0
```

Dependencies: `@modelcontextprotocol/client@2.2.0` (used by `./mcp`; the root entry does not import it). Optional peers `ai`, `@mastra/core`, `@langchain/langgraph` are declared for adapter consumers but **not imported or required** by the adapters; the Dify adapter uses `fetch`. No peer is needed for the root kernel or MCP proxy.

The HTTP sidecar and conformance suite add **no runtime dependency**: `./http` uses Node builtins only and `./conformance` is pure TypeScript over the kernel/error/HTTP contracts. They are also re-exported from the root entry; the root entry still does not import `@modelcontextprotocol/client` or any framework.

**Development/test-only dependencies** (`devDependencies`, never packed and never runtime requirements): `@modelcontextprotocol/server@2.2.0`, `@types/node@24.10.1`, `typescript@5.9.3`, `zod@4.6.6`, plus **`ai@7.1.20`** and **`@langchain/langgraph@1.8.2`** for the offline real-adapter tests. `guardrails/package-lock.json` pins this dev tree (60 packages, ~127 MB `guardrails/node_modules` when installed). Root `npm ci` does **not** install guardrails devDependencies; run `npm ci --prefix guardrails --ignore-scripts` (or `npm install --prefix guardrails --ignore-scripts`) to enable the real-adapter tests. Without it, `test/guardrails-real-adapters.test.mjs` skips the `ai`/LangGraph tests with an explicit reason; the structural tests and `test/guardrails-package.test.mjs` still run. `@mastra/core` is deliberately not installed (size policy; see below).

Build from this repository checkout:

```sh
npx tsc -p guardrails/tsconfig.json   # from the repository root (uses root typescript)
# or, inside guardrails/ after npm install: npm run build
```

## Kernel

```js
import {
  GuardrailError,
  createFileReceiptStore,
  createWriteGuardrail,
} from '@yuhangwu97/dsh-app-guardrails'

const guardrail = createWriteGuardrail({
  tenant: 'shop',
  receiptStore: createFileReceiptStore('/var/lib/my-app/receipts.json'), // or createMemoryReceiptStore()
  audit: (event) => myAuditLog.append(event), // best-effort; no args/output/secrets
  tools: [
    {
      name: 'orders.lookup',
      description: 'Read an order',
      readOnly: true,
      authorize: (principal, input) => principal.tenant === 'shop' && typeof input.id === 'string',
      execute: async (input) => JSON.stringify({ id: input.id, state: await readOrder(input.id) }),
    },
    {
      name: 'orders.refund',
      description: 'Refund an order',
      destructive: true,
      authorize: (principal, input) => principal.tenant === 'shop' && canRefund(principal, input),
      approval: {
        // evaluated once on the validated snapshot; errors/non-booleans fail closed
        required: () => true, // default true for writes; false permits explicit direct execution
        // ANDed with the kernel rule: same tenant, reviewer !== owner
        reviewer: (reviewer) => reviewer.tenant === 'shop' && isManager(reviewer.user),
        // optional; default is "Approve <tool>: <redacted excerpt>"
        summary: (input) => `Refund ${input.orderId} for ${input.amount}`,
        // business key: required for writes; never an args hash
        idempotencyKey: (input) => input.refundId ?? `refund:${input.orderId}`,
      },
      // read-only, must never call execute / resubmit
      reconcile: async (context) => {
        const hit = await findRefundByBusinessKey(context.idempotencyKey)
        return hit ? { status: 'completed', output: hit.receipt } : null
      },
      execute: async (input, context) => {
        // context: { principal, idempotencyKey, receiptKey, requestId, signal }
        // Make the business write idempotent under context.idempotencyKey and record its receipt atomically.
        // On an unknown outcome throw a normal GuardrailError (pending receipt + reconcile).
        // Throw new GuardrailError('TOOL_FAILED', undefined, { knownFailure: true })
        // only when the system confirmed the write did NOT commit and will not commit.
        return await refundOnce(input, context.idempotencyKey)
      },
    },
  ],
})

const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }

const pending = await guardrail.call(owner, 'orders.refund', { orderId: 'A42', refundId: 'rf-1', amount: 10 })
// { status: 'pending_approval', requestId, tool, approval: { requestId, tool, tenant, owner, summary, status, createdAt, updatedAt } }
// No write has executed yet; there is no public execute method.

// Owner self-approval -> GuardrailError DENIED; another tenant -> DENIED; reject -> no write.
const done = await guardrail.decide(manager, pending.requestId, 'approve')
// { status: 'completed', requestId, tool, output, receipt }  (or failed / unknown / pending with needsReconcile)

const replay = await guardrail.call(owner, 'orders.refund', { orderId: 'A42', refundId: 'rf-1', amount: 10 })
// { status: 'completed', idempotent: true, receipt } — no second dispatch
```

Lost reply → unknown → reconcile:

```js
// approve returns { status: 'unknown', error: 'TOOL_FAILED', needsReconcile: true, receipt: { status: 'pending', ... } }
// retries and repeated approvals do not resubmit
const result = await guardrail.reconcile(owner, pending.requestId)
// { status: 'completed', output, receipt } or { status: 'failed', receipt } or { status: 'pending', needsReconcile: true }
```

### Kernel API

```ts
createWriteGuardrail({
  tools: GuardrailTool[],
  tenant?: string,
  receiptStore?: ReceiptStore, // default createMemoryReceiptStore()
  audit?: (event: AuditEvent) => void | Promise<void>,
  maxOutputBytes?: number, // 256..65536, default 16384
  maxArgsBytes?: number,   // 128..65536, default 8192
  maxApprovals?: number,   // 1..10000, default 500
  maxAuditEvents?: number, // 1..10000, default 500
}): WriteGuardrail
```

`WriteGuardrail` methods:

| Method | Result |
| --- | --- |
| `call(principal, tool, input, { signal? }?)` | Read: `{ status: 'completed', readOnly: true, output }`. Write: `{ status: 'pending_approval', requestId, approval }`, or a stored `completed`/`failed`/`pending` receipt (idempotent replay), or `rejected`. |
| `decide(principal, requestId, 'approve' \| 'reject', { signal? }?)` | `rejected`; approving claims the pending receipt by CAS and executes once: `completed`, `failed`, `unknown` (`needsReconcile: true`), or `pending`. Replays never re-execute. |
| `reconcile(principal, requestId, { signal? }?)` | Tenant + host authorization check; reads receipt store, then the tool's read-only `reconcile`; `completed`/`failed` updates the pending receipt by CAS; `null` keeps it `pending`. Never calls `execute`. |
| `resume(principal, requestId, { signal? }?)` | For an approved request that never started execution; `pending_approval`/`rejected` states are returned unchanged. |
| `describeTools()` | `{ name, readOnly, destructive, description? }[]`. |
| `auditEvents()` / `approvals()` | Event copies (no args/output) / reviewer views (no raw args). |

Tool contract: `name`, optional `description`, `readOnly`, `destructive`, `authorize(principal, input)`, `execute(input, context)`, optional `approval { required?, reviewer?, summary?, idempotencyKey }`, optional `reconcile(context)`. A write is any tool where `readOnly !== true` or `destructive === true`; write tools require `approval.idempotencyKey` at construction. `required` may be `true` (default) or a predicate; `false` is not accepted, and a predicate returning `false` is the explicit direct-execution path (still uses the business key, receipt CAS, reconcile and audit, but no reviewer approval).

Receipt store port:

```ts
interface ReceiptStore {
  read(key: string): Promise<Receipt | null>
  compareAndSwap(key: string, expected: Receipt | null, next: Receipt): Promise<Receipt | false>
  list?(options: { tenant: string; status?: ReceiptStatus; limit?: number; after?: string }): Promise<Receipt[]>
  listPending?(options: { tenant: string; limit?: number; after?: string }): Promise<Receipt[]>
}

interface Receipt {
  key: string; status: 'completed' | 'failed' | 'pending'; output: unknown | null
  tool: string; tenant: string; user: string; createdAt: string; updatedAt: string; revision: number
  argsHash?: string   // SHA-256 of the canonical business args; raw args are never stored
  requestId?: string  // optional host request binding
}
```

`createMemoryReceiptStore()` is process-local. `createFileReceiptStore(absolutePath)` writes an atomic JSON map with mode `0600` (temp + rename); it has no cross-process lock and is for single-process prototypes/tools.

`createPostgresReceiptStore(pool, { schema?, table?, lockTimeoutMs? })` is the shared multi-node store. It uses the structural `PostgresPool`/`PostgresConnection` port (compatible with the core SDK's `contracts/storage` pool; no `pg` dependency), validates `schema`/`table` identifiers (defaults `dsh_app`/`guardrail_receipts`) and runs the CAS as a transaction with a local `lock_timeout`. `postgresReceiptStoreSchema` is the reviewed DDL (`dsh_app.guardrail_receipts`: key PK, tenant, tool, user, status, `output jsonb`, `args_hash`, `request_id`, `revision bigint`, `created_at`/`updated_at bigint`, pending index); deploy it once on the primary and grant the application role SELECT/INSERT/UPDATE. It stores only bounded output (≤ 16 KiB), the hashed receipt key and `argsHash` — never raw arguments, business keys or approval snapshots. CAS conflicts return `false` (the `ReceiptStore` contract the kernel's race handling expects); serialization/deadlock/lock-timeout errors map to `TENANT_BUSY`; unavailable/malformed DB responses fail closed with `RUNTIME_FAILED`; corrupt stored rows fail with `INVALID_OUTPUT`. `list`/`listPending` require a tenant and return ascending keys with a limit (1..500) so one tenant cannot list another; every path releases its connection. For HA use the Patroni-managed primary (`postgresHaPool`); there is no local cache.

**Same key, different arguments.** The kernel computes `argsFingerprint(input, maxArgsBytes?)` (SHA-256 of canonical sorted-key JSON) and stores it in the pending/completed/failed receipt (and on the in-memory approval request). Replaying the same business key with a different snapshot fails `INVALID_INPUT` (`Idempotency key reuse with different arguments`) before any execute, approval reuse or overwrite; the existing receipt/approval is left unchanged. Secret-like keys (`token`, `secret`, `password`, `apiKey`, `authorization`, `cookie`, `credential`, `privateKey`, `sessionId`, matched case-insensitively) are excluded from the fingerprint, so a retry may omit or rotate a credential without changing the business identity; all other keys (including nested business fields) are hashed. Legacy receipts without `argsHash` keep idempotent replay compatibility. Raw arguments are never stored in receipts, written to the database or emitted in audit events.

### Reconcile worker

```ts
const worker = createReconcileWorker({
  guardrail,                 // in-memory mode: scan unknown requests and call guardrail.reconcile
  // OR: receiptStore, tenant, pending: () => [{ key, tool, args, tenant? }], reconcile: (tool, args, key, receipt) => ...
  now, onResult, maxBatch, maxAttempts, retryMs,
})
await worker.runOnce()       // host-called, bounded batch; no timers/daemon are started
worker.pending()             // process-local attempts/backoff view
worker.close()               // future runOnce returns []
```

The worker only reads pending/unknown receipts and CAS-updates them to `completed`/`failed`; it never calls `execute`, MCP tools or resubmit. The host `reconcile` callback is read-only and defaults to returning `null`, which leaves the receipt `pending`. Store mode uses `pending` (host list with args) or the store's `listPending`/`list` (no args); `receiptStore` is required for CAS, `tenant` is required when listing and always filters items. If the callback returns `null`, throws or returns an invalid output, the receipt stays pending, the in-memory attempt count increments and exponential backoff (`retryMs * 2^(attempts-1)`, default 30 s) sets `nextAttemptAt`; once `maxAttempts` is reached the key is reported as exhausted and skipped. A CAS loss re-reads the receipt and retries at most once; if another writer already completed/failed it, that winner is reported instead of overwritten. Guardrail mode scans `guardrail.approvals()` for `unknown` requests and calls `guardrail.reconcile(owner, requestId)`. Attempt/backoff state is process-local (the durable receipt remains the source of truth); `onResult` is best-effort and never fails a batch.

### Audit export and SIEM

```ts
const exporter = createAuditExporter({ tenant, retentionMs, now, redactKeys: ['user'], maxEvents })
exporter.append(event)       // allowlist-copy, redact, tenant scope, prune, bounded buffer
exporter.events(filter)      // filter by tenant/tool/action/since/until
exporter.exportJson(filter)  // JSON array string
exporter.exportCsv(filter)   // RFC 4180 CSV (formula-prefix neutralized)
exporter.prune()             // remove events older than retentionMs

const splunk = createSplunkHecAdapter({ url, token, fetch, source, sourcetype, index })
const elastic = createElasticBulkAdapter({ url, apiKey, fetch, index })
const teams = createTeamsWebhookAdapter({ url, fetch, title })
await splunk.send(exporter.events(filter))
```

The exporter only copies allowlisted audit fields (`type`, `at`, `tenant`, `user`, `tool`, `requestId`, `key`, `decision`, `status`, `code`, `readOnly`, `replayed`); arguments, output, summaries, secrets and unknown keys are dropped, never serialized. `redactKeys` replaces configured field names with `[REDACTED]` (for example `user` for PII-sensitive destinations). Retention is bounded (default 30 days, max 365 days) and the in-memory buffer is bounded (default 1000, max 10 000). CSV cells are quoted/escaped and cells starting with `= + - @ tab CR` get a leading apostrophe to neutralize spreadsheet formulas.

SIEM adapters are structural and use an injectable `fetch` (default `globalThis.fetch`; tests inject fakes and never touch the network). Splunk HEC posts newline-delimited `{time, source?, sourcetype?, index?, event}` to `<url>/services/collector/event` with `Authorization: Splunk <token>`; Elastic posts NDJSON index/action + event pairs to `<url>/_bulk` with `Authorization: ApiKey <apiKey>` and fails on `errors: true`; Teams posts a MessageCard with the allowlisted event fields to the webhook URL. Tokens/keys appear only in request headers, never in errors or event bodies; empty batches make no request; body sizes are capped (500 events; Teams 50). They are not verified against real Splunk/Elastic/Teams endpoints; no PDF export, no WORM/immutable archive, no durable retention storage and no SIEM acknowledgement/retry queue.

### Audit event shape

Allowlisted fields only: `{ type: 'invoke' | 'deny' | 'approval' | 'execute' | 'receipt' | 'reconcile', at, tenant?, user?, tool?, requestId?, key?, decision?, status?, code?, readOnly?, replayed? }` where `key` is the hashed receipt key. **Never** arguments, output, approval summaries, raw business keys, headers, tokens or PII. A throwing audit sink never fails the operation; the in-memory buffer is bounded.

### Error codes

`GUARDRAIL_ERROR_CODES` has 26 names matching the SDK error table: `ABORTED`, `BODY_TOO_LARGE`, `DELEGATION_LIMIT`, `DENIED`, `INSTALL_FAILED`, `INSUFFICIENT_EVIDENCE`, `INVALID_INPUT`, `INVALID_OUTPUT`, `MEMORY_CONFLICT`, `METHOD_NOT_ALLOWED`, `MISSING_RECEIPT`, `MODEL_LIMIT`, `MODEL_UNAVAILABLE`, `NOT_CONFIGURED`, `NOT_FOUND`, `PLUGIN_CAPABILITY_MISSING`, `PLUGIN_CONFLICT`, `QUOTA_EXCEEDED`, `REVISION_CONFLICT`, `RUNTIME_FAILED`, `TENANT_BUSY`, `TIMEOUT`, `TOOL_FAILED`, `UNAUTHORIZED`, `UNEXPECTED_TOOL`, `UNSUPPORTED_MEDIA_TYPE`. No `CAPABILITY_UNAVAILABLE`/27th code.

`GuardrailError` exposes `code`, `detail?`, `hint`, `status`, `retryable`, `knownFailure`. `TOOL_FAILED`, `ABORTED` and `TIMEOUT` for a write never prove the write did not happen; treat the outcome as unknown and reconcile.

## Policy engine and agent identity (P0c)

The root entry also exports an offline policy engine and agent-on-behalf-of identity helpers; neither imports DSH, the core SDK, or a framework, and neither performs network calls.

```js
import {
  createGuardrailPolicy, evaluate, explain, simulate,
  procurementPolicy, expensePolicy, refundPolicy,
  createMemoryPolicyStore, createFilePolicyStore,
  createOpaPolicyAdapter, createCedarPolicyAdapter,
  createAgentIdentity, delegate, onBehalfOf, authorize, canApprove,
  fromOidcClaims, fromScimUser,
} from '@yuhangwu97/dsh-app-guardrails'

const policy = createGuardrailPolicy({
  name: 'procurement', version: '1',
  rules: [
    { id: 'buyer', priority: 10, conditions: { tool: ['requestPurchase', '*procure*'], amount: { lte: 50000 } },
      outcome: 'require_approval', levels: [{ name: 'buyer', roles: ['buyer'] }] },
    { id: 'dual', priority: 20, conditions: { tool: ['requestPurchase', '*procure*'], amount: { gt: 50000 } },
      outcome: 'dual_control', levels: [{ name: 'buyer', roles: ['buyer'] }, { name: 'finance', roles: ['finance'] }] },
  ],
})
evaluate(policy, { tool: 'requestPurchase', amount: 60000, owner: 'alice' })
// { outcome: 'dual_control', chain: [{level:1,...buyer}, {level:2,...finance}], reason: 'POLICY_DUAL_CONTROL', policyVersion: '1', ruleId: 'dual' }
```

- **Conditions:** `tenant`/`tenants`, `roles` (`any`/`all` or list), `tool`/`tools`, `toolPattern`/`toolPatterns` (glob or regex forms), `args` (literal, nested, dotted paths, and operators `eq/equals/in/notIn/gte/gt/lte/lt/exists/contains/startsWith/endsWith/matches/regex/not`), `amount`/`amountCents` (`min/max/gt/gte/lt/lte/eq/in`), `time`/`timeWindow` (`from/to/start/end/after/before` clock `HH:MM` or instant ISO/epoch, `daysOfWeek`/`weekdays`, optional `timeZone`), and `risk`/`riskLevel` (value/list or `eq/in/min/max/...`; low/medium/high/critical ordering). Request amount falls back to `args.maxTotalCents`/`args.amountCents`/`args.amount`; missing/unparsable request values simply do not match. **Default deny for writes** (`write:false`/`readOnly:true` defaults to allow). Higher `priority` wins; equal priority deny overrides; no matching rule uses `DEFAULT_DENY`/`DEFAULT_ALLOW`. Fixed reason codes never include request args or secrets.
- **Outcomes/chains:** `allow`, `deny`, `require_approval`, `dual_control`, `chain`. Chains have levels `{level, name?, reviewers?, roles?, requiredCount}` (1–10 levels; explicit reviewer lists cannot repeat across levels). `dual_control` requires at least 2 distinct non-owner reviewers (default one level `requiredCount:2`; explicit levels/templates can force buyer→finance). Owner/requester IDs in `request.owner`/`requester` are removed from explicit reviewer lists; if the chain can no longer meet `requiredCount`, evaluation fails closed with `deny`/`SOD_OWNER_CANNOT_APPROVE`. Each level's `canApprove` must enforce distinctness at runtime.
- **Budgets/limits (no ledger):** policy-level `budgets` or `limits` (and per-rule `budgets`/`limits`) support `daily`/`monthly` `{amount?, count?, outcome?: 'deny'|'require_approval', chains/reviewers/roles}` or flat `dailyAmount`/`dailyCount`/`monthlyAmount`/`monthlyCount`. The host supplies already-consumed usage in `request.usage` (`{daily:{amount,count}, monthly:{amount,count}}` or flat keys); a missing/malformed usage when budgets apply fails closed with `INVALID_INPUT`. Over-limit defaults to `deny`/`BUDGET_EXCEEDED`; `require_approval` gets its configured chain (or a default single level). No usage is stored by the SDK.
- **Simulate/explain:** `simulate(policy, requests)` returns an array of results with non-enumerable `results`, `summary` counts and `policyVersion`; `explain(policy, request)` adds `matchedRuleIds`, `evaluatedRules`, safe `budget` counters and a fixed `explanation` string — never request args/secrets.
- **Version/CAS stores:** compiled policies expose `name`, `version`, `revision`, `rules`, `budgets`, and bound `evaluate`/`simulate`/`explain`. `createMemoryPolicyStore()` and `createFilePolicyStore(absolutePath)` (atomic JSON, mode `0600`, single-process/no lock, corrupt file `INVALID_OUTPUT`) provide `read(name?)` and `compareAndSwap(expectedRevision, next)` (also `compareAndSwap(name, expectedRevision, next)` and `save`/`put` aliases); a stale/missing revision returns `false`, success bumps `revision` and returns the compiled policy. Policy `version` is reported as `policyVersion`; `revision` is the CAS counter.
- **Templates:** `procurementPolicy({thresholdCents?, tool?})` (≤50,000 buyer approval; >50,000 buyer→finance dual control), `expensePolicy` (≤100,000 finance; >100,000 manager→finance dual control), `refundPolicy` (≤50,000 allow; >50,000 manager approval; owner still blocked by `canApprove`). Aliases `createProcurementPolicy`/`createExpensePolicy`/`createRefundPolicy` and `policyTemplates`.
- **OPA/Cedar structural adapters:** `createOpaPolicyAdapter({url|baseURL, fetch, headers?, timeoutMs?, policyVersion?})` POSTs `{input: request}`; `createCedarPolicyAdapter(...)` POSTs `{principal, action, resource, context}`. Both accept only an injected fetch (no real network/credentials) and map `result`/`decision`/`outcome`/`allow` to the same `{outcome, chain?, reason, policyVersion}` shape; non-OK/network failures are fixed `RUNTIME_FAILED`/`TIMEOUT`, malformed responses `INVALID_OUTPUT`; headers/tokens and response bodies never appear in errors; protocol details are structural, not verified against a real OPA/Cedar deployment.
- **Identity:** `createAgentIdentity({agent, user, tenant, delegatedBy?, delegationChain?, roles?, permissions?, attributes?, claims?, service?})` validates tenant/user/agent, bounded chains (max 16; longer → `DELEGATION_LIMIT`), no self/cycles/duplicate chain entries and tenant-matching chain entries; `onBehalfOf()`/`onBehalfOf(identity)` returns the human view; `delegate(principal, to, {roles?})` keeps the same tenant/user, refuses self-delegation/role widening/cross-tenant/user changes (`DENIED`), appends the delegator to the chain, and service accounts cannot delegate. `createServiceIdentity` creates a `service:true` identity (cannot approve or delegate).
- **RBAC/ABAC and approval authority:** `authorize(principal, tool, {roles?, allRoles?, permissions?, attributes?, tools?, tenant?})` checks any-of roles, all-of `allRoles`, all-of permissions (from identity/claims `permissions`/`scope`/`scp`, `*` grants all), tool glob/regex allowlists and attribute predicates (operator objects or a predicate function). `canApprove(principal, request)` denies service accounts, cross-tenant requests, owner/requester self-approval (including the human user or any agent/chain identity), previously approved reviewers and duplicate approvals (`approvedBy`), and enforces role/reviewer eligibility per chain `level`/`step`; a multi-level chain keeps reviewers distinct across levels. `fromOidcClaims(claims, options?)` maps `sub`/`tenant`/`roles`/`realm_access.roles`/`scope` and strips token/secret claim keys; `fromScimUser(user, options?)` maps `userName`/`emails`/`roles`/`groups`/enterprise attributes and rejects inactive users with `DENIED`.
- **Limitations:** policy/identity helpers are a local evaluation layer, not an external authorization service or a durable approval ledger; no OPA/Cedar server, OIDC/SCIM client, IdP, signature verification, or token issuance; budgets need trusted host usage and have no built-in counter; owner filtering in `evaluate` only removes explicit reviewer IDs (role-based chains rely on `canApprove`); `canApprove` is a point-in-time predicate, not a persisted approval record; no business-key dedupe across separate suspended approval runs; attributes/claims are structural and untrusted unless the host authenticates them. Source: [`src/policy.ts`](../guardrails/src/policy.ts), [`src/identity.ts`](../guardrails/src/identity.ts).

## MCP approval proxy (`./mcp`)

```js
import { createMcpApprovalProxy } from '@yuhangwu97/dsh-app-guardrails/mcp'

const proxy = await createMcpApprovalProxy({
  transport: { command: 'node', args: ['my-mcp-server.mjs'] }, // or { url: 'https://mcp.example.com/mcp' }
  tenant: 'shop',
  authorize: (principal, tool, args) => canUseTool(principal, tool, args),
  reviewer: (principal, view) => isManager(principal.user), // optional; ANDed with tenant + reviewer!=owner
  summarize: (tool, args) => safeSummary(tool, args), // optional; default redacts secret-like keys
  idempotencyKey: (tool, args) => args.refundId ?? `refund:${args.orderId}`, // business key; demo fallback: args.idempotencyKey / order:<orderId>
  reconcile: async (principal, request) => lookupBusinessReceipt(request.tool, request.idempotencyKey), // read-only; default null
  receiptStore: createMemoryReceiptStore(),
  readTools: [], writeTools: ['orders.write'], // optional host policy overrides
  maxOutputBytes: 16 * 1024,
  timeoutMs: 15_000,
})
try {
  const tools = await proxy.listTools() // { name, description, annotations?, classification: 'read'|'write', reason }
  const result = await proxy.call({ tenant: 'shop', user: 'lin' }, 'orders.write', { orderId: 'A42', refundId: 'rf-1' })
  // pending_approval -> proxy.decide({ tenant: 'shop', user: 'manager' }, result.requestId, 'approve')
  // lost reply -> { status: 'unknown', needsReconcile: true } -> proxy.reconcile(owner, result.requestId)
} finally {
  await proxy.close()
}
```

- Conservative classification precedence: host `writeTools` → write; host `readTools` → read; MCP `readOnlyHint: true` (and not `destructiveHint: true`) → read; contradictory annotations → write; `readOnlyHint: false`/`destructiveHint: true` → write; missing/unknown annotations → write. **MCP annotations are untrusted server claims**: force sensitive tools with `writeTools`. Tools are listed once at startup.
- There is no public execute method: write `call` only files/reuses an approval request; only a valid reviewer `decide(approve)` or approved `resume` can call `tools/call`. Unauthorized/owner/cross-tenant/rejected decisions fail with `DENIED` and never reach the server.
- `call` result for a read is `{ status: 'completed', readOnly: true, output }`; pending approval is `{ status: 'pending_approval', requestId, approval: ApprovalView }`; replays return stored receipts (`idempotent: true`); `unknown`/`pending` carry `needsReconcile: true`.
- `close()` closes the client; `auditEvents()`, `approvals()`, `listTools()`, `tools` are available.

### MCP HTTP transport hardening

The HTTP/SSE transport accepts more than `{ url }`:

```js
const proxy = await createMcpApprovalProxy({
  transport: {
    url: 'https://mcp.example.com/mcp',
    headers: { 'x-tenant': 'shop' },                  // static headers on every request
    headerProvider: async () => ({ 'x-request-id': nextId() }), // per-request dynamic headers
    oauth: { token: async () => getBearerToken() },   // Bearer token, called per request; never logged/audited/errored
    allowPrivate: false,                              // default false; explicit opt-in for loopback/private targets
    redirect: 'error',                                // default 'error'; 'follow' revalidates each redirect target
    timeoutMs: 15_000,                                // per-request timeout
    // fetch: customFetch,                             // injectable fetch (tests/advanced); hardening still applies
  },
  onApproval: (view) => inbox.request({ ...view, reviewers: ['manager'] }), // best-effort hook; may be async
  rateLimit: { requestsPerMinute: 60, concurrency: 4, maxTenants: 100, now: () => Date.now() },
  // ... authorize, reviewer, summarize, reconcile, receiptStore, audit, ...
})
```

- **URL/SSRF guard:** `http`/`https` only, no credentials or hash; loopback (`127.0.0.0/8`, `localhost`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), link-local (`169.254/16`, `fe80::/10`), metadata hosts (`metadata.google.internal`, `169.254.169.254`, `instance-data`, …), unspecified, CGNAT, multicast/reserved are rejected at configuration time with `INVALID_INPUT` unless `allowPrivate: true`. Hostnames are also DNS-resolved and checked before each request/redirect; blocked request-time targets fail `DENIED`.
- **Headers:** names/values are validated (no CR/LF/NUL injection, bounded count/size); reserved/protocol headers (`host`, `content-length`, `connection`, `transfer-encoding`, `mcp-session-id`, `mcp-protocol-version`, …) are rejected; `authorization` cannot be supplied statically or by `headerProvider` when `oauth` is configured. Header and token values never appear in audit events or error messages.
- **Redirects:** `redirect: 'error'` (default) rejects any 3xx with `DENIED` without following. `'follow'` revalidates each `Location` (scheme, credentials/hash, SSRF/DNS), follows at most 5 hops, converts POST to GET on 301/302/303, and strips `authorization`/`cookie`/`proxy-authorization`/`mcp-session-id` (and stops re-sending `headerProvider`/`oauth` headers) on cross-origin redirects.
- **Status mapping:** 401/403 → `DENIED`; 429 → `TENANT_BUSY`; connect/list failures (including 5xx) → `NOT_CONFIGURED`; call failures/timeouts → `ABORTED`/`TOOL_FAILED` with fixed messages (no server body, headers or tokens). `oauth.token` / `headerProvider` failures fail closed (`NOT_CONFIGURED`/`INVALID_INPUT`) without provider details.
- **Rate limiting (`rateLimit`):** per tenant/tool fixed 60 s window plus in-flight concurrency; over limit fails `TENANT_BUSY` (audited as a `deny` event through the optional `audit` sink), releases in `finally`, isolates tenants/tools, and bounds tracked tenants (`maxTenants`: an extra tenant fails `TENANT_BUSY`). It applies to `call` (reads and writes); `decide`/`reconcile`/`resume` are not rate-limited.
- **`onApproval(view)`:** called once for each newly created pending approval (`reused` approvals do not re-fire), receives the safe `ApprovalView` (no raw args), is awaited best-effort and any error/timeout is swallowed so approval never fails. The hook is how the MCP proxy wires into the approval inbox below.
- Still **not** solved: automatic reconnect, transparent proxy-server behavior, server-side idempotency, OAuth refresh/authorization-code flows (the token provider is a static/callback Bearer token), or verifying a remote server's annotations. Stdio transport is unchanged (no SSRF/rate-limit differences).

## Approval inbox (`createApprovalInbox`, root export)

A standalone approval workflow layer for multi-level, dual-control human approvals (exported from the package root, no `./inbox` subpath):

```js
import {
  createApprovalInbox,
  createInboxChannel,
  createMemoryInboxStore,
  createFileInboxStore,
} from '@yuhangwu97/dsh-app-guardrails'

const inbox = await createApprovalInbox({
  tenant: 'shop',
  store: createMemoryInboxStore(),            // or createFileInboxStore('/abs/inbox.json'), or custom {load,save}
  now: () => Date.now(),                      // injectable clock for tests
  reminderMs: 30 * 60_000,                    // optional; host calls tick()
  timeoutMs: 4 * 60 * 60_000,                 // optional; expired requests can never be approved
  escalation: { afterMs: 60 * 60_000, to: ['director'], role: 'director' },
  channels: [
    createInboxChannel('slack', { webhookUrl: 'https://hooks.slack.example/...' }), // fetch injectable
    createInboxChannel('email', { send: async (payload) => sendMail(payload) }),
  ],
  // webhook: { feishu: 'https://...', dingtalk: 'https://...', teams: 'https://...' }, // or auto webhook channels
  // fetch: fakeFetch, maxApprovals: 500, maxAuditEvents: 500, audit: (event) => log(event),
})

const approval = await inbox.request({
  requestId: kernelApprovalView.requestId, // optional; idempotent when already present
  tool: 'orders.refund',
  owner: { tenant: 'shop', user: 'lin' },
  summary: 'Refund order A1',
  levels: [
    { reviewers: ['a', 'b'], required: 2 }, // dual control: two distinct reviewers
    { reviewers: ['manager'], required: 1 },
  ],
}, { channels: ['slack', 'email'] }) // optional per-request channel selection

await inbox.decide({ tenant: 'shop', user: 'a' }, approval.requestId, 'approve', { comment: 'ok' })
await inbox.delegate({ tenant: 'shop', user: 'a' }, approval.requestId, 'd') // same tenant, not self/owner, current level only
await inbox.decide({ tenant: 'shop', user: 'd' }, approval.requestId, 'approve') // delegated reviewer
await inbox.decide({ tenant: 'shop', user: 'manager' }, approval.requestId, 'reject', { comment: 'no' })
await inbox.tick()          // deterministic reminders/escalation/expiry; no background timers
await inbox.remind(approval.requestId)
await inbox.escalate(approval.requestId, { to: ['director'] })
await inbox.expire(approval.requestId)
inbox.pending({ tenant: 'shop', user: 'manager' }) // tenant + reviewer/owner visibility filter
inbox.get(approval.requestId)
inbox.auditEvents()         // allowlisted, bounded; no summary/comment/args/secrets
```

- **Chains/SoD:** each level has `reviewers` (users) and/or `roles` and `required` (default 1). A reviewer can approve a level once; every approval for a request must come from a distinct user, never the owner; the owner cannot approve (but may reject/withdraw); all levels approved → `approved`; a reject at any level → `rejected` (final). Final decisions are idempotent for the same outcome and conflicting decisions fail `INVALID_INPUT`; expired requests cannot be approved (`INVALID_INPUT`).
- **Delegation:** an originally eligible reviewer of the current level may delegate to another user in the same tenant (not themselves, not the owner, not someone who already approved); delegated users may approve only the current level and **cannot re-delegate**; delegation never carries to later levels or other requests; duplicate delegation is idempotent; delegation after a final state fails `INVALID_INPUT`.
- **Escalation/reminders/timeouts:** `reminderMs` fires on `tick()` per interval (or `remind(requestId)`); `escalation` adds `to` users/`role` to the current level once per level after `afterMs` from level start (or `escalate(requestId, target)`); `timeoutMs` expires on `tick()`/`expire(requestId)`; no background timers — the host calls `tick()`. Reminders repeat; escalation/expiry are once per request/level; expired/rejected requests never execute writes (the inbox does not execute business writes at all).
- **Channels:** `createInboxChannel(kind, { send? | webhookUrl?, fetch?, headers?, timeoutMs?, id? })` for `feishu` (interactive card), `dingtalk` (actionCard), `wecom` (markdown), `slack` (Block Kit), `teams` (AdaptiveCard), `email` (subject/text). Structural payloads are exported as `buildFeishuCard`, `buildDingTalkPayload`, `buildWeComPayload`, `buildSlackPayload`, `buildTeamsPayload`, `buildEmailPayload`. Payloads contain `requestId`/`tool`/`tenant`/`summary`/level/expiry/status, **no args, comment, tokens or webhook URL** in the payload; webhook `fetch` is injectable, best-effort, and failures are audited as fixed `channel` events (`status: 'failed'`, code only, no URL/header/secret). `email` requires `send`; webhook kinds require `send` or `webhookUrl`; custom `send` receives the built payload and `{event, requestId, kind}`.
- **Stores/tenant/audit:** memory (`createMemoryInboxStore`), atomic 0600 single-process file (`createFileInboxStore(absPath)`, no cross-process lock) or custom `{ load(), save(state) }`; all requests, decisions, delegations, escalations, reminders, expiries, channel deliveries and denials are audited with allowlisted fields (no summary/comment/args/emails/secrets), bounded by `maxAuditEvents`; approvals bounded by `maxApprovals` (`TENANT_BUSY` over limit); every operation enforces the inbox/request/principal tenant; `pending(principal)` only shows the owner or current-level eligible reviewers (including delegated/escalated users); `get`/`pending`/`decide`/`delegate` deny cross-tenant access.
- **Integration:** wire the MCP proxy's `onApproval` to `inbox.request({ ...view, reviewers: ['manager'] })` (the MCP `ApprovalView` has no reviewer list; the host maps reviewers/levels); decisions still go back to the guardrail/kernel (`proxy.decide` or kernel `decide`) — the inbox is the approval UI/notification/chain layer, not an executor. Studio's existing inbox is separate; this cross-app inbox is a standalone library (open-core future).
- **Limitations:** no SMTP/real channel credentials (structural builders + injectable `send`/webhook fetch only); no real Feishu/DingTalk/WeCom/Slack/Teams/Email delivery verified; no background timers/daemon; no persistent DB store (memory/file/custom; file has no lock); approval comments are stored in views and never audited/payloaded; no re-delegation chains; owner may reject but never approve; no auto-escalation reminder retries beyond `tick()`; no cross-app signed action callbacks (buttons in payloads are structural); `pending()`/`get()` lack principal when the inbox has no tenant (configure `tenant` for isolation).

## Write recipes + mock ERP sandbox

`guardrails/recipes/*.json` + `src/recipes.ts` add declarative **write recipes**
for SAP S/4HANA, Oracle NetSuite, Microsoft Dynamics 365, Salesforce, 金蝶, 用友,
钉钉审批, 企微审批, 飞书审批, Jira/ServiceNow and payment/refund, plus a
recipe-to-kernel adapter and an offline mock ERP sandbox.

- **Honest contract skeletons, not vendor-verified**: every recipe is
  `{ status: 'contract-skeleton', verified: false }` with typical paths/fields/
  receipt-status mappings and no credentials, secrets or URLs. No real vendor tenant
  or API was tested; adapt paths, auth, fields and status maps before production use.
- **Library API**: `WRITE_RECIPES`, `loadRecipes()`, `getRecipe(id)`,
  `parseRecipe(value)`, `loadRecipeFile(file)`, `recipeCatalog()`,
  `createRecipeTool(recipe, toolName, options)` and `createRecipeTools(recipe, options)`.
  Strict validation rejects unknown keys, duplicates, unsafe paths (`..`, create-path
  placeholders), read-only tools with receipts, bad status maps, secret/URL strings
  and files > 256 KiB with `INVALID_INPUT`.
- **Kernel mapping**: read tools are `readOnly` with no approval/receipt; write tools
  are `destructive` with the recipe business-key field as `approval.idempotencyKey`,
  the recipe approval policy as `approval.required`/`reviewer`, and a read-only
  `reconcile` that GETs the receipt path and maps `completed`/`failed`/`pending`
  (unknown/404/errors leave the kernel receipt pending; never resubmits).
- **Approval policy**: recipes use `mode: 'always'` (SAP/NetSuite/Dynamics/
  Salesforce/金蝶/用友/approval systems/Jira/ServiceNow) or `mode: 'threshold'`
  (payment/refund: > 5,000 cents requires approval; > 500,000 declares finance/
  dual-control escalation). `reviewerRoles` map host role lookups; `chain` and
  `dualControl` are host-chain metadata because the kernel supports one approval step.
- **Adapter options**: `baseURL` (required; loopback only unless `allowRemote: true`;
  credentials/search/hash rejected), `fetch`, `authorize` (host predicate; default
  denies), `reviewer`/`reviewerRoles`, `summary`, `headers` (host-injected auth;
  reserved headers rejected; never audited), `lostReply` (mock helper) and
  `idempotencyKey` override. The raw business key is sent as `Idempotency-Key` and is
  never audited (audit has only the hashed kernel receipt key).
- **Mock ERP**: `examples/guardrails/mock-erp.mjs` (`startMockErp`, CLI `--port 0` /
  `--demo`) serves create/update/list/approve/cancel/receipt per recipe base path
  with `Idempotency-Key` dedupe, `x-mock-status: completed|pending|failed` and
  `x-mock-lost-reply: 1` (commits/stores then drops the reply); in-memory,
  single-tenant and loopback-only. No real ERP/network is called.
- **Limitations**: mock single-tenant/in-memory; no real auth/SSRF allowlist beyond
  loopback-by-default; approval chains/dual control host-owned; no auto-reconcile;
  recipe JSON files are repository reference data (built-ins ship in `dist` via
  `src/recipes.ts`). See [recipes/README.md](recipes/README.md) for the schema,
  endpoint contract and honest caveats.

## HTTP sidecar / OpenAPI gateway (`./http`)

```js
import {
  createGuardrailHttpGateway,
} from '@yuhangwu97/dsh-app-guardrails/http'

const gateway = createGuardrailHttpGateway({
  guardrail,                         // or mcp: proxy (exactly one)
  receiptStore,                      // same store as the guardrail; needed for receipt reads
  bearerTokens: { 'opaque-owner-token': { tenant: 'shop', user: 'lin' } },
  // or authenticate: (context) => principal | null;  or validateBearerToken: (token, context) => ...
  tenant: 'shop',                    // optional: only this tenant may use the gateway
  maxBodyBytes: 64 * 1024,           // default 64 KiB, 256..1 MiB
  timeoutMs: 15_000,                 // default 15 s, 100..60 s
  rateLimit: { max: 120, windowMs: 60_000 }, // or false; per authenticated principal, fixed window
  maxAuditEvents: 200,
  audit: (event) => {},              // optional gateway-level denial sink (no args/tokens)
})
const { port, url } = await gateway.listen() // loopback 127.0.0.1, port 0 = ephemeral
// POST /v1/authorize, /v1/approve, /v1/execute, /v1/reconcile; GET /v1/receipts/:key, /v1/audit
await gateway.close()                // graceful, idempotent; closes an owned MCP proxy too
```

- **Authentication is required by default.** No anonymous mode: without `authenticate`, `validateBearerToken` or `bearerTokens`, every request fails closed with `NOT_CONFIGURED` (503). Missing/invalid tokens fail `UNAUTHORIZED` (401); invalid/auth-provider failures fail closed. Body `principal` is optional and must exactly match the authenticated caller, otherwise `DENIED` (403). `authenticate` wins over bearer options; `bearerTokens` are compared with a constant-time equality check. The gateway never logs bodies, arguments, outputs, headers or tokens.
- **Routes and strict bodies:** only the six documented routes exist; unknown paths → 404 `NOT_FOUND`; known path with wrong method → 405 `METHOD_NOT_ALLOWED`. POST bodies must be `application/json` (optional `charset=utf-8`, no content encoding), ≤ `maxBodyBytes`, a single JSON object with only the documented fields; malformed/unknown/oversized fields → 400 `INVALID_INPUT`; oversized bodies → 413 `BODY_TOO_LARGE`; wrong content type/encoding → 415 `UNSUPPORTED_MEDIA_TYPE`. GET routes reject request bodies.
- **`POST /v1/authorize`** calls `guardrail.call`: reads execute after authorization; writes return `pending_approval` (or a stored receipt on replay, or `rejected`). **`POST /v1/approve`** calls `guardrail.decide` with the authenticated reviewer (owner self-approval and cross-tenant reviewers fail `DENIED`; approval executes once). **`POST /v1/execute`** goes through the same approval gate via `guardrail.call` — there is **no raw execute endpoint**; its optional `idempotencyKey` is validated and merged into `args.idempotencyKey` only when absent (must match if present) and never overrides the host-derived business key.
- **`GET /v1/receipts/:key`** reads the supplied `receiptStore`; a receipt must belong to the caller's tenant, and cross-tenant/missing keys both return 404 `NOT_FOUND`. Without `receiptStore` the route fails closed with `NOT_CONFIGURED`. **`POST /v1/reconcile`** with `requestId` calls read-only `guardrail.reconcile` (never resubmits; lost reply stays pending until confirmed); with `key` only it returns the stored receipt state from `receiptStore` (no requestId to reconcile). **`GET /v1/audit`** merges adapter + gateway events, filters by the caller's tenant, caps `limit` by `maxAuditEvents` (default 100, max 200) and returns allowlisted events only (`bounded: true`).
- **Responses:** success is `{ requestId, result }` (or `{ requestId, receipt }` / `{ requestId, events, count, bounded }`); errors are `{ requestId, error: { code, detail?, hint, retryable } }` with HTTP status from `GUARDRAIL_ERROR_DEFAULTS` (the 26-code table; unknown/internal errors map to `RUNTIME_FAILED` 500). Every response carries `x-request-id`; 429 carries `Retry-After: 1`; 413/5xx send `Connection: close`. Details are fixed/safe and never include arguments, output or secrets.
- **OpenAPI:** `guardrails/openapi.json` (OpenAPI 3.1.0) documents all six paths, request/response schemas, the 26-code error enum and `x-error-status-map`, bearer/custom auth, limits and limitations. It is included in the package (`files`) for consumers to import/serve as a static asset.
- **Limitations:** the sidecar is **not a hardened authN/authZ provider** — token validation and authorization are structural/injectable; there is **no TLS termination** (run behind a TLS reverse proxy), **no OAuth/OIDC login or token issuance**, **no streaming/SSE** (request/response JSON only; MCP SSE is separate), **no durable gateway state** beyond the supplied guardrail/MCP stores (in-memory or single-process file in 0.13.0), **no distributed rate limiter** (per-process fixed-window per principal), and no gateway-level WAF/SSRF/retry policy. The timeout is a response deadline: a timed-out write may still execute and must be reconciled, never blindly retried. Receipt lookup requires the same `receiptStore` used by the guardrail/MCP proxy.

## Write-Safe conformance (`./conformance`)

```js
import {
  runWriteSafeConformance,
  renderWriteSafeBadge,
  WRITE_SAFE_CONFORMANCE_CHECKS,
} from '@yuhangwu97/dsh-app-guardrails/conformance'

const { ok, checks, report } = await runWriteSafeConformance({
  guardrail,                    // or mcp: proxy; or http: { baseUrl, headersFor }; or create: async () => target
  tenant: 'shop',               // default principals derive from this tenant
  principals: { owner, reviewer, blocked, otherTenant, otherTenantReviewer }, // host authorize must accept/deny these
  tools: { read: { name, args, oversizedArgs? }, write: { name, args, alternateArgs?, sameKeyDifferentArgs?, lostReplyArgs?, knownFailureArgs?, oversizedArgs?, casArgs? } },
  now: () => new Date(),
  timeoutMs: 15_000,
})
const svg = renderWriteSafeBadge(report) // self-contained badge; no central service
```

- **Fourteen behavioral checks** (see [docs/write-safe-conformance.md](../docs/write-safe-conformance.md) for the full table): authorize-before-execute, approval-required predicate, owner-no-self-approve, reviewer-separation, business-key idempotency, same-key-different-args, lost-reply/reconcile-no-resubmit, receipt CAS (concurrent replay), fail-closed known failure, audit-no-args/PII, bounded args/output, tenant isolation, error-codes-26, approval-gated execute/no public raw execute.
- **Honest skips:** `checks[].ok: true` only when verified; a check that the adapter/fixture cannot exercise is reported with `ok: false, skipped: true, detail: "skipped: <reason>"`; `report.ok` is true only when no check failed; the badge is green (all verified), yellow (skips) or red (failures). The suite never turns a missing fixture into a pass. Execute counts come from allowlisted `execute` audit events (not args/output).
- **Targets:** built-in self-check kernel (no target), explicit kernel, MCP approval proxy (offline stdio fixture; known-failure skipped unless a fixture provides it; lost-reply runs last because the fixture may exit the server), and HTTP sidecar (loopback; provide `headersFor` per principal; verifies 404/405/415 mapping and tenant-scoped audit/receipts).
- **Not certification:** there is no central certification authority, audit opinion, SLA or security guarantee; the suite is a single-maintainer open-source self-check. A badge proves only that the reporter ran this suite against that target/config/date and should be published with the report/target/commit. Do not claim Write-Safe for an adapter unless its backing kernel/MCP/HTTP target passes and the adapter mapping is reviewed; adapters inherit kernel checks but have no separate level in 0.13.0. See [docs/write-safe-conformance.md](../docs/write-safe-conformance.md) for the third-party MCP self-check instructions, report shape, badge snippet and caveats.

## Adapters (`./adapters/*`): real vs structural verification

The adapter source still imports **no** framework packages (optional peers only); real packages are loaded only in `test/guardrails-real-adapters.test.mjs` (devDependencies) and are never part of `dist/` or the packed archive.

| Adapter | Verification in this repo | Tested version | Evidence / caveat |
| --- | --- | --- | --- |
| **Vercel AI SDK** | **Real integration** (offline) | `ai@7.1.20` (devDependency) | `ai.tool()` accepts `guardrailToVercelTool(...)` unchanged; real `generateText` + `StepCountIs` + `MockLanguageModelV4` ran a tool loop: call → `pending_approval` (no write) → manager approve → same-key replay `completed` (`idempotent: true`, one write); read tool returned `completed`. No provider/network calls. Tested only with `ai@7.1.20`; peer range is `>=4.0.0` and other versions are not verified. |
| **LangGraph** | **Real node-level integration** (offline) | `@langchain/langgraph@1.8.2` (devDependency) | Real `StateGraph` + `Annotation.Root` + `MemorySaver` + `interrupt()` + `Command({resume})`: `guardrailToLangGraphNode` returns `pending_approval`; `langGraphInterruptFromResult` payload is passed to `interrupt()`; owner self-approval is denied; manager approval writes once; resume returns the completed receipt; replay is idempotent; direct `guardrailToLangGraphTool().invoke` works. The tool shape `{name, description, schema, invoke}` remains **structural** and is not a `@langchain/core` `tool()` drop-in (that API expects `func`/a LangChain schema); host wraps it if needed. Tested only with 1.8.2; peer range is `>=0.2.0`. |
| **Mastra** | **Structural only** | `@mastra/core@1.91.0` **not installed** | `npm view` shows ~48.4 MB unpacked, 2,604 files, 30 direct dependencies plus transitive packages (ws, hono, execa, posthog-node, AI provider bridges, …); skipped under the size/time policy. Only the fake-shape test in `test/guardrails-package.test.mjs` and `mastraSuspendFromResult` structural payload are verified. |
| **Dify** | **Structural only** | No Dify server/API verified | `createDifyGuardrail` is tested with a fake `fetch` against the JSON tool-gateway contract (`GET /tools`, `POST /tools/call`); no real Dify server, workflow/app response shape, auth flow or version was tested. Dify's public API is workflow/app-oriented; the gateway shape is an adapter contract, not a verified Dify API. |

All adapters call the same kernel `call`/`decide`/`reconcile` and return the kernel result so the host can route `pending_approval`/`unknown`/`pending` states. The host binds the principal (closure/callback or framework context) and owns the approval UI and reconcile reader.

```js
// Vercel AI SDK shape: tool({ description, inputSchema, execute })
import { guardrailToVercelTool } from '@yuhangwu97/dsh-app-guardrails/adapters/vercel-ai-sdk'
const vtool = guardrailToVercelTool(guardrail, 'orders.refund', {
  description: 'Refund an order',
  inputSchema: { type: 'object' },
  principal: owner, // or (toolCallOptions) => principal
})
const result = await vtool.execute({ orderId: 'A42', refundId: 'rf-1' }, { abortSignal })

// Mastra shape: { id, description, inputSchema, execute }
import { guardrailToMastraTool, mastraSuspendFromResult } from '@yuhangwu97/dsh-app-guardrails/adapters/mastra'
const mtool = guardrailToMastraTool(guardrail, 'orders.refund', { description: 'Refund', inputSchema })
const pending = await mtool.execute({ orderId: 'A42', refundId: 'rf-1' }, { runtimeContext: { principal: owner } })
const suspend = mastraSuspendFromResult(pending) // { status: 'suspended', requestId, tool, approval } or null

// LangGraph shapes: { name, description, schema, invoke } and a node function
import { guardrailToLangGraphNode, guardrailToLangGraphTool, langGraphInterruptFromResult } from '@yuhangwu97/dsh-app-guardrails/adapters/langgraph'
const ltool = guardrailToLangGraphTool(guardrail, 'orders.lookup', { schema })
const read = await ltool.invoke({ id: 'A42' }, { configurable: { principal: owner } })
const node = guardrailToLangGraphNode(guardrail, 'orders.refund')
const out = await node({ input: { orderId: 'A42', refundId: 'rf-1' } }, { configurable: { principal: owner } })
const interruptPayload = langGraphInterruptFromResult(out.guardrail) // host calls its own interrupt(); do not import LangGraph here

// Dify structural JSON tool gateway: GET {toolsPath}, POST {callPath}
import { createDifyGuardrail } from '@yuhangwu97/dsh-app-guardrails/adapters/dify'
const dify = await createDifyGuardrail({
  baseURL: 'https://dify.example.com/v1', apiKey: process.env.DIFY_KEY, fetch: fetchImpl,
  tenant: 'shop', authorize, reviewer, reconcile, receiptStore,
  // defaults: toolsPath '/tools', callPath '/tools/call'
})
const dtools = await dify.listTools()
const dresult = await dify.call(owner, 'orders.write', { orderId: 'A42', refundId: 'rf-1' })
```

Dify gateway shape (structural): `GET {baseURL}{toolsPath}` → `{ tools: [{ name, description?, readOnly?, destructive?, inputSchema? }] }`; `POST {baseURL}{callPath}` with `{ tool, input }` → `{ output }` or `{ isError: true }`. Tool hints follow the same conservative rules (unknown/absent → write; host `readTools`/`writeTools` override). `apiKey` is sent only as `Authorization: Bearer ...` and is never audited or included in errors; the adapter has no SSRF allowlist, so restrict `baseURL` to trusted endpoints. `createDifyApprovalClient` is an alias.

### Relationship to DSH tool approval

The core SDK's `tool({ approval })` / `createToolApprovals` / `createApp` approvals remain the DSH reference adapter (approval predicate, `approval.reviewer`, `summary`, `approval.idempotencyKey`, `readReceipt`/`reconcile`, run claim, 26 codes). This package is standalone and does not depend on DSH or the core SDK; the kernel contract mirrors those semantics and the DSH adapter is a later integration, not a runtime dependency here.

## Limitations

- **Not published yet**; ready for release integration. Version 0.13.0 is a release candidate choice; the core SDK on `main` remains 0.12.0 until the release branch bumps versions.
- **Approval state is in memory** (requests, decisions, execution claims); a process restart loses pending approvals. Receipts can be memory, single-process file (`0600`, no cross-process lock) or PostgreSQL (`createPostgresReceiptStore`; structural pool, shared CAS, tenant-scoped listing, no raw args). Use PostgreSQL/downstream receipts for multi-node deployments.
- **No TTL/expiry**, no approval UI/notification, no delegation/N-eyes. Reconcile is host-invoked via `createReconcileWorker` (no timers/daemon; attempts/backoff are process-local; `null`/default reconcile leaves the outcome pending); there is no scheduler or automatic retry loop in the package.
- **Same-key/args binding**: new receipts/approvals carry an `argsHash` and reject a different snapshot with `INVALID_INPUT` before execute; secret-like keys (tokens, secrets, passwords, API keys, etc.) are excluded from the fingerprint so retries may omit/rotate them, and legacy receipts without a hash keep replay compatibility. Stored receipts do not contain raw arguments.
- **Postgres receipt store**: output is bounded to 16 KiB (the kernel default; a kernel configured above 16 KiB cannot store such a receipt there); custom schema/table names need matching operator DDL; CAS conflicts return `false` (not a thrown `REVISION_CONFLICT`), as required by the kernel's race handling; corrupt rows fail `INVALID_OUTPUT`.
- **Audit export/SIEM**: in-memory exporter buffer, allowlist-only fields, field-name redaction (`redactKeys`) and 30-day default retention; no PDF export, no WORM/immutable archive, no durable archive and no SIEM acknowledgement/retry queue. Splunk HEC / Elastic bulk / Teams MessageCard payloads are structural contracts with injectable fetch, not verified against real services; tokens are header-only and never audited; no secrets in fixed errors.
- **No exactly-once across systems**: downstream idempotency + atomic receipts are required; external retries outside the kernel can duplicate effects if the downstream ignores the key.
- **MCP**: annotations/elicitation are untrusted/not used as approval; HTTP transport now has static headers/headerProvider/oauth Bearer/SSRF guard/redirect handling/status mapping/rate limiting/onApproval (offline fake-fetch tests), but there is no automatic reconnect, no OAuth refresh/authorization-code flow, no transparent proxy-server mode, and a dead server on lost reply is handled by reconcile only. Stdio is unchanged. Rate limits are per-process/in-memory with a fixed window; they are not a distributed limiter.
- **Approval inbox**: memory/file/custom stores only (file single-process, no lock); no DB/Postgres adapter; no background timers/daemon (host calls `tick()`); channel payloads/webhooks are structural + injectable fetch/send (no real Feishu/DingTalk/WeCom/Slack/Teams/Email delivery or credentials, no signed action callbacks); no real HTTP server for inbox buttons; owner cannot approve but can reject (withdraw); no re-delegation chains; comments live in authenticated views but are never audited or sent to channels; approve decisions do not execute business writes (host applies the outcome through the guardrail/kernel).
- **Dify**: the structural gateway shape is an adapter contract, not a verified Dify API; no real Dify server/API was tested; no workflow/app-specific response parsing beyond `{output}`/`{isError}`; no SSRF allowlist; `apiKey` only as `Authorization: Bearer`.
- **Frameworks**: Vercel AI SDK is verified with real `ai@7.1.20` only; LangGraph is verified at the node/`StateGraph`/`interrupt()` level with real `@langchain/langgraph@1.8.2` only (its structural tool shape is not a `@langchain/core` `tool()` drop-in); Mastra (`@mastra/core@1.91.0`, ~48 MB) and Dify are structural-only; other versions/peers are not verified. `execute` returns the kernel result rather than raw output (unwrap `output` only when `status === 'completed'`), and approval/suspend/interrupt mapping is host-driven. Real tests use mock models/state; no real model provider, API key, GUI or Dify server is used.
- **Secrets/PII**: args are never audited/logged by the kernel, but they are held in memory in approval requests; default summaries show non-secret args (custom `summarize` for PII); receipts store bounded output (business data, not audited); no encryption at rest.
- **Audit**: best-effort, bounded in-memory buffer plus the optional exporter/SIEM adapters above; no durable/tamper-evident archive.
- **No new error codes**; 26 existing names only. Unavailable providers map to `NOT_CONFIGURED`/health, not a 27th code.
- **Write recipes/mock ERP**: contract skeletons only (not verified against real SAP/NetSuite/Dynamics/Salesforce/金蝶/用友/钉钉/企微/飞书/Jira/ServiceNow/payment APIs); the mock sandbox is single-tenant, in-memory, loopback-only; `baseURL` defaults to loopback unless `allowRemote: true`; approval `chain`/`dualControl` beyond one kernel approval and `reviewerRoles` lookup are host responsibilities; recipe JSON files under `guardrails/recipes/` are reference data and not in the current npm pack payload (built-in recipes ship in `dist/recipes.js`).
- **HTTP sidecar**: auth is injectable/structural only (no identity provider, OAuth server, TLS termination, WAF/SSRF policy or login UI); no streaming/SSE; no persistent gateway state beyond the supplied stores; per-process fixed-window rate limit only; the deadline may time out a write that still executes (reconcile, don't retry); receipt lookup requires the shared receipt store; no production-hardening guarantee — run on loopback or behind a TLS reverse proxy and authenticated caller boundary.
- **Write-Safe conformance**: self-check, not certification; single maintainer, no central badge registry/auditor/SLA; skipped checks are real gaps and must not be reported as verified; fixtures (`tools`, `principals`, `headersFor`, lost-reply/known-failure/oversized-output args) are required to exercise adapter-specific invariants and are the caller's responsibility; adapters have no separate conformance level in 0.13.0; the suite is offline/loopback only and does not contact real providers, ERP or MCP servers; a badge only reflects the reporter's run.
- **No network tests**: real adapter tests are offline (`MockLanguageModelV4` for `ai`; `MemorySaver` + fake state for LangGraph); no real model/provider calls, no Dify server, no real Mastra install. `ai` and `@langchain/langgraph` are devDependencies only; `@mastra/core` is not installed (size blocked).

## Verify

```sh
# from the repository root (Node 24.24.0)
npx tsc -p guardrails/tsconfig.json
# optional: install guardrails devDependencies to enable the real-adapter tests
npm ci --prefix guardrails --ignore-scripts
node --test test/guardrails-package.test.mjs test/guardrails-real-adapters.test.mjs test/guardrails-recipes.test.mjs test/guardrails-p0-inbox.test.mjs test/guardrails-p0-ops.test.mjs test/guardrails-http-conformance.test.mjs
```

- `test/guardrails-p0-inbox.test.mjs` (10 tests, always runs, offline): MCP HTTP SSRF/header injection/headerProvider/OAuth/redirect/status mapping/timeouts; per-tenant/tool rate limiting fixed window + concurrency + `maxTenants` + audit; `onApproval` (safe view, once per new request, best-effort, inbox wiring); inbox multi-level/SoD/distinct-reviewer/reject/idempotent decisions/tenant isolation; delegation no self/requester/re-delegation/no widening; reminders/escalation/tick/timeout; Feishu/DingTalk/WeCom/Slack/Teams/Email structural payloads + fake-fetch webhooks + channel failures; memory/file stores, persistence, bounds, audit allowlist.
- `test/guardrails-http-conformance.test.mjs` (12 tests, always runs, offline): HTTP sidecar default-auth fail-closed; custom authenticate/tenant/body principal; authorize/approve/execute/idempotency/receipts/tenant-scoped audit; lost-reply reconcile + key lookup; strict JSON/content-type/fields/method/route/body bounds; per-principal rate limit + timeout; graceful close; Write-Safe self-check 14/14; explicit kernel/create/failure visible; MCP proxy 13 pass + 1 honest skip; HTTP gateway 14/14; manifest/root index/OpenAPI shape.
- `test/guardrails-package.test.mjs` (17 tests, always runs): build artifacts/manifest/`npm pack` payload, kernel invariants, MCP proxy (offline stdio fixture), structural adapters (fakes/fake fetch), receipt-store CAS/file behavior.
- `test/guardrails-p0-ops.test.mjs` (8 tests, always runs): Postgres receipt store fake-pool CAS/list/errors/no raw args, same-key/different-args detection + legacy compatibility, reconcile worker (pending→completed/failed/null/backoff/exhausted/CAS retry/guardrail mode/no execute), audit exporter (redaction/retention/JSON/CSV) and Splunk/Elastic/Teams structural adapters with fake fetch.
- `test/guardrails-real-adapters.test.mjs` (4 tests): real `ai@7.1.20` (`tool()`/`generateText`/`MockLanguageModelV4`), real `@langchain/langgraph@1.8.2` (`StateGraph`/`interrupt()`/`Command(resume)`), devDependency pin/pack-safety checks, and Mastra/Dify structural-only assertions. The `ai` and LangGraph tests skip with an explicit reason if their devDependencies are not installed (root `npm ci` does not install guardrails devDependencies).
- No network, no DSH runtime, no model key; real adapter tests and SIEM adapters use mocks/fakes. See [docs/guardrails-package.md](../docs/guardrails-package.md) for release/publish integration notes and the verification matrix.

MIT License.
