# Approval inbox and my requests

This guide covers the `main` branch. Build the server and client from the same commit. Existing apps can keep their original approval APIs. Enable `inbox` to let buyers review requests, finance sign off, and requesters track progress and receipts by `runId`.

## Configure approval routes

This example uses [enterprise identity](office-identity.en.md) and the [business gateway](business.en.md). The host supplies `authenticate`, `directory`, `model` and the server-side gateway credential `token`. It uses in-memory storage for local development.

```ts
import {
  createApp, defineApproval, enterpriseIdentity, memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk/app'

const identity = enterpriseIdentity({
  directory: ({ tenant, user }, signal) => directory.lookup(tenant, user, signal),
  grants: { transferStock: ['employee'], requestPurchase: ['employee'] },
  reviewers: { transferStock: ['keeper'], requestPurchase: ['buyer', 'finance'] },
})

const inbox = defineApproval({
  routes: {
    transferStock: ['keeper'],
    requestPurchase: [
      { upToCents: 10000, reviewers: ['buyer'] },
      { reviewers: ['buyer', 'finance'] },
    ],
  },
  remindAfterMs: 24 * 60 * 60 * 1000,
  receiptAttempts: 1,
})

const app = await createApp({
  preset: 'office', name: 'supplies', tenant: 'shop',
  authenticate, identity, model, inbox, storage: memoryCheckpointStore(),
  business: {
    baseURL: 'https://erp.example.com/ai', token,
    operations: ['transferStock', 'requestPurchase'],
  },
})
```

- `identity.reviewers` defines the eligible roles. `routes` defines their order by tool name. Include exactly the enabled business operations that require approval. You can also pass the configuration object directly to `inbox`.
- One warehouse keeper approves a transfer. Purchases use the first matching band based on `amountCents` or `maxTotalCents`. Here a buyer can approve up to and including 10000 cents. Above that, both the buyer and finance must approve in order before dispatch. Each `upToCents` is inclusive and limits must increase strictly. An optional final band without a cap also covers missing amounts. Unmatched requests are denied.
- Sign-off is sequential. Each stage requires a distinct employee. Repeat a role to require two people in that role to sign in turn. Requesters cannot approve their own requests. Switching accounts cannot give one employee two votes. Rejection at any stage ends the request. Ensure each reviewer has access to the relevant warehouses and cost centers.
- The `office` preset uses `name` and `storage` to configure approvals with version `'1'` by default. You can set `approvals: { name, version, store }` explicitly. The inbox requires enterprise identity and a store that supports approval scans.

## Mounting and server calls

Start a loopback server with `await app.listen(4321)` or mount `app.handler` on an existing Node server. When enabled, the inbox accepts `POST /v1/inbox` with a bearer session and a JSON body. If the browser uses an `/ai` prefix, forward `/ai/v1/inbox` to `/v1/inbox`. Call `await app.close()` on shutdown.

On the server, use `app.inbox` directly. Take `runId` from a `pending_approval` result of `app.run(session, input)`. Invoke the function below once the reviewer has checked the details and submitted a decision.

```ts
const page = await app.inbox.list(reviewerSession, { view: 'pending', limit: 20 })
const details = await app.inbox.get(reviewerSession, runId)

function submitDecision(decision: 'approve' | 'reject', comment?: string) {
  return app.inbox.review(reviewerSession, runId, { decision, comment, expectedRevision: details.revision })
}
```

| Server method | Behavior |
| --- | --- |
| `list(session, filter?)` | The default `pending` view includes eligible requests and orders the final reviewer can resume or reconcile. `mine` shows requests I started. `handled` shows requests I approved or rejected. |
| `get(session, runId)` | Read the summary, owner, current role (`stage`), assigned account (`assignee`), status, history and `revision` with access checks. A completed item can include a `reference`. |
| `review(session, runId, { decision, comment?, expectedRevision? }, signal?)` | Choose `approve`, `reject` or `reconcile`. An optional comment must contain non-whitespace text and fit within 2048 characters. |
| `assign(session, runId, assignee, signal?, expectedRevision?)` | The current reviewer can hand a pending stage to another eligible account in the same tenant. Pass its directory `user`. The response confirms the transfer and includes the new revision. The original reviewer loses access through this stage. |
| `withdraw(session, runId, signal?, expectedRevision?)` | The requester may withdraw a pending request even after an earlier stage approved it. Withdrawal closes once execution starts. |

Server methods accept an optional `AbortSignal`. To pass a revision to `assign` or `withdraw` without a signal, pass `undefined` in the signal position.

On `main`, authorized `InboxItem` responses include a `revision`. For `review`, `assign` and `withdraw`, pass the revision from the item the user confirmed as `expectedRevision`, exactly as received. Both fields are opaque strings with at least one non-whitespace character and a maximum length of 128 UTF-16 code units. The published `v0.8.0` lacks both fields. When an older server omits `revision`, keep the existing call and omit `expectedRevision`.

For HTTP, set `op` to the operation and put the optional `expectedRevision` at the top level of the JSON body for all three write operations. The server resolves identity from the session and checks directory and business permissions before comparing revisions. [OpenAPI specification](inbox.openapi.json)

```json
{"op":"review","runId":"<UUID>","decision":"reject","comment":"Please verify the quantity","expectedRevision":"<revision of the item shown>"}
```

`list` returns `{ items, cursor? }`. The default `limit` is 20 and the range is 1–100. The store pages by key before applying access checks, so order is independent of creation time. While a `cursor` is present, continue with the same filter even if `items` is empty. All other methods return an `InboxItem`.

`history` holds up to 128 events, including actor, action, timestamp in milliseconds and any applicable role, comment or assignee. People with access to the request can see comments. Keep credentials out of them. A pending or running item shows `overdue: true` on read after `remindAfterMs` has elapsed since the latest event or creation. The default is 24 hours. The host can use this flag for reminders. It triggers no automatic notification, transfer or approval.

The existing `app.resume(reviewerSession, runId, { decision })` returns `running` when another stage is still pending. The existing `app.approvalStatus(session, runId)` reports a withdrawal as `rejected`. Use `app.inbox.get` for the full state and recovery options.

## Browser client and components

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const mine = await client.inbox.list({ view: 'mine' })
const item = await client.inbox.get(runId)
```

You can also import from `@yuhangwu97/dsh-app-client` built from the same source. Use the current user's session in the browser. Keep gateway credentials on the server. Client methods omit the initial `session` argument and accept an optional final `{ signal }`. Custom controls call these methods after the user confirms the corresponding action.

- Submit a decision with `client.inbox.review(runId, { decision, comment, expectedRevision: item.revision })`.
- Transfer a request with `client.inbox.assign(runId, user, { expectedRevision: item.revision })`.
- Withdraw a request with `client.inbox.withdraw(runId, { expectedRevision: item.revision })`.

### React

```tsx
import * as React from 'react'
import { createReactChat, type InboxProps } from '@yuhangwu97/dsh-app-sdk/client'

const { DshApprovalInbox, DshTaskCenter } = createReactChat(React)

export function Office(props: InboxProps) {
  return <>
    <DshApprovalInbox {...props} />
    <DshTaskCenter {...props} />
  </>
}
```

### Vue 3

```vue
<script setup lang="ts">
import * as Vue from 'vue'
import { createVueChat, type InboxProps } from '@yuhangwu97/dsh-app-sdk/client'

const props = defineProps<InboxProps>()
const { DshApprovalInbox, DshTaskCenter } = createVueChat(Vue)
</script>

<template>
  <DshApprovalInbox v-bind="props" />
  <DshTaskCenter v-bind="props" />
</template>
```

Pass `client` to each component. When reusing a client across accounts or tenants, change `userKey` at the same time. Use a combination of tenant and account IDs and keep tokens out of this key. The optional `title` and CSP style `nonce` are shared props. `DshApprovalInbox` includes pending and handled tabs, comments, review actions and a reassignment form. `DshTaskCenter` lists the current user's requests and supports withdrawing pending requests. Both support refresh and pagination. The built-in controls use Chinese labels.

## Recovery and idempotency

A revision conflict returns HTTP `409 REVISION_CONFLICT`. After a conflict, interrupted request or restart, call `get` with the original `runId`. If the operation is still allowed, show the current role, assignee and state and ask the user to confirm again before submitting with the newly read revision. Never retry a failed request by dropping the revision or automatically substituting a refreshed revision. The final reviewer must distinguish two cases when the inbox returns `running`.

| Inbox state | Next action |
| --- | --- |
| `pending_approval` | Check the current role and assignee. After one stage approves, the next reviewer takes over. |
| `running` with `canResume: true` | The internal state is `ready`. The last decision is stored and dispatch has yet to start. The same final reviewer can confirm and submit `{ decision: 'approve' }` again to continue the original request. |
| `running` without `canResume: true` | Execution has been claimed and the outcome may be unknown. Once the original call has ended, the same final reviewer can submit `{ decision: 'reconcile' }`. This only reads the downstream receipt. It never resends the write. |
| `completed` | Read the business receipt `reference`. |
| `failed`, `rejected` or `withdrawn` | The request has ended. Investigate before taking further business action. |

The published `v0.8.0` uses `receiptAttempts` for additional receipt lookups when a normal final approval leaves the outcome uncertain. The current source also applies this setting when the outcome remains uncertain after resuming from `ready`. It accepts 0–5 and defaults to 1. Set it to 0 to disable automatic lookups. Automatic lookups only read receipts for the original request and stop on cancellation. A manual `reconcile` reads the original receipt once per call. A `null` result, HTTP 404 or `RUNTIME_FAILED` during an automatic lookup leaves the outcome unknown. Reconcile the original request again later. The downstream service should report `failed` only for confirmed terminal failure. If the outcome remains unclear, investigate the original order manually and avoid creating another request. See [inventory replenishment](replenishment.en.md) for the full workflow.

- Use `memoryCheckpointStore()` for local development. For restarts and multiple processes, use [`postgresCheckpointStore`](postgres.md) or a shared custom store. Custom stores must implement `read`, atomic `compareAndSwap` and `scanApprovals(prefix, after, limit)`. Return at most `limit` keys in ascending order, restricted to the supplied prefix and strictly greater than `after`. Older stores can omit this method when the inbox is disabled.
- The route, history and execution state share one record. Atomic updates guard against conflicting changes. Keep the original tenant, app name, version, routes, tools and store available for in-flight requests. Resolve these before switching to incompatible policies.
- Idempotency applies to the original order. Downstream systems must deduplicate by `Idempotency-Key` and persist queryable results. Automatic approval IDs are derived from the summary, tool name and full canonical (recursively key-sorted) input: an identical retry returns the original order; different tools, summaries or inputs never share an approval order (a hash collision returns `409 REVISION_CONFLICT`). An explicit `requestId` keeps the caller's ID for the original order; the same ID with different parameters does not reuse the order.
