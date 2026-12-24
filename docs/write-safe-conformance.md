# Write-Safe conformance: suite, badge and self-check

Status: **0.13.0 (release candidate; part of the `@yuhangwu97/dsh-app-guardrails` package)**. Suite: `runWriteSafeConformance` in `@yuhangwu97/dsh-app-guardrails/conformance` (also re-exported from the package root). HTTP sidecar: `@yuhangwu97/dsh-app-guardrails/http`; OpenAPI: [`guardrails/openapi.json`](../guardrails/openapi.json). Related: [guardrails package](guardrails-package.md) · [write guardrail kernel spec](write-guardrail-kernel.md) · [MCP approval proxy](mcp-approval-proxy.md) · [distribution](distribution.md).

## 1. What Write-Safe means — and what it does not mean

**Write-Safe is a self-check label for the guardrail contract.** A target is Write-Safe for this suite when the fourteen behavioral checks below are verified against it (or honestly reported as skipped because that target/fixture cannot exercise an invariant). The checks exercise the actual write path: authorization before execute, approval gating, reviewer separation, business-key idempotency, receipt CAS, lost-reply reconcile, known failure, audit redaction, bounds, tenant isolation, the 26-code error contract and the absence of a public raw execute path.

**It is not certification.** There is no central certification authority, no audit opinion, no security review, no SLA and no claim about your downstream ERP, MCP server or business logic. The suite is maintained by the repository's single maintainer as an open-source self-check; a badge generated locally proves only that the reporter ran this suite against the reported target/config at that time. It does **not** prove:
- that a third-party business system is idempotent under the key or stores receipts atomically;
- that the host's `authorize`, `reviewer`, `summarize` or `reconcile` callbacks implement your organization's policy correctly;
- that arguments, summaries or receipts are free of PII (the kernel redacts secret-like keys; hosts own PII policy);
- TLS, OAuth, SSO, WAF, network isolation or production hardening of your deployment;
- that a skipped check (for example a lost-reply fixture that the target cannot exercise) is satisfied.

**Honest reporting:** every check is `ok: true` only when verified, `ok: false` with `skipped: true` and a reason when the target or fixture cannot exercise it, and `ok: false` without `skipped` when a behavior fails. The suite never converts a missing fixture or an unimplemented invariant into a pass. A report with skips gets a yellow badge and its message shows the skipped count; a failure gets a red badge.

## 2. The fourteen invariants

| # | Check id | What is verified | Fixture / skip condition |
| --- | --- | --- | --- |
| 1 | `authorize-before-execute` | A blocked principal is denied (`DENIED` or `UNAUTHORIZED`) before dispatch; no execute event occurs. | `principals.blocked` accepted by the target's auth; skip if no write tool fixture. |
| 2 | `approval-required-predicate` | A write call returns `pending_approval` and emits no execute event. | Write tool fixture; skip if none. |
| 3 | `owner-no-self-approve` | The owner calling `decide(approve)` gets `DENIED`; request stays pending; no execute. | Pending request from check 2. |
| 4 | `reviewer-separation` | A cross-tenant reviewer is denied; a different user in the same tenant approves; approval executes once; same-key replay returns the same receipt. | Pending request; `reviewer` and `otherTenantReviewer` principals. |
| 5 | `business-key-idempotency` | Same-key replay returns the same completed receipt with no extra execute; a different business key (`alternateArgs`) creates a separate write/receipt. | `alternateArgs` (or a distinct `idempotencyKey` in args for the fixture). |
| 6 | `same-key-different-args` | Reusing the business key with different arguments is rejected before execute (`INVALID_INPUT`/`REVISION_CONFLICT`), or the existing receipt is replayed with no extra execute (reported as a skip when mismatch detection is not implemented by that kernel). A new approval/execute for the same key fails the check. | `sameKeyDifferentArgs`; currently the 0.13.0 kernel binds `argsHash` and rejects mismatches, so this passes on kernel/MCP/HTTP targets using the current kernel. |
| 7 | `reconcile-no-resubmit` | A lost reply stays unknown/pending; reconcile resolves it without a second execute (execute count unchanged). | `lostReplyArgs` and a host `reconcile` callback that can confirm; otherwise skipped (honest). MCP fixture lost replies can terminate the stdio server; the suite runs this check last. |
| 8 | `receipt-cas` | Fresh write, reviewer approval, then three concurrent same-key replays return the same receipt with no extra execute. | `casArgs` (or a fresh derived key) and a write tool fixture. |
| 9 | `fail-closed-known-failure` | A confirmed known failure (`{knownFailure: true}`) records a terminal failed receipt, does not retry and replays as failed. | `knownFailureArgs`; skipped for adapters whose fixture cannot produce a confirmed known failure (for example the offline MCP fixture has no `isError` write tool). |
| 10 | `audit-no-args` | Audit events contain only allowlisted fields and none of the sentinel argument/token/output values; no raw args/output/PII. | Write tool fixture; audit snapshot. |
| 11 | `bounded-args-output` | Oversized arguments fail `INVALID_INPUT` before execute; oversized read output fails `INVALID_OUTPUT`. | Oversized args derived or `oversizedArgs`; oversized output requires `read.oversizedArgs` (otherwise skipped for that part). |
| 12 | `tenant-isolation` | Cross-tenant call and reviewer are denied; HTTP target additionally verifies tenant-scoped receipt reads (404/403 cross-tenant) and audit events (no other-tenant events). | Write fixture; `otherTenant`/`otherTenantReviewer`; HTTP requires `headersFor`. |
| 13 | `error-codes-26` | Exactly the 26 `GUARDRAIL_ERROR_CODES` exist, no 27th (`CAPABILITY_UNAVAILABLE` absent), defaults have valid HTTP statuses; HTTP target probes unknown route (404 `NOT_FOUND`), wrong method (405 `METHOD_NOT_ALLOWED`) and wrong content type (415 `UNSUPPORTED_MEDIA_TYPE`). | Always runnable. |
| 14 | `approval-gated-execute` | The target exposes no public raw `execute`; the execute entry (`/v1/execute` for HTTP, `call` for kernel/MCP) returns `pending_approval` for a write, owner approval is denied, reviewer approval executes once, replay is idempotent. | Write fixture; skip if none. |

Execution order note: `reconcile-no-resubmit` runs last so a stdio MCP server that exits on a simulated lost reply does not break later checks; the report still lists checks in the canonical order above. Execute counts come from allowlisted `execute` audit events for the target tenant (never from arguments or output).

## 3. Conformance levels

| Level | Target | What it means |
| --- | --- | --- |
| Self-check (`self-check`) | Built-in kernel + deterministic fake tools (`runWriteSafeConformance({})`) | Proves the suite itself and the bundled kernel contract in this repository; **not** evidence about your application. |
| Kernel/core (`kernel`) | `createWriteGuardrail(...)` from `@yuhangwu97/dsh-app-guardrails` | The host's kernel configuration with its own tools, `authorize`/`approval`/`reconcile` callbacks, receipt store and audit sink. |
| MCP (`mcp`) | `createMcpApprovalProxy(...)` from `@yuhangwu97/dsh-app-guardrails/mcp` | The MCP proxy over a stdio or HTTP MCP server; host `authorize`/`reviewer`/`reconcile` callbacks and a tool witness for execute counts. Known-failure/lost-reply checks need fixtures. |
| HTTP (`http`) | A running `createGuardrailHttpGateway(...)` sidecar (`/v1/execute`, `/v1/approve`, `/v1/reconcile`, `/v1/audit`, `/v1/receipts/{key}`) | End-to-end sidecar behavior including strict request handling, auth tokens per principal (`headersFor`), tenant-scoped audits/receipts and the 404/405/415 mapping. |
| Adapters (`./adapters/*`) | Vercel AI SDK, LangGraph, Mastra, Dify wrappers over a kernel | The adapters call kernel `call`/`decide`/`reconcile`; they inherit the kernel's checks when backed by a conformant kernel. This suite has no separate framework-adapter target in 0.13.0; adapter behavior is covered by `test/guardrails-package.test.mjs` and `test/guardrails-real-adapters.test.mjs`. Do not claim an adapter is Write-Safe unless its backing kernel/MCP/HTTP target passes and the adapter mapping is reviewed. |

## 4. How to run

```js
import {
  runWriteSafeConformance,
  renderWriteSafeBadge,
  WRITE_SAFE_CONFORMANCE_CHECKS,
} from '@yuhangwu97/dsh-app-guardrails/conformance'
```

### 4.1 Self-check (built-in kernel)

```js
const result = await runWriteSafeConformance()
console.log(result.ok, result.report.passed, result.report.failed, result.report.skipped)
// Current kernel: all 14 checks pass; same-key/different-args is verified because the 0.13.0
// kernel binds argsHash and rejects a different snapshot before execute.
```

### 4.2 Kernel target

Pass the guardrail instance plus the host fixtures that make the write/read flows deterministic. `tools` names/args are host-defined; when omitted, the suite discovers the first write/read tool from `describeTools()` and derives default args (provide fixtures for `lostReplyArgs`, `knownFailureArgs`, `oversizedArgs`, `alternateArgs` and `sameKeyDifferentArgs` to exercise those checks).

```js
const result = await runWriteSafeConformance({
  guardrail,                         // createWriteGuardrail(...) instance
  tenant: 'shop',
  principals: {                      // host authorize must accept owner/reviewer and deny blocked
    owner: { tenant: 'shop', user: 'lin' },
    reviewer: { tenant: 'shop', user: 'manager' },
    blocked: { tenant: 'shop', user: 'blocked' },
    otherTenant: { tenant: 'other', user: 'lin' },
    otherTenantReviewer: { tenant: 'other', user: 'manager' },
  },
  tools: {
    read: { name: 'orders.lookup', args: { id: 'CONF-READ' }, oversizedArgs: { id: 'CONF-READ', size: 20_000 } },
    write: {
      name: 'orders.refund',
      args: { orderId: 'CONF-1', idempotencyKey: 'refund-CONF-1' },
      alternateArgs: { orderId: 'CONF-1', idempotencyKey: 'refund-CONF-2' },
      sameKeyDifferentArgs: { orderId: 'CONF-1', idempotencyKey: 'refund-CONF-1', note: 'different' },
      lostReplyArgs: { orderId: 'CONF-LOST', idempotencyKey: 'refund-CONF-LOST', simulate: 'lost-reply' },
      knownFailureArgs: { orderId: 'CONF-FAIL', idempotencyKey: 'refund-CONF-FAIL', simulate: 'known-failure' },
      oversizedArgs: { orderId: 'CONF-BIG', idempotencyKey: 'refund-CONF-BIG', blob: 'x'.repeat(9000) },
      casArgs: { orderId: 'CONF-CAS', idempotencyKey: 'refund-CONF-CAS' },
    },
  },
})
```

`create` lets the suite own a target's lifecycle: return `{ guardrail | mcp | http, tools?, principals?, close? }` (or a guardrail directly); the suite calls `close()` once after all checks.

### 4.3 MCP proxy target (third-party MCP server self-check)

Wire your MCP server through `createMcpApprovalProxy` with your host `authorize`/`reviewer`/`reconcile` callbacks, then pass the proxy plus a tool witness. Use a disposable/offline server or a test ledger; `lostReplyArgs` can kill a stdio server (the unknown-outcome check runs last), so keep the proxy disposable or recreate it per run.

```js
import { createMcpApprovalProxy } from '@yuhangwu97/dsh-app-guardrails/mcp'
import { runWriteSafeConformance } from '@yuhangwu97/dsh-app-guardrails/conformance'

const proxy = await createMcpApprovalProxy({
  transport: { command: process.execPath, args: ['my-mcp-server.mjs', '--ledger', ledger] }, // or { url }
  tenant: 'shop',
  authorize: (principal, tool, args) => yourPolicy(principal, tool, args), // must deny the blocked principal
  reconcile: (principal, request) => yourReadOnlyBusinessReceipt(request.idempotencyKey, request.args),
  // ... reviewer/summarize/idempotencyKey/receiptStore as appropriate
})
try {
  const result = await runWriteSafeConformance({
    mcp: proxy,
    tenant: 'shop',
    principals: { owner, reviewer, blocked, otherTenant, otherTenantReviewer },
    tools: {
      read: { name: 'orders.dump', args: { size: 10 }, oversizedArgs: { size: 20_000 } },
      write: {
        name: 'orders.write',
        args: { orderId: 'MCP-1', idempotencyKey: 'refund-MCP-1' },
        alternateArgs: { orderId: 'MCP-1', idempotencyKey: 'refund-MCP-2' },
        sameKeyDifferentArgs: { orderId: 'MCP-1', idempotencyKey: 'refund-MCP-1', note: 'different' },
        lostReplyArgs: { orderId: 'MCP-LOST', idempotencyKey: 'refund-MCP-LOST', simulate: 'lost-reply' },
        oversizedArgs: { orderId: 'MCP-BIG', idempotencyKey: 'refund-MCP-BIG', blob: 'x'.repeat(9000) },
        casArgs: { orderId: 'MCP-CAS', idempotencyKey: 'refund-MCP-CAS' },
      },
    },
  })
  console.log(JSON.stringify(result.report, null, 2))
} finally {
  await proxy.close()
}
```

For a third-party server, supply `knownFailureArgs` pointing at a tool/arguments that produce a confirmed non-commitment (`isError` or equivalent) only if your server has one; otherwise `fail-closed-known-failure` is skipped with a reason. `lostReplyArgs` is skipped when your server/fixture cannot simulate an unknown outcome. Never treat a skipped check as verified. Execute counts come from the proxy/kernel allowlisted `execute` audit events; no server-side write counter is required.

### 4.4 HTTP sidecar target

Start `createGuardrailHttpGateway` (see `guardrails/README.md` and `docs/guardrails-package.md`), then pass its loopback `url` plus `headersFor` so each principal (owner, reviewer, blocked, other-tenant, other-tenant reviewer) authenticates as itself. The suite drives `/v1/execute`, `/v1/approve`, `/v1/reconcile`, `/v1/audit` and `/v1/receipts/{key}`; it also probes the 404/405/415 error mapping and `/v1/execute` approval gating.

```js
const result = await runWriteSafeConformance({
  http: {
    baseUrl: 'http://127.0.0.1:8787',
    headersFor: (principal) => ({ authorization: 'Bearer ' + tokenFor(principal) }),
  },
  tenant: 'shop',
  principals, // owner, reviewer, blocked, otherTenant, otherTenantReviewer (same keys as above)
  tools,      // read/write fixtures for the tools behind the gateway (same shape as 4.2)
})
```

`headersFor` must return a token for every principal used by the suite; if it returns the same owner token for all callers, reviewer/tenant checks fail honestly. The gateway's `bearerTokens` (or `authenticate`) determines the caller's principal; body `principal` is optional and must match the authenticated caller. The suite's HTTP target is loopback/test-only in this repo; conformance never requires external network. It does not run the sidecar for you.

## 5. Report and badge

`runWriteSafeConformance` returns `{ ok, checks, report }`:

```json
{
  "schema": "write-safe-conformance/v1",
  "adapter": "kernel",
  "generatedAt": "2026-12-24T00:00:00.000Z",
  "tenant": "shop",
  "total": 14,
  "passed": 14,
  "failed": 0,
  "skipped": 0,
  "ok": true,
  "badge": { "label": "Write-Safe", "message": "14/14 verified", "color": "brightgreen" },
  "checks": [{ "id": "authorize-before-execute", "name": "...", "ok": true, "detail": "..." }]
}
```

- `ok` is true when no check failed; `skipped` checks are listed with `ok: false, skipped: true, detail: "skipped: <reason>"` and the report counts them separately. `failed = total - passed - skipped`.
- A check detail is a short safe description: no arguments, output, tokens, secrets or PII from the target are included.
- Badge colors: `brightgreen` (all checks verified), `yellow` (no failures, at least one honest skip), `red` (one or more failures).
- `renderWriteSafeBadge(report)` returns a self-contained SVG (no external service, no script). Embed it in your own README/docs only when the report is current, label it as a self-check, and include the report target/commit/date next to it. Example inline SVG from the helper (truncated for this doc; run `renderWriteSafeBadge` for the full badge):

```html
<!-- <img src="write-safe-badge.svg" alt="Write-Safe: 14/14 verified"> -->
<svg xmlns="http://www.w3.org/2000/svg" width="150" height="20" role="img" aria-label="Write-Safe: 14/14 verified">…</svg>
```

Markdown snippet (save the SVG output next to your docs; do not hotlink a central service because none exists):

```md
![Write-Safe: 14/14 verified](write-safe-badge.svg) — self-check with `runWriteSafeConformance` on <commit/date>
```

No central badge registry, no verification server, no cryptographic signature and no revocation service exist in 0.13.0; a badge is only as trustworthy as the reporter and the report you publish beside it.

## 6. Known gaps, fixtures and limitations

- **Self-check is not certification.** The default run uses the bundled kernel and fake tools; it proves the suite and the kernel contract, not your application. Run against your kernel/MCP/HTTP target with your own fixtures and principals.
- **Skipped checks are real gaps.** `same-key-different-args` is verified on the current 0.13.0 kernel (which binds `argsHash` and rejects a different snapshot with `INVALID_INPUT`); a legacy/custom kernel that replays instead gets an honest skip, and a duplicate execute fails the check. `fail-closed-known-failure` is skipped for the offline MCP fixture (no `isError` write tool); `lost-reply` is skipped when no fixture or reconcile confirmation exists; oversized output is skipped when no read fixture exists.
- **Fixture honesty:** `alternateArgs` must map to a different business key; `lostReplyArgs`/`knownFailureArgs`/`oversizedArgs` must exercise the intended behavior. The suite reports a skip/failure rather than inventing a pass when a fixture does not exercise the invariant.
- **No external network, model or DSH runtime:** targets are in-process kernel/MCP proxies or a loopback HTTP sidecar with offline fixtures; the MCP test uses the repository's offline stdio fixture. No real provider, ERP, MCP server or Dify server is contacted.
- **HTTP sidecar limits:** no TLS termination, no OAuth/OIDC login or token issuance (injectable authenticator/bearer validator only), no streaming/SSE, no durable gateway state beyond the supplied store, per-process fixed-window rate limiting only, and no production hardening guarantee. Run behind a TLS reverse proxy and an authenticated caller boundary; see `docs/guardrails-package.md`.
- **Adapters:** the framework adapters are wrappers over the kernel and are exercised by the package/real-adapter tests, not by a separate conformance level in 0.13.0. An adapter inherits the kernel's behavior; do not claim Write-Safe for an adapter without a conformant backing target and a reviewed mapping.
- **Single maintainer / no independent audit:** the suite is an open-source self-check maintained by one maintainer; no external auditor, certification body, SLA, legal opinion or security guarantee is implied. Read the report and re-run the suite against the exact version/commit you deploy.
- **Tested versions:** real framework adapters are verified only against `ai@7.1.20` and `@langchain/langgraph@1.8.2` offline; Mastra/Dify are structural-only; see `docs/guardrails-package.md`.

## 7. Verification record (2026-12-24)

- `npx tsc -p guardrails/tsconfig.json` → success; `guardrails/dist/http.js` and `guardrails/dist/conformance.js` with declarations emitted.
- `node --test test/guardrails-http-conformance.test.mjs` → **12 tests, 12 pass**, offline (~0.7 s): manifest/root index/OpenAPI shape; gateway default-auth fail-closed; custom authenticate/tenant/body principal; authorize/approve/execute/idempotency/receipts/tenant-scoped audit; lost-reply reconcile + key lookup; strict JSON/content-type/fields/method/route/body bounds; per-principal rate limit + timeout; graceful close; self-check 14/14; explicit kernel/create/failure visible; MCP proxy 13 pass + 1 honest skip; HTTP gateway 14/14.
- Existing guardrails tests: `test/guardrails-package.test.mjs` manifest snapshot updated for `./http`/`./conformance` + `openapi.json`; `test/guardrails-real-adapters.test.mjs` (with guardrails devDependencies) and the other guardrails suites pass (see `docs/guardrails-package.md` verification record).
- `git diff --check` clean; `guardrails/openapi.json` validated (OpenAPI 3.1.0, all six paths, error enum = the 26 codes, status map matches `GUARDRAIL_ERROR_DEFAULTS`).
