# Write guardrail kernel: authorize, approve, execute, reconcile, receipt

Status: **P2 first-step design spec + runnable MCP MVP prototype (2026-12-24). Not a published package.** The kernel is framework-, transport-, storage- and model-agnostic; the first executable adapter is the [MCP approval proxy MVP](mcp-approval-proxy.md) in [`examples/guardrails/mcp-approval-proxy.mjs`](../examples/guardrails/mcp-approval-proxy.mjs) with offline tests in [`test/mcp-approval-proxy.test.mjs`](../test/mcp-approval-proxy.test.mjs).

Related reading: [tool approval](tool-approval.md) (the current DSH adapter and reference implementation), [errors](errors.md), [MCP tools](mcp.md), [enterprise capability layer design](enterprise-capability-design.md), [capability layer plan](capability-packs-plan.md), [testing host models](testing.md).

## 1. Why a kernel

Agents now write to business systems: refunds, orders, tickets, invoices, records, messages. The dangerous failures are not only "the model did something wrong"; they are integration semantics around a write:

| Failure | What goes wrong | Kernel control |
| --- | --- | --- |
| Unapproved write | A tool executes directly; approval is optional, UI-only, or bypassable by a prompt | Authorize before execute; write approval predicate (default required); owner cannot self-approve; no execute path without approval when required |
| Duplicate write | A retry after timeout, a lost reply, a replayed branch, or a repeated approval executes the write again | Business idempotency key, receipt CAS, at-most-once dispatch per key; replay returns the stored receipt |
| Unreconciled write | The reply is lost after the write; a naive retry duplicates it, a naive failure loses the outcome | Pending receipt + read-only reconcile; never auto-resubmit an unknown outcome |
| Unauditable write or secret leak | Args, PII or tokens end up in logs; or there is no event at all | Allowlisted audit events only; no args/output/summary/secrets; bounded retention; best-effort sink |
| Wrong classification or cross-tenant access | A server's `readOnlyHint` is trusted; a tenant is taken from model input | Conservative classification (unknown = write); tenant comes from the authenticated host principal; tenant-scoped keys and denials |
| Split brain or self-approval | The requester or the model approves itself; two concurrent approvals both execute | Reviewer separation (same tenant, different user) plus host predicate; CAS/atomic execution claim |

Approval / human-in-the-loop building blocks exist in several ecosystems: Vercel AI SDK (`tool()` / tool approval and execute hooks), Mastra (suspend/resume and tool approval patterns), LangGraph (interrupts and checkpointers), Dify (human-input and tool nodes), and this SDK's own [tool approval](tool-approval.md) (`tool({ approval })` + `createToolApprovals`/`createApp` approvals). Their APIs and guarantees differ and change between versions; verify the exact names and semantics of the version you use. The gap this kernel targets is not "approvals do not exist"; it is a small, portable contract that makes **authorization, reviewer separation, business-key idempotency, receipt CAS, reconcile-without-resubmit, bounded output and PII-free audit** explicit and testable across frameworks. No claim is made that any named framework lacks approval features.

## 2. Scope and non-goals

In scope:

- The portable kernel contract: principal/tenant, tool, approval request/decision, receipt, reconcile, audit, store ports.
- Invariants, state machine, idempotency requirements, error-code mapping (the 26 existing `DshError` codes; no 27th), adapter mapping, distribution plan and migration notes.
- One executable prototype in this repository: an MCP tools wrapper that enforces the write path end to end offline.

Non-goals for this step:

- No new npm package, publish, `package.json`, release or root-export change. The distribution name `@yuhangwu97/dsh-app-guardrails` is a later step.
- No model, LLM, workflow engine, approval UI, IAM/SSO, notification transport or MCP server implementation.
- No claim of distributed exactly-once transactions; see [§4](#4-invariants).
- No replacement of the current SDK primitives: [tool approval](tool-approval.md) remains the DSH reference adapter and keeps its behavior.

## 3. Concepts and contracts

The TypeScript shapes below are the contract the kernel should present. They are intentionally independent of DSH, MCP, Zod, model providers and a particular database. The prototype implements the same ideas in ESM JavaScript.

### 3.1 Principal and tenancy

```ts
interface Principal {
  readonly tenant: string
  readonly user: string
}
```

- The host authenticates the principal at its boundary; it is never taken from model output, tool arguments, prompt text or approval summaries.
- `tenant` is the hard isolation boundary; `user` is the actor identity used for ownership and reviewer separation.
- Every approval, receipt, store key and audit event is tenant-scoped. Cross-tenant read, approve, reject, reconcile or execute is denied before any tool execution.

### 3.2 GuardrailTool

```ts
type MaybePromise<T> = T | Promise<T>

interface GuardrailTool<I, O> {
  name: string
  description: string
  inputSchema: JSONSchema // closed, bounded, validated before authorization/approval
  annotations?: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean } // adapter hints, untrusted

  authorize(principal: Principal, input: I): MaybePromise<boolean>

  approval?: {
    /** Default true for writes. Evaluated once on the validated snapshot; false permits direct execution. */
    required?: true | ((input: I, principal: Principal) => MaybePromise<boolean>)
    /** Optional host predicate, ANDed with the kernel rule: same tenant and reviewer !== owner. */
    reviewer?: (reviewer: Principal, request: ApprovalView) => MaybePromise<boolean>
    /** Bounded, redacted request text shown to the reviewer; never the full raw args by default. */
    summary?: (input: I, principal: Principal) => MaybePromise<string>
    /** Required for writes: stable business key, e.g. an order or refund id. */
    idempotencyKey: (input: I, principal: Principal) => MaybePromise<string>
  }

  /** Read-only outcome check against the receipt store and the business system; default returns null. */
  reconcile?: (context: ReconcileContext<I>) => MaybePromise<ReconcileResult<O>>

  execute(input: I, context: ExecuteContext): MaybePromise<O | { output: O; receipt?: unknown }>
}
```

Semantics:

- `annotations` are adapter hints and are **untrusted**. Host policy may force a tool to read or write. Missing or contradictory annotations mean write. Read tools still require `authorize`.
- Writes require `approval.required` to default to `true` and require `approval.idempotencyKey`; absent/invalid key material fails closed (`INVALID_INPUT`).
- The approval predicate runs once on the validated, non-transforming snapshot. A schema or hook that would change the snapshot between approval and execution is rejected. Predicate errors or non-boolean answers fail closed (`INVALID_INPUT`).
- `execute` must be unreachable from the model or runtime without passing through the kernel's approval/claim gate. It receives the business `idempotencyKey`, the original `principal`, an `AbortSignal`, and (in DSH) an access re-check such as `checkAccess`.
- The business service must validate resource ownership/version at execution time and perform the write idempotently under the key (or the host must guarantee an equivalent receipt). Kernel dispatch exclusion does not replace a downstream transaction.
- `reconcile` is read-only. It must never call `execute` or the write tool. It returns `{ status: 'completed', output }`, `{ status: 'failed' }`, or `null` (unknown, default). `failed` is allowed only when the business system confirms the write did not commit and will not commit.

### 3.3 ApprovalRequest, ApprovalView and Decision

```ts
type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'unknown'

interface ApprovalRequest {
  id: string
  tool: string
  tenant: string
  owner: Principal // { tenant, user }
  argsSnapshot: unknown // stored in the approval store only; never audited or logged
  summary: string // bounded, redacted; the reviewer-facing text
  receiptKey: string // hash of [tenant, tool, businessKey]
  status: ApprovalStatus
  executionStarted: boolean // true once the execution claim was taken
  createdAt: string
  updatedAt: string
  revision: number
  decision?: { by: Principal; decision: 'approve' | 'reject'; at: string }
}

interface ApprovalView { // what a reviewer or host UI sees; no raw args
  requestId: string
  tool: string
  tenant: string
  owner: { tenant: string; user: string }
  summary: string
  status: ApprovalStatus
  createdAt: string
  updatedAt: string
}

type Decision = { actor: Principal; kind: 'approve' | 'reject' }
```

- A request snapshots the validated arguments; execution uses the snapshot, not re-supplied model input.
- `ApprovalView` and the reviewer predicate receive metadata and the bounded summary, not raw tool arguments. A host that needs more context should query its own business system rather than widening the summary.
- Only a `pending` request may be approved or rejected. Decisions are immutable. Owner self-approval and cross-tenant decisions are denied. Replaying a decision never re-executes an already claimed request; replaying a reject/approve returns the current state.
- `argsSnapshot` is business data: protect it with the same access controls as the business system. It is never written to the audit sink or logs.
- `reconcile` is a separate operation in this kernel, though the DSH adapter exposes it as a decision value (`approve | reject | reconcile`) for compatibility; both map to the same read-only reconcile contract.

### 3.4 Receipt and CAS

```ts
type ReceiptStatus = 'completed' | 'failed' | 'pending'

interface Receipt<O = unknown> {
  key: string // opaque, tenant/tool scoped key; hash of [tenant, tool, businessKey]
  status: ReceiptStatus
  output: O | null // bounded and validated; present only for completed
  tool: string
  tenant: string
  user: string
  createdAt: string
  updatedAt: string
  revision: number
}

interface ReceiptStore {
  read(key: string): Promise<Receipt | null>
  /** Atomic compare-and-swap: create (expected null), or replace when expected.revision matches. */
  compareAndSwap(key: string, expected: Receipt | null, next: Receipt): Promise<Receipt | false>
}
```

- `pending` means claimed, in flight, or outcome unknown. It is a first-class durable state, not an error.
- `completed` and `failed` are terminal for replay: the same business key returns the same receipt. A business correction needs a new business key (or an explicit corrective workflow), never a silent overwrite.
- `output` is validated against the tool output schema and bounded before it becomes a receipt. Malformed or oversized output does not prove the write did not happen: keep the receipt pending and reconcile.
- `compareAndSwap` must be atomic per key in the store of record (single logical store; an implementation may use a database transaction, unique constraint or revision check). A lost CAS race must not execute the tool a second time.
- The receipt key is derived from `(tenant, tool, businessKey)`; it is safe to record in audit events. Never log or audit raw arguments, raw business keys, tokens or outputs.

### 3.5 Reconcile

```ts
type ReconcileResult<O> = { status: 'completed'; output: O } | { status: 'failed' } | null

interface ReconcileContext<I> {
  principal: Principal
  requestId: string
  tool: string
  input: I // the approved snapshot, for the host's read-only lookup
  key: string // receipt key
  idempotencyKey: string // business key, for the business system's lookup
}
```

- `reconcile` reads the receipt store and then the host business system if needed. It must not call `execute` or `tools/call`.
- `null` is the default and the safe answer when outcome is unknown. `failed` requires positive confirmation from the business system.
- A successful reconcile CAS-updates `pending` to `completed`/`failed`; a store failure leaves the receipt pending. Reconcile errors never resubmit.
- The host decides who may reconcile (owner, reviewer or admin); the kernel still enforces tenant equality and a host authorization check.

### 3.6 AuditEvent

```ts
type AuditType = 'invoke' | 'deny' | 'approval' | 'execute' | 'receipt' | 'reconcile'

interface AuditEvent {
  type: AuditType
  at: string // ISO 8601
  tenant?: string
  user?: string
  tool?: string
  requestId?: string
  key?: string // hashed receipt key only
  decision?: 'requested' | 'approved' | 'rejected' | 'denied'
  status?: string
  code?: string // existing DshError code
  readOnly?: boolean
  replayed?: boolean
}
```

- The event field allowlist above is the whole payload. **Never** include tool arguments, output, approval summaries, raw business keys, headers, credentials, tokens, PII or free-form error messages.
- Emit events for reads, denies, approval lifecycle, execution attempts, receipt transitions and reconciles; no silent capture.
- The sink is best-effort: a sink failure must not fail or roll back a write. Durable, immutable archives are a separate host concern with their own retention and access controls.
- Events are bounded by retention/count policy. An event may carry the receipt key hash (not the raw business key) for correlation.

### 3.7 Store ports

| Port | Responsibility | Minimum semantics | Reference implementations |
| --- | --- | --- | --- |
| Approval store | Requests, snapshots, decisions, execution claim | CAS/revision per request; tenant-scoped; fail closed on corruption; single execution claim | Checkpoint store / memory / file / PostgreSQL (shared CAS) |
| Receipt store | `pending`/`completed`/`failed` receipts keyed by receipt key | Atomic `compareAndSwap`; fail closed on unreadable/corrupt data; no cross-tenant listing | Memory + atomic 0600 file (single process) + `createPostgresReceiptStore` (shared CAS, tenant-scoped list, bounded output/args hash) |
| Audit sink | Append-only events | Best-effort, bounded, allowlisted fields; retention policy host-owned | Trace/audit journal, external log/archive |
| Optional checkpoint/workflow store | Durable workflow state around approvals | Existing SDK/durable workflow semantics | `memoryCheckpointStore`, file/SQLite/PostgreSQL adapters |

The kernel does not require one database. It requires that each execution has a single authoritative approval/receipt store and CAS primitive; a stale cache or an eventually consistent read cannot authorise a second dispatch.

### 3.8 Error mapping (26 existing codes, no 27th)

Guardrails reuse the existing `DSH_ERROR_CODES` from [errors](errors.md) (26 codes). No 27th `CAPABILITY_UNAVAILABLE` code is added; this matches the capability layer decision documented in [capabilities](capabilities.md). Unavailable tooling or providers are reported with `NOT_CONFIGURED`/health metadata, not a new code.

| Code | HTTP | Guardrail use |
| --- | --- | --- |
| [`DENIED`](errors.md#denied) | 403 | Authorization false/error; tenant mismatch; reviewer is owner or not allowed; conflicting decision; policy deny |
| [`NOT_CONFIGURED`](errors.md#not_configured) | 503 | Missing approval/receipt/reviewer infrastructure; MCP server unavailable; capability/provider not configured |
| [`INVALID_INPUT`](errors.md#invalid_input) | 400 | Invalid args/schema/bounds; missing or invalid business idempotency key; conflicting tool policy; invalid decision/options; predicate failure |
| [`INVALID_OUTPUT`](errors.md#invalid_output) | 502 | Malformed or oversized tool output, receipt or reconcile result; schema mismatch |
| [`TOOL_FAILED`](errors.md#tool_failed) | 502 | Business/tool failure (known `isError`), MCP transport error, or unknown dispatch outcome reported to the caller; **does not imply the write did not happen**; pair with pending receipt and reconcile |
| [`ABORTED`](errors.md#aborted) | 504 | Caller cancel or deadline; a write may have reached the system: keep pending receipt and reconcile |
| [`TENANT_BUSY`](errors.md#tenant_busy) | 429 | Per-tenant capacity/backpressure, e.g. approval store full or bounded worker pool saturated |
| [`RUNTIME_FAILED`](errors.md#runtime_failed) | 500 | Host/runtime crash or internal inconsistency; fail closed and reconcile |
| [`NOT_FOUND`](errors.md#not_found) | 404 | Unknown tool, request or receipt where the host maps it that way |
| [`QUOTA_EXCEEDED`](errors.md#quota_exceeded) | 429 | Host write/quota budget exceeded |
| [`REVISION_CONFLICT`](errors.md#revision_conflict) | 409 | Host revision/CAS conflict in approval or business state |
| [`MEMORY_CONFLICT`](errors.md#memory_conflict) | 409 | Conversation-memory version conflict (existing meaning; not reused for receipts) |
| [`MISSING_RECEIPT`](errors.md#missing_receipt) | 502 | A host workflow requires a receipt that was not produced |
| [`UNAUTHORIZED`](errors.md#unauthorized) | 401 | Transport boundary missing/invalid authenticated session |
| [`TIMEOUT`](errors.md#timeout) | 504 | Client/HTTP request timeout; treat a write timeout as unknown outcome, not as "not executed" |
| [`BODY_TOO_LARGE`](errors.md#body_too_large), [`UNSUPPORTED_MEDIA_TYPE`](errors.md#unsupported_media_type), [`METHOD_NOT_ALLOWED`](errors.md#method_not_allowed) | 413/415/405 | HTTP boundary only; unchanged |
| [`MODEL_UNAVAILABLE`](errors.md#model_unavailable), [`MODEL_LIMIT`](errors.md#model_limit), [`DELEGATION_LIMIT`](errors.md#delegation_limit) | 502 | Model layer; unchanged |
| [`PLUGIN_CAPABILITY_MISSING`](errors.md#plugin_capability_missing), [`PLUGIN_CONFLICT`](errors.md#plugin_conflict), [`INSTALL_FAILED`](errors.md#install_failed), [`UNEXPECTED_TOOL`](errors.md#unexpected_tool) | 500/409/500/500 | Plugin install/adoption; unchanged |
| [`INSUFFICIENT_EVIDENCE`](errors.md#insufficient_evidence) | 422 | Knowledge answers; unchanged |

The exact code for an unknown tool is adapter-defined (`NOT_FOUND` in the prototype; `DENIED` where exposing existence is a policy concern). Unknown write outcomes should be represented as a pending receipt and a `needsReconcile` result; if an error code must be returned, `TOOL_FAILED`/`ABORTED`/`TIMEOUT` mean "outcome unknown", never "no write happened".

## 4. Invariants

1. **Authorize before execute.** Every call validates the principal, arguments and authorization before approval or execution; no tool runs on an unauthorized request. Re-check access at dispatch when the host supports revocation (`checkAccess`).
2. **Approval predicate is explicit and stable.** Writes default to required approval. A predicate returning `false` permits direct execution only as an explicit host decision, evaluated once on the validated snapshot; errors/non-booleans fail closed (`INVALID_INPUT`). The approved snapshot is never repriced or mutated before execution.
3. **No unapproved execution.** The model, runtime and transport cannot invoke `execute` directly for a write that requires approval. Only an approved request with a valid execution claim can dispatch. Reads skip approval only when host policy and conservative classification agree they are reads.
4. **Reviewer separation.** The reviewer is an authenticated principal in the same tenant and a different user from the owner; a host `reviewer` predicate may further restrict. The owner cannot self-approve, and neither the model nor tool arguments can supply the reviewer identity.
5. **Business idempotency key, not an args hash.** Non-idempotent writes use a stable business key from the business identity. An args hash is forbidden for non-idempotent writes because cosmetic input changes create new writes, equal-args legitimate writes merge, and hashing PII/secrets is not a privacy control. Missing/invalid keys fail closed (`INVALID_INPUT`).
6. **Receipt store CAS and a single claim.** A pending receipt is created by CAS before dispatch; only the CAS winner dispatches. Completion/failure updates by CAS against the pending revision. A concurrent or replayed call returns the stored receipt and never dispatches twice.
7. **Lost reply means reconcile, not resubmit.** Timeout, abort, connection loss or a lost reply leaves the receipt `pending`; a retry/approval replay must not re-execute. Reconcile reads the receipt store and the business system, is read-only, defaults to `null`, and only confirms `completed`/`failed`.
8. **Fail closed.** Missing authorization, reviewer, classifier, schema, store, key material or reconcile confirmation denies or blocks; unknown annotations mean write; corrupt/unreadable store state blocks; errors never include server details, args or secrets.
9. **Audit has no args, output, summaries or secrets.** Events use the allowlisted fields only; audit is best-effort and never changes an outcome; every stage (invoke/deny/approval/execute/receipt/reconcile) emits events; there is no silent capture.
10. **Bounded data.** Tool arguments, approval summaries, output, reconcile output, approval/audit counts and tool lists are bounded. Oversized or malformed data fails closed (`INVALID_INPUT`/`INVALID_OUTPUT`), and a failed output cannot be mistaken for a failed write.
11. **Tenant isolation.** Tenant comes from the authenticated principal; approval, receipt and audit keys are tenant-scoped; cross-tenant access is denied; stores never list across tenants.
12. **No silent capture / no secret logging.** Args may contain secrets; the kernel never logs or audits them. Default summaries redact secret-like keys and truncate; hosts remain responsible for PII in custom summaries and business output in receipts.
13. **TTL and default reconcile.** Approval TTL/expiry is optional and host-configured; an expired or rejected request never executes. The default reconcile callback returns `null`, so an unknown outcome stays pending rather than being guessed.
14. **Exactly-once vs at-least-once.** The kernel provides **at-most-once dispatch** per `(tenant, tool, businessKey)` while its approval/receipt store is authoritative and CAS holds, and retries return the same receipt. End-to-end **exactly-once effects** require the downstream business system to make the write idempotent under the key and record its receipt atomically. Without that, a lost reply can leave a committed write with an unknown result (handled by reconcile/compensation), and an external retry outside the kernel could duplicate it. Do not claim distributed exactly-once transactions.

## 5. State machine

```mermaid
stateDiagram-v2
    [*] --> Requested: write tool call
    Requested --> Denied: authorization or policy deny
    Requested --> PendingApproval: approval required (default)
    Requested --> Executing: approval not required (explicit predicate false)
    PendingApproval --> Approved: reviewer approves (same tenant, not owner)
    PendingApproval --> Rejected: reviewer rejects
    PendingApproval --> Expired: TTL elapsed
    Approved --> Executing: CAS claim pending receipt
    Executing --> Completed: valid output, CAS completed receipt
    Executing --> Failed: known failure, CAS failed receipt
    Executing --> Unknown: lost reply, timeout or crash
    Unknown --> Completed: reconcile confirms completion
    Unknown --> Failed: reconcile confirms failure
    Unknown --> Unknown: reconcile returns null (default)
    Completed --> [*]: replay returns stored receipt
    Failed --> [*]: replay returns stored receipt
    Rejected --> [*]
    Expired --> [*]
    Denied --> [*]
```

Notes:

- The direct `Requested --> Executing` edge is allowed only when `approval.required` is explicitly `false` for that input, or the tool is a conservatively classified read; it still requires authorization and (for writes) a business idempotency key. Reads do not create receipts and return the bounded output directly.
- `Executing --> Unknown` covers a lost reply, transport timeout, caller abort after dispatch, or process crash. The pending receipt is the memory of that uncertainty; only reconcile resolves it.
- `Failed` is a terminal receipt only for a *known* failure (for example the business tool returned `isError` or reconcile confirmed non-commitment). An unknown outcome is never written as `failed`.
- Optional host policies may expire pending approvals or add review escalation, but expiry never executes.

## 6. Sequence

```mermaid
sequenceDiagram
    autonumber
    participant Host
    participant Kernel
    participant Approvals as Approval store
    participant Reviewer
    participant Receipts as Receipt store
    participant Tool as Business tool or MCP server
    participant Audit as Audit sink

    Host->>Kernel: call(principal, tool, args)
    Kernel->>Kernel: validate args, classify (unknown = write), authorize
    Kernel->>Approvals: create pending approval (snapshot, summary, key hash)
    Kernel->>Audit: invoke and approval.requested (no args)
    Kernel-->>Host: pending_approval(requestId, summary)
    Reviewer->>Kernel: decide(requestId, approve)
    Kernel->>Kernel: reviewer tenant check, reviewer != owner, host predicate
    Kernel->>Approvals: CAS pending to approved
    Kernel->>Audit: approval.approved
    Kernel->>Receipts: CAS create pending receipt(key)
    Kernel->>Audit: execute
    Kernel->>Tool: execute(snapshot, idempotencyKey, signal)
    alt success
        Tool-->>Kernel: output
        Kernel->>Kernel: validate schema and bound output
        Kernel->>Receipts: CAS pending to completed(output)
        Kernel->>Audit: receipt.completed
        Kernel-->>Host: completed(output, receipt)
    else lost reply or timeout
        Note over Kernel,Tool: outcome unknown, pending receipt remains
        Kernel->>Audit: receipt.pending (code TOOL_FAILED or ABORTED)
        Kernel-->>Host: unknown(needsReconcile)
        Host->>Kernel: reconcile(requestId)
        Kernel->>Receipts: read(key)
        Kernel->>Tool: read-only host reconcile (business system, no execute)
        Tool-->>Kernel: completed(output) / failed / null
        Kernel->>Receipts: CAS pending to completed or failed
        Kernel->>Audit: reconcile and receipt
        Kernel-->>Host: receipt
    else known tool failure
        Tool-->>Kernel: isError
        Kernel->>Receipts: CAS pending to failed
        Kernel->>Audit: receipt.failed
        Kernel-->>Host: failed(receipt, TOOL_FAILED)
    end
```

## 7. Idempotency key requirements

| Requirement | Meaning | Examples / anti-patterns |
| --- | --- | --- |
| Business identity | Key identifies the business write, not its payload | `refundId`, `orderId` + `refund`, `invoiceId` + `issue`, `ticketId` + `close`, `paymentId` |
| Stable across retries | Same logical write yields the same key across retries, reconnects, process restarts and approval replays | Derive from persisted business identifiers, not timestamps or random ids |
| Tenant and tool scoped | Same key under another tenant or tool must not collide or leak | Receipt key = hash(`[tenant, tool, businessKey]`); never a global raw key |
| Bounded and validated | Length/character limits fail closed before any execution | DSH: `^[A-Za-z0-9][A-Za-z0-9._:@/#+-]{0,255}$`; prototype: `^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$` |
| Never an args hash for non-idempotent writes | Args hashes merge equal-args legitimate writes and split cosmetic edits; they are not a privacy control | Anti-pattern: `sha256(args)` as the only key; a changed note or amount would create a second write |
| Same key, same write | Reusing a key for different arguments is a conflict, not a replay | **Resolved (P0b):** the kernel stores a canonical `argsHash` on receipts/approvals and rejects a different snapshot with `INVALID_INPUT` before execute; secret-like keys are excluded from the fingerprint, legacy receipts without a hash keep replay compatibility, and raw arguments are never stored |
| No secrets / minimal PII | Keys are business references; hash before logs/audit | Never put tokens, card numbers or free-form PII in a key; audit records only the receipt key hash |

DSH's current `approval.idempotencyKey(input, who)` callback plus `approvalBusinessKey`/`approvalBusinessRunId` ([`src/runtime/tool.ts`](../src/runtime/tool.ts)) implement the business-key path. Direct execution without `approval.idempotencyKey` falls back to an args-based key with a development warning (`DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK`); that is a compatibility path, not the kernel default. Kernel-conformant writes should require the business key.

## 8. Adapter mapping

| Surface | Mapping to the kernel | Current status | Caveats |
| --- | --- | --- | --- |
| **DSH App SDK** ([tool approval](tool-approval.md)) | `tool({ approval })` fields map 1:1: `required` → approval predicate; `summary`/`message` → summary; `reviewer` → reviewer predicate; `approval.idempotencyKey` → business key; `readReceipt`/`approval.reconcile`/`reconcile` → reconcile; `execute(input, context)` → execute; `createToolApprovals`/`createApp` approvals → approval store, reviewer checks, execution claim and resume; `CheckpointStore` → approval/receipt persistence; `approvalBusinessKey`/`approvalBusinessRunId` → tenant/scope/tool scoped key derivation | **Implemented reference adapter** in this repository; `approval.idempotencyKey` has landed in `src/runtime/tool.ts` | Direct write without a business key uses the args-hash fallback with a warning (compat gap vs invariant 5); approval expiry/TTL and the generic kernel event schema are not yet unified; the current approval store and read-receipt callback are DSH-specific ports |
| **MCP** | `tools/list` annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) are untrusted server hints; a host policy (`readTools`/`writeTools`) overrides; every `tools/call` for a non-read tool goes through the kernel; the adapter owns approval, receipt CAS, reconcile and audit outside the MCP server | **Prototype implemented** in [the MCP proxy MVP](mcp-approval-proxy.md) for stdio and HTTP clients | MCP annotations can be absent, stale or malicious; unknown means write. MCP elicitation is an interactive server-to-client request for input, not a cross-server approval/receipt/reconcile guardrail; do not treat it as one. MCP has no built-in business idempotency, receipt store or cross-server approval semantics; server-side idempotency is not guaranteed unless the server implements it. Verify annotation/elicitation shapes against the MCP specification revision and client/server version you use (this repo uses `@modelcontextprotocol/client`/`server` 2.x) |
| **Vercel AI SDK** | Wrap the tool's `execute` hook (and any approval callback path) so write execution goes through the kernel; the UI/agent approval surface issues the decision; the kernel owns receipts, CAS, reconcile and audit | **Not implemented or tested here** | Framework APIs change between versions; verify current `tool()`/approval/execute hook names and streaming behavior. Approval hooks alone do not supply receipts, CAS, reconciliation or business idempotency |
| **Mastra** | Wrap tool execution / workflow step; map suspend-resume or approval responses to `ApprovalRequest`/`Decision`; use storage adapters for approval/receipt CAS | **Not implemented or tested here** | Verify current suspend/resume and tool approval API for your Mastra version; graph/tool state is not a substitute for a receipt store |
| **LangGraph** | Wrap the tool node or tool execution callback; map `interrupt()` / resume checkpoints to approval requests/decisions; the graph checkpointer is not the receipt store | **Not implemented or tested here** | Verify the interrupt/resume and checkpointer API for your LangGraph version; checkpoints do not provide business idempotency or reconcile semantics |
| **Dify / other workflow builders** | High-level mapping only: human-input/tool nodes can carry an approval pause; wrap the HTTP/tool node execution with the kernel | **Not evaluated** | Verify each product's API and guarantees; no compatibility claim |

**Minimum adapter contract.** Any adapter must:

1. Enumerate tools with a conservative read/write classification (unknown = write) and host policy overrides.
2. Route every write execution through the kernel's approval/claim gate; never expose a direct execute path to the model for approval-required writes.
3. Provide the authenticated `Principal`, authorization callback, `reviewer` binding and owner/tenant separation.
4. Supply the business `idempotencyKey` callback and a read-only `reconcile` reader (or explicitly default to `null`).
5. Persist approvals and receipts in a store with CAS; emit allowlisted audit events to a bounded sink.
6. Map failures to the existing 26 `DshError` codes and never leak args, outputs, summaries, secrets or server details.

## 9. Distribution plan

- **Now:** spec + prototype in `docs/` and `examples/guardrails/`; no package, no root-export or CLI change. The DSH `tool({ approval })` reference adapter stays where it is ([`src/runtime/tool.ts`](../src/runtime/tool.ts), [`src/orchestration/tool-approval.ts`](../src/orchestration/tool-approval.ts)).
- **Later package (provisional name `@yuhangwu97/dsh-app-guardrails`):** extract the kernel contracts + memory/file/PostgreSQL stores + adapters into a focused package once the contracts are exercised by at least two adapters. Suggested layout: `src/kernel.ts` (contracts/invariants), `src/stores/` (memory, file, PostgreSQL CAS), `src/adapters/dsh.ts` (delegating to or sharing the core SDK approval primitives), `src/adapters/mcp.ts`, `src/adapters/vercel-ai.ts`, `src/adapters/mastra.ts`, `src/adapters/langgraph.ts`, `test/`.
- **Dependency direction:** the kernel depends only on a small error-code/identity contract; it must not import a model provider, DSH runtime, Studio, UI or transport. Adapters depend on the kernel; the DSH adapter may continue to live in `@yuhangwu97/dsh-app-sdk` as a thin re-export or move with a compatibility shim.
- **Extraction triggers:** at least two working adapters; stable approval/receipt/reconcile contracts across them; independent release cadence or dependency needs; the guardrail surface outgrowing the core subpath (the same criteria that deferred the capability sibling package; see [capability layer plan](capability-packs-plan.md)).
- **Public surface:** until extraction, do not add root exports, CLI commands or package.json entries for guardrails. docs-ai can link this spec and the MVP from README/site later.

## 10. Migration and compatibility

- The kernel is additive. Existing [`tool()`](tool-approval.md)/`createApp` approval behavior, `readReceipt`/`reconcile`, reviewer separation, run IDs and error codes are unchanged.
- `approval.idempotencyKey` has landed (core-sdk) with business-key derivation; tools that omit it keep the direct-execution args-hash fallback and warning for compatibility. New guardrail-conformant writes should provide the key; a future major may make the fallback fail closed.
- `approval.required` returning `false` is the explicit direct-execution switch; the kernel keeps that meaning but requires the caller's decision to be deliberate and the business key to be present for writes.
- The MCP prototype is an example, not a core MCP change; `mcpTool()` remains as documented in [MCP tools](mcp.md). The prototype reuses `AppError`/`identity` from the SDK for error-code and principal parity; the kernel contract itself is framework-agnostic and a future package can own its error type.
- Quality engineering: the SDK's [scripted host model and cassettes](testing.md) (`src/testing.ts`) drive tool approvals and lost-reply recovery in DSH tests. The guardrail prototype is independent of the DSH runtime and needs no model key; future adapters should be exercised with scripted/cassette host models for deterministic approval and reconcile tests.
- If a 27th error code is ever considered, it must update the shared error contract, docs, clients and tests together (see [errors](errors.md)); this spec assumes the current 26 and does not require a new code.

## 11. Open questions

1. **TTL/expiry:** default approval lifetime, expiry notification, and whether expired requests are retained for audit.
2. **Direct-write fallback:** keep the DSH args-hash fallback with a warning, tighten it to `INVALID_INPUT`, or require `approval.idempotencyKey` for all writes in the next major.
3. **Same-key different-args binding (resolved P0b):** implemented as `argsHash` on receipts/approvals; a different snapshot rejects with `INVALID_INPUT` before execute. Secret-like args are excluded so a retry can omit/rotate credentials; legacy receipts without a hash stay replay-compatible. Raw args are never stored. The PostgreSQL receipt store (`createPostgresReceiptStore`) provides shared CAS and tenant-scoped pending listing; approval state/claims remain in-memory, and execution-claim lease recovery across nodes is still open.
4. **Execution claim portability:** approval store claim vs receipt CAS claim; multi-node PostgreSQL/Redis semantics and lease recovery for crashes during execution. P0b provides the PostgreSQL receipt store (shared CAS), but approval/execution claims remain in memory.
5. **Reconcile automation (partially resolved P0b):** `createReconcileWorker` is host-invoked (no timers/daemon), scans unknown/pending receipts, defaults to `reconcile` returning `null`, applies bounded attempts/backoff and CAS retries, and never resubmits/executes; attempts/backoff are process-local and there is no scheduler or retention expiry for unknown receipts yet.
6. **Reviewer model:** single reviewer vs N-eyes/delegation/role policy; notification transport and approval UI ownership.
7. **MCP semantics:** server-side idempotency conventions, tool-annotation trust policy, whether a transparent MCP proxy server (not just a client wrapper) is needed, and how elicitation interacts with host approvals.
8. **Output/receipt schema versioning:** migration of stored receipts when tool output schemas change; retention and redaction of stored outputs.
9. **Audit durability (partially resolved P0b):** `createAuditExporter` adds allowlist-only JSON/CSV export, field-name redaction, retention pruning and structural Splunk HEC/Elastic bulk/Teams adapters with injectable fetch. It is still an in-memory exporter; there is no PDF export, WORM/immutable archive, durable archive, SIEM acknowledgement/retry queue, or verification against real SIEM services.
10. **PII policy:** kernel defaults only redact secret-like keys; hosts need a policy for names, addresses, notes and free-form business output in receipts/summaries.
11. **Costs/quotas:** whether guardrails add a per-tenant write budget or approval-rate quota.
12. **Package boundary:** whether the kernel package owns its own error/identity contract or depends on the SDK; package naming and release timing.

## 12. References

- [MCP approval proxy MVP](mcp-approval-proxy.md) · [prototype](../examples/guardrails/mcp-approval-proxy.mjs) · [fake MCP fixture](../examples/guardrails/fixtures/fake-mcp-server.mjs) · [offline tests](../test/mcp-approval-proxy.test.mjs)
- [Tool approval](tool-approval.md) · [`src/runtime/tool.ts`](../src/runtime/tool.ts) · [`src/orchestration/tool-approval.ts`](../src/orchestration/tool-approval.ts)
- [Errors and the 26 codes](errors.md) · [MCP tools](mcp.md) · [Testing host models](testing.md)
- [Enterprise capability layer design](enterprise-capability-design.md) · [Capability layer plan](capability-packs-plan.md)
- MCP specification, tool annotations and elicitation: verify the revision and SDK version you target before relying on annotation or elicitation behavior.
