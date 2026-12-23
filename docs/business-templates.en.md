# Build a business agent from a template

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) in a source checkout that includes these templates. Pick a new directory. Installation needs npm access. The local demo requires no model key.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init inventory ./stock-agent
cd stock-agent
npm install --ignore-scripts
npm start
npm start -- --reject
npm start -- --lost-reply
```

The inventory agent checks USB-C adapters in WH01 and asks to reserve two. Approval by the simulated warehouse reviewer reduces availability from 12 to 10. Declining keeps all 12. After a lost response, the agent checks the original receipt and availability stays at 10. Each run starts with fresh data.

## Pick a template

Replace `inventory` with another domain. Each of these projects enables one query and one action by default.

| Template | Query | Action requiring approval |
| --- | --- | --- |
| `hr` | `getLeaveBalance` | `requestLeave` |
| `finance` | `getBudget` | `submitExpense` |
| `inventory` | `getStock` | `reserveStock` |
| `procurement` | `getPurchaseOrder` | `requestPurchase` |
| `sales` | `getSalesOrder` | `requestReturn` |
| `service` | `getTicket` | `assignTicket` |

For multi-department examples use `replenishment` to restock inventory or [office](business.en.md) to prepare a business trip. Existing `pilot-*` templates still provide read-only recommendations.

## Connect a real system

1. Edit the application name, allowed operations and [path and field mappings](connector-mapping.en.md) in `agent.config.json`. Keep the bundled SDK archive. Use `npx --no-install dsh-app business inventory --json` to list inventory operations and fields.
2. Supply `host.mjs` as described in the generated README. Set `app` to the host's tenant, authentication, model and durable storage options. Provide the service URL, token callback and access policies in `gateway`. For local bindings use `connector` instead.
3. Run `npm start -- --serve` to listen on `127.0.0.1:4321` by default. Serve mode skips `domain-demo.mjs`, `fixture.json` and automatic approvals. Real model calls may incur charges. Require a separate authorized reviewer. The service must validate permissions and versions and persist each receipt by idempotency key in the same transaction.

## Combine domains

In an existing backend, compose features in one `createApp` call. Supply `hrService` and `erp` as `BusinessOperations` objects, for example the results of `defineConnector`.

```ts
import { createApp, hr, finance, inventory } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'office', name: 'travel', tenant, authenticate, model, storage,
  features: [
    hr({ connector: hrService, operations: ['getLeaveBalance'] }),
    finance({ connector: erp, operations: ['getBudget'] }),
    inventory({ connector: erp, operations: ['getStock', 'reserveStock'] }),
  ],
})
```

Omit `operations` to select only the operations bound in that domain. Cross-domain selections, missing bindings, empty lists and duplicate operations are rejected. Existing `business` bindings can coexist with features when their names do not overlap. Writes still require approval. See [office agents](business.en.md) for the full contract.

## Approval inbox and my requests

Mount `app.handler` on a server with the inbox enabled. Use a client built from the same checkout. Reviewers can inspect pending and handled requests and their history. Applicants can see their own progress and receipts. The gateway decides which records the current user may see.

```tsx
import * as React from 'react'
import { createClient, createReactChat } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const { DshApprovalInbox, DshTaskCenter } = createReactChat(React)

function Office({ account }: { account: string }) {
  return <>
    <DshApprovalInbox client={client} userKey={account} />
    <DshTaskCenter client={client} userKey={account} />
  </>
}
```

For Vue 3, use the same components from `createVueChat(Vue)` and pass `:client="client"` and `:user-key="account"`. The host supplies `getSessionToken`. When sharing a client, change `userKey` on every tenant or account switch to discard old rows and pending reads. Never use a token as a key. Both components accept a `title` and a style `nonce`. If the response is uncertain, refresh the original request. The component never retries a review automatically. Use [useDshTask](task-client.en.md) for general background tasks.
