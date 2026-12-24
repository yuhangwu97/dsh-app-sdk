# @yuhangwu97/dsh-app-guardrails

Framework-agnostic **write guardrail kernel** for agent tools: **authorize → approve → execute(business idempotency key) → reconcile → receipt/audit**.

It is an **independent package**: no DSH runtime and no `@yuhangwu97/dsh-app-sdk` dependency. The root entry is self-contained; the MCP adapter lives in `./mcp` and adds `@modelcontextprotocol/client` 2.2.0; optional structural adapters live in `./adapters/*`.

Status: **0.13.0, independent package ready for release integration; not published yet.** The core SDK in this repository is still 0.12.0 until the release branch bumps versions. See [docs/guardrails-package.md](../docs/guardrails-package.md) for release/publish wiring notes and limitations, and [docs/write-guardrail-kernel.md](../docs/write-guardrail-kernel.md) for the framework-agnostic spec.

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
}
```

`createMemoryReceiptStore()` is process-local. `createFileReceiptStore(absolutePath)` writes an atomic JSON map with mode `0600` (temp + rename); it has no cross-process lock and is for single-process prototypes/tools. Use a database/downstream receipt store for multi-node deployments.

### Audit event shape

Allowlisted fields only: `{ type: 'invoke' | 'deny' | 'approval' | 'execute' | 'receipt' | 'reconcile', at, tenant?, user?, tool?, requestId?, key?, decision?, status?, code?, readOnly?, replayed? }` where `key` is the hashed receipt key. **Never** arguments, output, approval summaries, raw business keys, headers, tokens or PII. A throwing audit sink never fails the operation; the in-memory buffer is bounded.

### Error codes

`GUARDRAIL_ERROR_CODES` has 26 names matching the SDK error table: `ABORTED`, `BODY_TOO_LARGE`, `DELEGATION_LIMIT`, `DENIED`, `INSTALL_FAILED`, `INSUFFICIENT_EVIDENCE`, `INVALID_INPUT`, `INVALID_OUTPUT`, `MEMORY_CONFLICT`, `METHOD_NOT_ALLOWED`, `MISSING_RECEIPT`, `MODEL_LIMIT`, `MODEL_UNAVAILABLE`, `NOT_CONFIGURED`, `NOT_FOUND`, `PLUGIN_CAPABILITY_MISSING`, `PLUGIN_CONFLICT`, `QUOTA_EXCEEDED`, `REVISION_CONFLICT`, `RUNTIME_FAILED`, `TENANT_BUSY`, `TIMEOUT`, `TOOL_FAILED`, `UNAUTHORIZED`, `UNEXPECTED_TOOL`, `UNSUPPORTED_MEDIA_TYPE`. No `CAPABILITY_UNAVAILABLE`/27th code.

`GuardrailError` exposes `code`, `detail?`, `hint`, `status`, `retryable`, `knownFailure`. `TOOL_FAILED`, `ABORTED` and `TIMEOUT` for a write never prove the write did not happen; treat the outcome as unknown and reconcile.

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
- MCP annotations, elicitation, server-side idempotency, HTTP auth headers, SSRF allowlists and reconnect-after-dead-connection are **not** solved by this prototype-grade adapter; see limitations.

## Structural adapters (`./adapters/*`)

**Honest caveat:** the Vercel AI SDK, Mastra and LangGraph adapters are **structural/interface-level wrappers** tested against fake shapes in `test/guardrails-package.test.mjs`. They do **not** import or install `ai`, `@mastra/core` or `@langchain/langgraph` (optional peers only) and have **not** been verified against real framework versions. Verify APIs/versions in your own app. The Dify adapter targets a small JSON tool-gateway shape over HTTP (with injectable `fetch`), tested against a fake fetch, not a real Dify server or a specific Dify version.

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
- **Approval state is in memory** (requests, decisions, execution claims); a process restart loses pending approvals. Receipts can be memory or single-process file (`0600`, no cross-process lock). Use a shared database/downstream receipt store for multi-node deployments.
- **No TTL/expiry**, no approval UI/notification, no delegation/N-eyes, no automatic reconcile worker. The host calls `reconcile`; `null` (default) leaves the outcome pending.
- **Same key with different arguments is not detected**: replay returns the existing receipt; store an args fingerprint and reject mismatches in production (open kernel item).
- **No exactly-once across systems**: downstream idempotency + atomic receipts are required; external retries outside the kernel can duplicate effects if the downstream ignores the key.
- **MCP**: annotations/elicitation are untrusted/not used as approval; stdio is tested, HTTP transport is basic URL validation only (no custom headers/OAuth/redirect/SSRF guard); no automatic reconnect; a dead server on lost reply is handled by reconcile only. The proxy is a client-side wrapper, not a transparent proxy server.
- **Dify**: the structural gateway shape is an adapter contract, not a verified Dify API; no real Dify server was tested; no workflow-specific response parsing beyond `{output}`/`{isError}`.
- **Frameworks**: Vercel AI SDK/Mastra/LangGraph wrappers are structural, not tested against real versions; peers optional; `execute` returns the kernel result rather than raw output (unwrap `output` only when `status === 'completed'`), and approval/suspend/interrupt mapping is host-driven.
- **Secrets/PII**: args are never audited/logged by the kernel, but they are held in memory in approval requests; default summaries show non-secret args (custom `summarize` for PII); receipts store bounded output (business data, not audited); no encryption at rest.
- **Audit**: best-effort, bounded in-memory buffer; no durable/tamper-evident archive.
- **No new error codes**; 26 existing names only. Unavailable providers map to `NOT_CONFIGURED`/health, not a 27th code.
- **No framework installs or network tests** in this package; tests are offline.

## Verify

```sh
# from the repository root (Node 24.24.0)
npx tsc -p guardrails/tsconfig.json
node --test test/guardrails-package.test.mjs
```

The tests build artifact checks, kernel invariants, MCP proxy (offline stdio fixture), all four structural adapters (fakes/fake fetch), and receipt-store CAS/file behavior. They require no network, no DSH runtime, no model key and no framework packages. See [docs/guardrails-package.md](../docs/guardrails-package.md) for release/publish integration notes.

MIT License.
