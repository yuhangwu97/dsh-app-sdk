# MCP approval proxy: write guardrails for MCP tools (MVP prototype)

Status: **runnable offline prototype + design note (2026-12-24). Not a production package; no npm package, publish, `package.json` or release change.** This is the first executable adapter for the [write guardrail kernel](write-guardrail-kernel.md).

| File | Role |
| --- | --- |
| [`examples/guardrails/mcp-approval-proxy.mjs`](../examples/guardrails/mcp-approval-proxy.mjs) | Prototype module and `--demo` CLI: MCP client wrapper, classification, approval/receipt/reconcile/audit flow |
| [`examples/guardrails/fixtures/fake-mcp-server.mjs`](../examples/guardrails/fixtures/fake-mcp-server.mjs) | Offline stdio MCP server fixture (read tools, a bounded-size read tool, an annotated write tool with a simulated lost reply, and an unannotated write tool) |
| [`test/mcp-approval-proxy.test.mjs`](../test/mcp-approval-proxy.test.mjs) | Offline tests: classification, read/write/deny, approval/once-only execution, lost-reply reconcile, audit without PII, tenant isolation, output bounds, file receipt CAS, demo |
| [`docs/write-guardrail-kernel.md`](write-guardrail-kernel.md) | Framework-agnostic kernel spec: contracts, invariants, state machine, adapters, distribution plan |

Related: [MCP tools](mcp.md) · [tool approval](tool-approval.md) · [errors](errors.md) · [testing host models](testing.md).

## 1. What this prototype demonstrates

It wraps **one MCP server** (stdio command or HTTP URL) and enforces a write guardrail on the client side of `tools/list` and `tools/call`:

1. List MCP tools and classify them conservatively as read or write.
2. Authorize the authenticated host principal and tenant before any call.
3. For a write, create an approval request with a bounded, redacted summary; never call the write tool yet.
4. Require a reviewer who is a different user in the same tenant; the owner cannot self-approve and another tenant cannot approve or reconcile.
5. Reject → no execution. Approve → execute the MCP `tools/call` **once** with a tenant/tool-scoped business idempotency key.
6. Store a receipt with compare-and-swap (CAS): `pending` before dispatch, `completed` or `failed` after a known outcome.
7. A lost reply leaves a pending receipt and an `unknown` result; retries and repeated approvals do **not** resubmit. Reconcile reads the receipt store and a host read-only lookup instead.
8. Replay of the same business key returns the stored receipt without another MCP call.
9. Emit audit events (invoke/deny/approval/execute/receipt/reconcile) that contain no tool arguments, outputs, summaries, secrets or PII.
10. Bound tool arguments, tool lists, summaries, output and audit retention.

Demonstrated offline against the fake MCP server; no network, no DSH runtime and no model key are needed. It is **not** a transparent MCP proxy server: it is an MCP client wrapper that a host calls instead of calling `tools/call` directly.

## 2. Run without a network

From the repository root, with Node 24.24.0 on `PATH`:

```sh
node examples/guardrails/mcp-approval-proxy.mjs --demo
node --test test/mcp-approval-proxy.test.mjs
```

`--demo` prints one JSON object to stdout (the fixture's MCP protocol runs on stdio; warnings/errors go to stderr). Observed on 2026-12-24:

| Demo step | Result |
| --- | --- |
| `list-tools` | `orders.lookup` and `orders.dump` → read (`MCP readOnlyHint`); `orders.write` → write (`MCP annotations`); `orders.unannotated` → write (`unknown annotations treated as write`) |
| `read` | `orders.lookup` completed with `{"id":"A41","state":"delivered"}`; zero ledger writes |
| `write-requested` | `pending_approval`; summary `Approve orders.write: orderId=A41, idempotencyKey=refund-A41, amount=10, note=Refund A41, token=[redacted]`; zero writes |
| `owner-self-approve` | denied (`DENIED`); zero writes |
| `rejected` | `rejected`; zero writes |
| `approved` | `completed`, output `{"reference":"R-A42","orderId":"A42"}`; one ledger write |
| `idempotent-replay` | same business key returns `completed` + `idempotent: true`; ledger stays at one write |
| `lost-reply` | `unknown` + `needsReconcile: true`; the fixture wrote once then exited; ledger now two writes |
| `reconcile` | `completed` via the host read-only lookup; ledger stays at two writes |
| final summary | `ledgerWrites: 2`, `auditEvents: 19`, `auditNoArgs: true`, two completed file receipts (`revision: 2`), no secret argument value in stdout |

`node --test test/mcp-approval-proxy.test.mjs` runs 9 tests offline in about 1.6 seconds (observed on 2026-12-24). The tests spawn the same fake MCP server and assert read/write/deny, approve-once, reject-no-write, lost-reply reconcile without resubmit, unknown-annotation classification, audit without args/PII/output, tenant isolation, output bounds, receipt-store CAS/file persistence, and the demo output.

## 3. Tool classification

Classification is deliberately conservative. Precedence, highest first:

| Rule | Result | Reason label |
| --- | --- | --- |
| Tool name is in host `writeTools` (and not `readTools`) | write | `host writeTools policy` |
| Tool name is in host `readTools` (and not `writeTools`) | read | `host readTools policy` |
| `annotations.readOnlyHint === true` and `destructiveHint !== true` | read | `MCP readOnlyHint` |
| `readOnlyHint === true` and `destructiveHint === true` | write | `contradictory MCP annotations treated as write` |
| `readOnlyHint === false` or `destructiveHint === true` | write | `MCP annotations` |
| Missing or unrecognized annotations | write | `unknown annotations treated as write` |

- A tool listed in both `readTools` and `writeTools` fails configuration with `INVALID_INPUT`; `classifyMcpTool` also rejects that conflict.
- MCP annotations are **untrusted server claims**. A server can lie (`readOnlyHint: true` on a writing tool), omit annotations, or change them between calls. The proxy lists tools once at startup; if the server's tool set/annotations change, create a new proxy. For sensitive tools, list them in `writeTools` even if the server marks them read-only, or pass `readTools: []` to make every tool require approval.
- Read tools still require `authorize` and are still audited. They do not receive an approval or a receipt; they are bounded and execute once.
- The prototype does not use MCP elicitation. Elicitation is a server-to-client request for interactive input, not a cross-server approval/receipt/reconcile guardrail; do not conflate the two.

## 4. Approvals, execution, receipts and reconcile

### 4.1 Reviewer and tenant rules

- The principal comes from the host (`{ tenant, user }` via the SDK `identity` helper). The prototype takes the proxy `tenant` option and denies any principal with a different tenant before lookup or execution.
- The request owner is the principal that called the write. A decision must come from the same tenant and a **different user**; the owner cannot self-approve. An optional `reviewer(principal, view)` callback can further restrict reviewers and receives an `ApprovalView` (metadata and bounded summary, **not raw args**).
- `decide` on another tenant's request, `reconcile` on another tenant's request and any cross-tenant call are denied with `DENIED`; they do not touch the ledger and do not transition the request.
- The prototype has no approval UI or notification transport: a host passes the `requestId` and reviewer principal to `decide`. There is no model-facing approve tool.

### 4.2 Summary and redaction

- The default summary is `Approve <tool>: <safe excerpt>`, bounded to 512 characters. The excerpt includes up to 8 argument keys with primitive values truncated to 80 characters; keys matching `pass/password/secret/token/api key/authorization/cookie/credential/private key/session id` are shown as `[redacted]`; objects/arrays are shown as `[object]`.
- A host `summarize(tool, args, principal)` callback may replace the default; it must return a bounded string and is responsible for its own PII policy. If it returns a non-string/blank or throws, the default summary is used.
- Summaries are shown to the reviewer and returned in the `pending_approval` result; they are **not** written to audit events. Default redaction covers secret-like keys only, not names, addresses or free-form notes; do not put secrets in arguments in the first place.

### 4.3 Idempotency key and receipt key

- The prototype resolves the business key with the host `idempotencyKey(tool, args, principal)` callback when supplied. Without a callback, the demo policy uses `args.idempotencyKey` if it is a non-blank string, else `'order:' + args.orderId` if `orderId` is non-blank; otherwise the write fails closed with `INVALID_INPUT` and no approval/execution. **Production hosts must supply the business key callback**; the demo fallback is not a generic policy.
- The key must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$`. Missing, blank, oversized or malformed keys fail closed with `INVALID_INPUT`, no approval request and no MCP call.
- The receipt key is `sha256(JSON.stringify([tenant, tool, businessKey]))`, hex encoded. It is tenant/tool scoped, stable across retries and safe to record in audit events. The prototype never stores the raw business key in a receipt or audit event; the raw args (including the business key) stay in the in-memory approval request and are passed to the host reconcile callback.
- An args hash is never used as the business key for writes. Replaying the same key with different arguments is not detected by this prototype: it returns the existing pending/completed/failed receipt without comparing args. Kernel-conformant production implementations should store an args fingerprint with the request/receipt and reject mismatches.

### 4.4 Approval lifecycle

| Method | Behavior |
| --- | --- |
| `call(principal, tool, args, { signal? }?)` | Read tool: authorize, call `tools/call`, bound output, audit, return `{ status: 'completed', tool, readOnly: true, output }`. Write tool: authorize, resolve key, then (a) return stored `completed`/`failed` receipt as idempotent replay, (b) return `pending` + `needsReconcile` for an existing pending receipt, (c) return existing `rejected` state, or (d) create/reuse a pending approval request and return `{ status: 'pending_approval', tool, requestId, approval }`. Never calls the write tool during approval creation. |
| `decide(principal, requestId, 'approve' \| 'reject', { signal? }?)` | Validates tenant/reviewer. Reject: pending → `rejected`, audit, no execution. Approve: pending → `approved` + audit, then claims a pending receipt by CAS and executes exactly once; returns `completed`, `failed`, `unknown` (lost reply/timeout/abort after dispatch, with `needsReconcile: true`) or `pending` (existing pending receipt/claim). Replaying approve returns the stored outcome without re-execution. |
| `reconcile(principal, requestId, { signal? }?)` | Tenant check + host authorization. If a completed/failed receipt exists, returns it. Otherwise reads the receipt store and calls the host `reconcile(principal, { requestId, tool, args, key })` read-only callback. `{ status: 'completed', output }` or `{ status: 'failed' }` is CAS-applied to the pending receipt; `null`/undefined or a callback error keeps it `pending` with `needsReconcile: true`. Never calls the MCP tool. |
| `resume(principal, requestId, { signal? }?)` | For an `approved` request that never started execution (for example after a process restart with a persistent approval store): executes once if no receipt exists; otherwise returns the existing receipt or a pending/`needsReconcile` state. Not a resubmit path for an `executionStarted` request. |
| `listTools()` / `tools` | Classified tool descriptors (`name`, `description`, optional `annotations`, `classification`, `reason`). |
| `auditEvents()` | Copy of bounded audit events (oldest dropped beyond 500). |
| `approvals()` | Sanitized `ApprovalView` list; no raw args. |
| `close()` | Closes the MCP client/transport; idempotent and swallows transport errors. |

There is no public `execute` method: a write `call` only files or reuses an approval request (`pending_approval`) and never calls `tools/call`. The only paths that can reach the MCP write tool are `decide(..., 'approve')` by a valid reviewer and `resume` for an already-approved request with no execution claim; unauthorized decisions, owner self-approval, cross-tenant decisions and attempts on a rejected request fail with `DENIED`, and unapproved calls leave the ledger untouched. This is how "deny without approval → no MCP call" is enforced by construction rather than by a separate deny branch.

Execution and receipt rules:

- Before calling the MCP tool, the prototype CAS-creates a `pending` receipt with `revision: 1`. If CAS loses a race, it reads the existing receipt and does not dispatch. Only the claim winner calls `tools/call`.
- A successful call with valid, in-bound output CAS-updates the receipt to `completed` (`revision: 2`, output stored). A known MCP tool error (`isError: true`) CAS-updates it to `failed` and returns `failed` with `TOOL_FAILED`.
- A transport error, lost reply, timeout or caller abort after dispatch leaves the pending receipt in place and returns `{ status: 'unknown', error: 'TOOL_FAILED' | 'ABORTED', needsReconcile: true }` (a caller abort may throw `ABORTED`). Unknown never means "not executed".
- Malformed or oversized output after dispatch leaves the pending receipt and throws `INVALID_OUTPUT`; the write may have happened, so reconcile is required.
- A write `call`, replay or approve never re-executes a `pending` receipt; a completed/failed receipt is terminal for replay. A new business key is required for a new write.
- Reconcile output is bounded by `maxOutputBytes`; a malformed reconcile result throws `INVALID_OUTPUT` and leaves the pending receipt. A reconcile callback exception is treated as `null` (still pending) in this prototype.

### 4.5 Audit

Audit events are allowlisted objects: `{ type, at, tenant?, user?, tool?, requestId?, key?, decision?, status?, code?, readOnly?, replayed? }` where `key` is the hashed receipt key. They never contain arguments, output, summary, raw business key, headers, tokens or free-form error messages.

- Emitted types: `invoke`, `deny`, `approval` (`decision: requested | approved | rejected | denied`), `execute`, `receipt`, `reconcile`.
- An optional `audit(event)` sink is called best-effort; a throwing or rejecting sink never fails the operation. The in-memory audit buffer is bounded at 500 events; no durable archive is implemented here.
- Read requests, denied requests, rejected approvals, idempotent replays and reconcile attempts are all audited. Denials occur for authorization failures, unknown tools, invalid input, tenant mismatches and reviewer separation failures.

## 5. API and configuration

Import from [`examples/guardrails/mcp-approval-proxy.mjs`](../examples/guardrails/mcp-approval-proxy.mjs):

```js
import {
  createMcpApprovalProxy,
  classifyMcpTool,
  createMemoryReceiptStore,
  createFileReceiptStore,
  summarizeArgs,
} from './examples/guardrails/mcp-approval-proxy.mjs'
```

`createMcpApprovalProxy(options)` accepts:

| Option | Required | Meaning |
| --- | --- | --- |
| `transport` | yes | `{ command, args?, cwd?, env? }` (stdio, `stderr: 'ignore'`) or `{ url }` (`http:`/`https:`, no credentials, no hash). Unknown keys fail `INVALID_INPUT`. |
| `authorize` | yes | `(principal, tool, args) => boolean \| Promise<boolean>`; false or a thrown error denies with `DENIED`. |
| `tenant` | no | If set, only principals with this tenant are allowed (`DENIED` otherwise). |
| `reviewer` | no | `(principal, approvalView) => boolean \| Promise<boolean>`; ANDed with the same-tenant/different-user rule. |
| `summarize` | no | `(tool, args, principal) => string \| Promise<string>`; bounded to 512 chars; defaults to the redacted excerpt. |
| `idempotencyKey` | no | `(tool, args, principal) => string \| Promise<string>`; defaults to the demo `args.idempotencyKey` / `order:<orderId>` policy. |
| `reconcile` | no | `(principal, { requestId, tool, args, key }) => { status: 'completed', output } \| { status: 'failed' } \| null`. Defaults to `null` (unknown stays pending). Read-only. |
| `readTools` / `writeTools` | no | Host policy name lists (max 64 each, distinct, no intersection). |
| `receiptStore` | no | `{ read(key), compareAndSwap(key, expected, next) }`; default in-memory store. |
| `audit` | no | Best-effort `(event) => void \| Promise<void>` sink. |
| `maxOutputBytes` | no | Integer 256–65,536; default 16,384. Applies to read/write output and reconcile output. |
| `maxArgsBytes` | no | Integer 128–65,536; default 8,192; JSON-serialized argument bytes. |
| `timeoutMs` | no | Integer 100–60,000; default 15,000; MCP connect/list/call timeout. |

Returned proxy methods are described in [§4.4](#44-approval-lifecycle). `createMemoryReceiptStore()` is process-local; `createFileReceiptStore(absolutePath)` writes a JSON receipt map atomically with mode `0600` and no cross-process lock (single-process prototype only). `classifyMcpTool` and `summarizeArgs` are exported for tests/policy reuse.

Configuration errors (missing `authorize`, invalid transport, conflicting tool policy, invalid limits/timeouts, bad store) fail closed with `INVALID_INPUT` before connecting to the MCP server. Connection or `tools/list` failure yields `NOT_CONFIGURED` after closing the client.

### 5.1 Error mapping

The prototype uses existing SDK error codes; no 27th code is added.

| Code | Prototype cases |
| --- | --- |
| `DENIED` | `authorize` false/throws; tenant mismatch; owner self-approval; unauthorized reviewer; cross-tenant decide/reconcile; conflicting decision on a decided request |
| `NOT_FOUND` | Unknown tool name; unknown approval request id |
| `INVALID_INPUT` | Malformed/oversized args; missing/invalid business key; invalid decision; invalid options/policy/config; conflicting `readTools`/`writeTools` |
| `INVALID_OUTPUT` | Invalid MCP tool list/annotations; malformed/oversized MCP output; malformed/oversized reconcile result; corrupt receipt store; malformed file receipt result |
| `TOOL_FAILED` | MCP `isError: true` on a write; transport failure/lost reply (returned as `status: 'unknown'`, `error: 'TOOL_FAILED'` for writes); read MCP failure throws `TOOL_FAILED` |
| `ABORTED` | Caller `signal` aborted; MCP call timeout; write outcome becomes unknown/pending (or caller abort rethrows `ABORTED`) |
| `NOT_CONFIGURED` | MCP server connect or `tools/list` failure |
| `TENANT_BUSY` | In-memory approval request map is full (500 pending/decided requests) |
| `RUNTIME_FAILED` | Not emitted by the prototype; reserved for host/runtime failures in the kernel spec |

`TOOL_FAILED`, `ABORTED` and `TIMEOUT` for a write do not prove the write did not happen; treat the outcome as unknown and reconcile. The prototype never silently retries an MCP call.

## 6. Limitations (prototype, not production)

- **Not a package or public API.** This is an example module; no npm package, export map, CLI integration, release note or `package.json` change. `@yuhangwu97/dsh-app-guardrails` is a later distribution step described in the [kernel spec](write-guardrail-kernel.md#9-distribution-plan).
- **Client wrapper, not a transparent proxy server.** The host calls the proxy instead of its MCP client; it is not an MCP server that other clients can point at. Only stdio is exercised by the demo/tests; HTTP transport is implemented with basic URL validation but not covered by tests (no custom headers/OAuth, redirect policy or SSRF/DNS guard; the host must restrict URLs to trusted endpoints).
- **Approval state is in memory.** Pending/approved/rejected requests and `executionStarted` flags are lost on process exit; a restart needs a persistent approval store (the prototype's file store covers receipts only, single-process). `resume` only helps while the request map survives; a production kernel needs a durable approval store plus execution claim.
- **Receipt store is memory/file only.** No PostgreSQL, no multi-node CAS, no cross-process file lock, no retention/TTL; the file store writes the whole map atomically with `0600`.
- **No approval UI, notification or model-facing approval tool.** Reviewer identity and the approval decision are host-provided; the prototype has only the same-tenant/different-user rule plus an optional host `reviewer` callback. No TTL/expiry, escalation, delegation or N-eyes policy.
- **MCP annotations are untrusted.** Default read classification trusts `readOnlyHint`; a malicious or mistaken server can write during a "read" tool. Use `writeTools`/`readTools` policy for sensitive tools. Elicitation is not used or treated as approval.
- **No same-key/different-args binding.** Reusing a business key with different arguments returns the existing receipt instead of rejecting the conflict; production stores should compare an args fingerprint. Also, the default idempotency policy (`args.idempotencyKey` / `order:<orderId>`) is demo behavior, not a generic business-key rule.
- **No server-side idempotency guarantee.** The proxy dispatches once per key while its store is authoritative, but an MCP server that ignores the key can still duplicate effects on external retries, lost-reply replays outside the proxy, or if the key is reused for a different write. Exactly-once effects need downstream idempotency and atomic receipts; the prototype does not claim that.
- **Lost reply can kill the MCP connection.** The fixture exits after writing to simulate a lost reply; the prototype catches the call failure and relies on reconcile (no MCP call), but it does not reconnect or resume other MCP calls after a dead connection. Reconcile uses the host callback/receipt store.
- **Secrets and PII.** Arguments are never audited or logged by the prototype, but they are held in memory (approval request), and default summaries show non-secret arguments; hosts must supply `summarize`/redaction policy for PII and avoid passing secrets as tool arguments. Tool output is stored in receipts (bounded, file `0600` in the demo) and returned to the caller; it is business data, not audited. No encryption at rest.
- **Audit is best-effort and bounded.** In-memory buffer of 500 events; sink failures are ignored; no durable archive, tamper evidence or retention. No quota/cost tracking or write budget.
- **No framework adapters yet.** DSH, Vercel AI SDK, Mastra and LangGraph adapters are mapped in the spec only; DSH tool approval is the existing reference implementation. `src/runtime/tool.ts` `approval.idempotencyKey` has landed upstream; this prototype does not import DSH runtime or testing helpers.

## 7. Relationship to existing SDK work and next steps

- **DSH `tool({ approval })`** ([tool approval](tool-approval.md), [`src/runtime/tool.ts`](../src/runtime/tool.ts), [`src/orchestration/tool-approval.ts`](../src/orchestration/tool-approval.ts)) already implements the reference adapter: approval predicate, reviewer separation, summary, `approval.idempotencyKey` (landed), `readReceipt`/`reconcile`, run claim and error codes. The MCP prototype mirrors those semantics in a framework-agnostic wrapper rather than changing the SDK.
- **Core-sdk `approval.idempotencyKey`** derives a business-key receipt/run id (`approvalBusinessKey`/`approvalBusinessRunId`) and keeps an args-hash fallback with a warning for direct writes without a key. The kernel spec requires a business key for writes; closing the fallback gap is an open question.
- **Quality-ci/scripted host model** ([testing](testing.md)) drives DSH approvals and lost-reply tests deterministically without model keys; future guardrail adapters should use the same scripted/cassette approach. The MCP prototype tests are fully offline and independent of DSH.
- **Next steps, in order:** (1) exercise the prototype against one real local MCP server and add HTTP/custom-header support behind an explicit allowlist; (2) add a durable approval/receipt store and args-fingerprint binding; (3) add TTL/retention and an automatic reconcile worker; (4) add the DSH/MCP adapter to the future `@yuhangwu97/dsh-app-guardrails` package with the minimum adapter contract; (5) add one more framework adapter and compatibility tests before publishing; (6) wire README/site/docs navigation (docs-ai).

## 8. Files and links

- [Kernel spec](write-guardrail-kernel.md) · [prototype](../examples/guardrails/mcp-approval-proxy.mjs) · [fake MCP server](../examples/guardrails/fixtures/fake-mcp-server.mjs) · [tests](../test/mcp-approval-proxy.test.mjs)
- [MCP tools](mcp.md) · [tool approval](tool-approval.md) · [errors](errors.md) · [testing host models](testing.md)
- MCP specification: tool annotations and elicitation semantics should be verified against the specification revision and client/server version you target (this prototype uses `@modelcontextprotocol/client`/`server` 2.x).
