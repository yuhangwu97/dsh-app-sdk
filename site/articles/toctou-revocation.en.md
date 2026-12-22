An employee submits a policy question at `t = 0`: their OAuth token is active, the directory shows them in good standing, and the restricted policy is readable by Sales. By `t = 0.4s`, retrieval and reranking finish and the model starts streaming while calling an MCP tool. At `t = 1.2s`, HR disables the employee or an owner narrows the document's `readers` list. If the service authenticated the request only at HTTP ingress, the restricted answer still ships back at `t = 3.2s`. That gap is mid-flight revocation — a classic Time-of-Check to Time-of-Use (TOCTOU) failure in enterprise AI agents.

## Why ingress-only authentication fails in AI agents

Conventional REST endpoints finish in tens of milliseconds, so verifying a JWT once at the gateway is often acceptable. Enterprise agent requests are multi-second pipelines spanning retrieval, reranking, multi-turn inference, tool calls, answer validation, memory writes, and audit commits. State can change across any asynchronous hop:

```text
t=0.0s     t=0.4s         t=1.2s (REVOKED!)       t=2.4s           t=3.2s
  |          |                  |                   |                |
Ingress -> Search/Rerank -> LLM + MCP Tool -> validateAnswer -> Audit -> Response
  |          |                  X                   |                |
  |-- checkSession()            |  Employee         |-- recheck()    |-- post-audit
             |-- rerank reload  |  disabled /       |   assertSources|   checkAccess()
             |-- watch snapshot |  ACL narrowed     |   checkSession |   -> DENIED /
                                                                         INSUFFICIENT_EVIDENCE
```

Gateway-entry-only auth leaves four concrete holes:

1. **Session and role revocation:** An OAuth access token is revoked mid-stream, a role is removed in the directory, or an agent delegation (`delegations`) expires.
2. **Document ACL narrowing or edits:** While a reranker or model is working, a passage becomes restricted or its policy terms change.
3. **Uncited passage influence:** A model reads five retrieved passages and cites only passage 2; if passage 1 is revoked mid-flight, it may still have shaped the draft.
4. **External tools and audit lag:** Access is revoked while a remote MCP tool runs or while the audit journal is committing, right before results return to the caller.

## Uncached OAuth introspection and live organization policies

Closing TOCTOU windows requires live credential checks rather than cached tokens. [`src/gateway/introspection.ts`](../../src/gateway/introspection.ts) implements a strict RFC 7662 Bearer profile in `oauthIntrospection()`:

- **Zero token caching:** Every call sends an authenticated `POST` (`client_secret_basic`, `redirect: 'error'`, default `timeoutMs: 3000`, 64 KiB response cap) to a fixed HTTPS introspection endpoint. Submitted tokens are never decoded locally as trusted claims.
- **Per-operation scope enforcement:** Requires HTTP 200, `active: true`, `token_type: Bearer`, exact `iss`, matching `aud`, future `exp`, valid `nbf`, and every required scope for the specific `GatewayOperation` (`run`, `team`, `chat`, `ask`, `search`, `sync`). Sender-constrained `cnf` tokens and unlisted operations are denied.
- **Post-directory expiry recheck:** After introspection succeeds, the adapter calls `resolvePrincipal({ issuer, subject, clientId }, signal)` raced against cancellation, then re-checks `data.exp <= Date.now() / 1000` before returning the frozen principal. Any error or timeout returns `null`, which the gateway maps to `DENIED` without disclosing token or directory details.

At the directory layer, [`src/governance/organization.ts`](../../src/governance/organization.ts) routes identity strictly by `(issuer, clientId)` in `organizationLookup()` (never falling back to email or display name). `createOrganizationPolicy()` refreshes live membership via `bounded(timeoutMs, ...)` on **every** `resolvePrincipal()`, `authorizeOperation()`, and `project()` call, requiring `active: true` and — when `agent` is configured — an unexpired delegation (`d.expiresAt > Date.now()`). `project()` reads only own scalar data properties via `Object.getOwnPropertyDescriptor(row, key)?.value`, preventing prototype getters or nested object leaks.

## Multi-point re-verification from admission through post-audit

[`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) encapsulates continuous authorization inside `createTenantGateway()` through two layered hooks reused across every stage:

- **`checkSession()`:** Checks `AbortSignal` -> runs multi-agent team guards (`verifyTeam()`) -> re-evaluates `policy.authorizeOperation(principal, operation) === true` (converting lookup failures into `DENIED`) -> **re-runs `resolve()` after async policy checks** and asserts `current.tenant === principal.tenant && current.user === principal.user`.
- **`checkAccess()`:** Runs `checkSession()`, executes any registered context verifier `verifyContext()` (such as a knowledge snapshot or thread-version assertion), and runs `checkSession()` **again** afterwards.

A single request re-verifies at every boundary below:

| Stage | Source | Verification & failure code |
| --- | --- | --- |
| Admission & quota | [`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) | `resolve()` -> open audit -> concurrency slot -> `checkSession()`; runs `checkSession()` again immediately after `quota.consume()` (`DENIED`) |
| Retrieval & reranking | [`src/knowledge/retrieval.ts`](../../src/knowledge/retrieval.ts) | `rerankKnowledge` passes a `structuredClone` of candidates to the scorer, then calls `base.reload(ids, principal)` (or repeats `search`) and drops any passage whose `(id, revision, text)` changed |
| Every model & tool turn | [`src/runtime/runner.ts`](../../src/runtime/runner.ts), [`src/runtime/tool.ts`](../../src/runtime/tool.ts) | `runner.ts` calls `checkAccess()` before every model call and before/after every `/invoke`; `tool()` re-checks `context.checkAccess?.()` between `authorize()` and `execute()` |
| Remote MCP tool return | [`src/runtime/mcp.ts`](../../src/runtime/mcp.ts) | Freezes scalar args and checks `authorize(who, args)` pre-call; **after `callTool()` resolves, re-runs both `authorize(principal, args) === true` and `checkAccess?.()`** before releasing output (`DENIED`) |
| Citation & answer checks | [`src/knowledge/answer.ts`](../../src/knowledge/answer.ts) | `askKnowledge` reloads and runs `assertSources()` on **every seen passage (including uncited ones)**; if `validateAnswer` is set, runs `recheck()` a **second time** after validation completes (`INSUFFICIENT_EVIDENCE`) |
| Memory & post-audit | [`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) | `chat` watches `memory.assertCurrent()` and passes `checkSession` into `memory.append()`; after `audit.finish()` commits, the gateway runs **one final `checkAccess()`** before returning the result |

### Handling revocation during the audit commit window

Audit finalization is a classic late race: access can be revoked while `audit.finish(event('succeeded'))` is in flight. `createTenantGateway()` tracks a three-state `completion` flag (`'pending' | 'writing' | 'recorded'`). If the audit write itself fails while `'writing'`, the gateway refuses to blindly replay an uncertain write. If the write succeeds (`'recorded'`) and the immediately following `checkAccess()` throws `DENIED`, the `catch` path invokes `audit.finish(event(), true)` to record the final `'denied'` outcome before rejecting the caller. Best-effort `onAudit` observers fire in `finally` with no authority over the response.

## Why markdownKnowledge hides reload behind a non-copyable getter and WeakMap metadata

Exposing a fast-path `reload(ids, who)` method introduces a subtle composition hazard: if application code wraps an index with extra access control — via `{ ...index, search: restrictedSearch }` or by replacing `index.search` — carrying over the original direct-lookup `reload()` would let `askKnowledge` or `rerankKnowledge` bypass the wrapper's ACL check.

[`src/knowledge/adapters/memory.ts`](../../src/knowledge/adapters/memory.ts) closes that bypass with two deliberate JavaScript mechanics:

```ts
const search = index.search
Object.defineProperty(index, 'reload', {
  configurable: true,
  get() {
    return this === index && this.search === search ? reload : undefined
  },
})
```

1. **Non-enumerable, identity-bound `reload` getter:** Because `Object.defineProperty` defaults to `enumerable: false`, shallow object spread (`{ ...index }`) never copies `reload`. Even with prototype delegation (`Object.create(index)`) or mutating `index.search`, `this === index && this.search === search` evaluates to `false` and returns `undefined`, forcing callers to fall back to the wrapped `search()`.
2. **`WeakMap`-isolated sync metadata:** Ingestion needs raw document revisions and full `readers` ACL arrays across arbitrary IDs. [`src/contracts/knowledge.ts`](../../src/contracts/knowledge.ts) attaches that capability inside a module-private `WeakMap<Knowledge, SyncMetadataReader>` (`registerSyncMetadata` / `getSyncMetadata`) keyed strictly by the original index object. Neither the public `Knowledge` interface nor a spread copy can read raw ACLs, and garbage collection reclaims metadata automatically when an index is dropped.

## End-to-end wiring example

Combine uncached introspection, a live organization policy, reranking verification, and the tenant gateway so every hop honors cancellation:

```ts
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createOrganizationPolicy, organizationLookup } from '@yuhangwu97/dsh-app-sdk/governance'
import { createTenantGateway, oauthIntrospection } from '@yuhangwu97/dsh-app-sdk/gateway'
import { rerankKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const org = createOrganizationPolicy({
  tenant: 'shop',
  lookup: organizationLookup('shop', [
    { issuer: 'https://idp.example.internal', clientId: 'portal', resolveUser: (sub, sig) => hr.userId(sub, sig) },
  ]),
  member: (who, sig) => hr.activeMember(who, sig),
  grants: [{ role: 'support', operations: ['search', 'ask'] }],
})

const knowledge = rerankKnowledge(markdownKnowledge(), (q, rows) => reranker.score(q, rows), 20)

export const gateway = createTenantGateway({
  authenticateForOperation: oauthIntrospection({
    endpoint: 'https://idp.example.internal/oauth/introspect',
    issuer: 'https://idp.example.internal',
    audience: 'https://ai-gateway.example.internal',
    clientId: 'ai-gateway',
    clientSecret: process.env.OAUTH_INTROSPECT_SECRET!,
    scopes: { search: ['kb.read'], ask: ['kb.read', 'agent.ask'] },
    resolvePrincipal: (sub, sig) => org.resolvePrincipal(sub, sig),
  }),
  tenants: [{ tenant: 'shop', agent: { model }, knowledge, authorizeOperation: org.authorizeOperation }],
})
```

## Latency amplification, directory load, and engineering trade-offs

Continuous uncached verification trades extra latency and upstream directory QPS for a deterministic revocation boundary. Plan capacity with three realities in mind:

- **Auth call multiplication:** One `gateway.ask()` request with two model turns and `validateAnswer` can execute 6–10+ `checkSession()` calls. If introspection plus directory lookup takes 20 ms, cumulative auth overhead reaches 120–200 ms and multiplies IdP/directory QPS by roughly an order of magnitude.
- **Reload vs. repeat retrieval:** Adapters that implement `reload(ids, who)` (such as `markdownKnowledge` and the PostgreSQL adapter) re-verify by primary key. Built-in remote adapters (Dify and RAGFlow) lack `reload` and repeat the full retrieval call; factor those verification calls into upstream quotas and latency budgets.
- **Late denial does not roll back side effects:** As noted in [OAuth and directory access](../../docs/enterprise-identity.md), mid-flight revocation blocks response delivery and stops further model turns, but it **cannot retract prompts already sent to a model or undo an already-committed downstream write**. Pair mutating tools with explicit approvals and receipt reconciliation.

You can bound this overhead without reopening the TOCTOU window: back `member()` and `authorizeOperation()` with a low-latency local read replica or push-invalidated revocation store; implement ACL-enforcing `reload(ids, who)` on custom `Knowledge` adapters; set explicit `timeoutMs` limits on `oauthIntrospection` and `createOrganizationPolicy` (default 3,000 ms); and always forward `AbortSignal` into directory calls.

To reproduce token revocation, member removal, and mid-retrieval access loss locally, run the [OAuth integration suite](../../test/integration/oauth/verify.mjs):

```sh
npm ci --ignore-scripts
npm run build
npm ci --prefix test/integration/oauth --ignore-scripts
node test/integration/oauth/verify.mjs
```

See [OAuth and directory access](../../docs/enterprise-identity.md), [Tenant gateway](../../docs/tenant-gateway.md), and [Answer validation](../../docs/answer-validation.md) for deployment checks.
