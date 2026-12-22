# Tenant gateway methods

Use a tenant gateway to resolve a trusted identity from an application session. Call the gateway directly from Node.js or wrap it in a Node HTTP listener. Examples target SDK 0.12.0. See the [read-only server walkthrough](service.md) for installation and curl requests.

## createTenantGateway

`createTenantGateway<Session>(options)` creates a gateway synchronously. Direct callers choose the session type. The HTTP adapter passes the token string after Bearer.

```js
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const sessions = new Map([['local-lin', { tenant: 'shop', user: 'lin' }]])
const gateway = createTenantGateway({
  authenticate: session => sessions.get(session) ?? null,
  tenants: [{
    tenant: 'shop',
    agent: {},
    knowledge: textKnowledge([{
      tenant: 'shop', readers: ['lin'], id: 'returns', revision: 'r1',
      text: 'Return items within 7 days.',
    }]),
    authorizeOperation: (_, operation) => operation === 'search',
  }],
})
const hits = await gateway.search('local-lin', 'return', 3)
console.log(hits[0]?.text) // Return items within 7 days.
```

Replace this local session map with your [identity provider](enterprise-identity.md). Supply exactly one authentication callback. It can be async and must tolerate repeated calls within one request.

| Option | Contract |
| --- | --- |
| `authenticate(session)` | Return `{tenant, user}` or `null` for an invalid session |
| `authenticateForOperation(session, operation, signal?)` | Resolve the same identity while checking the operation scope |
| `tenants` | Required array of host-owned configurations keyed by the authenticated tenant |

Duplicate tenants, invalid concurrency limits or ambiguous callbacks cause `INVALID_INPUT` at construction. An invalid session, an unknown tenant, a change of identity or revoked access fails with `DENIED`.

## TenantConfig

| Option | Purpose and default |
| --- | --- |
| `tenant`, `agent` | Required ID and [agent configuration](agent-api.md#agentoptions). Use `{}` for search alone |
| `authorizeOperation(who, operation)` | Optional. If set, only an explicit true grants access. Restrict operations and check resources inside each tool |
| `maxConcurrent`, `quota` | Defaults to two concurrent requests per tenant per instance. Excess requests fail with `TENANT_BUSY`. Configure [quota](quota.md) separately |
| `knowledge`, `validateAnswer` | Retrieval adapter and optional answer validation for ask |
| `memory`, `retain`, `chatWith` | Thread storage, retention policy and responder. Defaults to agent. Selecting team requires a team configuration |
| `ingestion` | Source, readers and write authorization. Off by default |
| `audit`, `onAudit` | [Required audit journal](audit.md) and best-effort outcome notification respectively |

The following six methods return promises. Their final parameter is an optional AbortSignal. Use the host session for each example. The local example grants search alone. Configure and grant other operations before using them.

## gateway.search

[POST /v1/search](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1search) · `gateway.search(session, query, limit?, signal?) → Promise<Passage[]>`

Pass nonblank terms. Built-in stores return up to 5 results by default, with limits of 1–50. No visible matches produce an empty array. A missing knowledge adapter causes `NOT_CONFIGURED` after authorization.

```js
const rows = await gateway.search(session, 'return', 3)
for (const row of rows) console.log(row.id, row.revision, row.text)
```

## gateway.ask

[POST /v1/ask](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1ask) · `gateway.ask(session, query, question, signal?) → Promise<{ answer, citations }>`

Retrieve using query and send the full question to the configured model. Each citation includes the passage ID and revision. If `INSUFFICIENT_EVIDENCE` occurs, suggest alternate terms or request human review.

```js
const { answer, citations } = await gateway.ask(session, 'return', 'How long do I have to return an item?')
console.log(answer, citations.map(c => [c.id, c.revision]))
```

## gateway.run

[POST /v1/run](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1run) · `gateway.run(session, input, signal?) → Promise<run result>`

Call `await gateway.run(session, 'Look up order A41')` after registering an authorized [order tool](agent-api.md#tool). Returns the same fields as [agent.run](agent-api.md#agentrun). Review receipts for host tool execution and confirm business outcomes in the system of record.

## gateway.chat

[POST /v1/chat](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1chat) · `gateway.chat(session, thread, input, signal?) → Promise<ChatResult>`

Call `await gateway.chat(session, 'ticket-A41', 'When will it arrive?')` with the same thread for a follow-up. Configure [memory](memory.md). History is read-only unless `retain(turn, who)` returns a turn to append. Returns a run result with optional team delegations. Reload the conversation after `MEMORY_CONFLICT` before resubmitting.

## gateway.team

[POST /v1/team](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1team) · `gateway.team(session, input, signal?) → Promise<team result>`

Call `await gateway.team(session, 'Ask shipping and returns about A41')` with a [configured team](agent-team.md). Direct results add delegations to the run fields. Check the host budget for `DELEGATION_LIMIT`. HTTP exposes only public run fields.

## gateway.sync

[POST /v1/sync](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1sync) · `gateway.sync(session, input, signal?) → Promise<SyncReport>`

Configure a sync-capable built-in index and `ingestion: { source, readers, authorize }`. Source and readers belong to the host. Preview 1–100 changes before applying them.

```js
const plan = await gateway.sync(session, {
  dryRun: true,
  reportPartial: true,
  changes: [{ op: 'upsert', id: 'returns', markdown: 'Return items within 7 days.' }],
})
console.log(plan.created, plan.updated, plan.unchanged, plan.removed, plan.results)
```

Omitting dryRun attempts a write. Supply the current expectedRevision for deletions and changes. An identical upsert can return unchanged without it. With reportPartial enabled, conflicts may include a completed prefix. Reconcile it before retrying. See [sync](sync.md).

## createHttpHandler

`createHttpHandler(gateway, options?) → RequestListener` creates a Node.js listener. Append this snippet to the first example. Preserve the original headers, URL and unread body when mounting it in an existing application.

```js
import { createServer } from 'node:http'
import { createHttpHandler } from '@yuhangwu97/dsh-app-sdk/gateway'

const handler = createHttpHandler(gateway, { healthChecks: {} })
createServer(handler).listen(8790, '127.0.0.1')
```

| Option | Default | Purpose |
| --- | --- | --- |
| `maxBodyBytes` | 65536 | Uncompressed JSON size limit |
| `timeoutMs` | 60000 | Request deadline in milliseconds |
| `heartbeatMs` | 15000 | SSE heartbeat interval in milliseconds |
| `healthChecks` | Off | Enables GET /healthz and /readyz. Empty configuration passes both. Provide live and ready callbacks for real checks. Default probe timeout is 5000 ms |
| `metrics`, `metricsToken` | Off | A text callback enables GET /metrics. Set a dedicated token to require authentication. Restrict network access if no token is set |

The [HTTP reference](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/) describes request bodies, responses, errors and SSE. HTTP run results expose only text, receipts, executedTools, modelCalls and usage. Traces and delegations stay on the server.
