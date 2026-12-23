# One agent across six business domains

**Available since v0.8.0; current release 0.12.0** · [Replenish stock](replenishment.en.md) with [mapped connectors](connector-mapping.en.md), [directory roles](office-identity.en.md) and [sequential approvals](inbox.en.md). See [six domain templates](business-templates.en.md).

Starting with [v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0), use the `office` preset and `business` option in `createApp` to connect HR, finance, inventory, procurement, sales and support. Select queries and writes on the server. Frontends can keep the existing [standalone client](light-client.en.md).

## Start the office agent

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and choose a directory that does not exist yet. The generator creates it and bundles the matching SDK archive.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
npm start -- --reject
```

[Download the office agent ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256). With Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+), unzip, open `dsh-office` and run `npm install --ignore-scripts` followed by `npm start`. The ZIP tracks the website. Use the commands above to pin v0.8.0.

The employee asks about leave, budget and stock, then requests two adapters. A warehouse approval changes availability from 12 to 10 with receipt `RES-001`. The second run starts fresh. A rejection leaves 12 available. This loopback HTTP example uses synthetic records and a scripted model without an API key.

The [app entry](../examples/templates/office.mjs) wires up the agent. [office-demo.mjs](../examples/templates/office-demo.mjs) stands in for existing identity, model and business services. Remove simulated sessions and automatic decisions before connecting real systems.

## createApp

For a shared gateway, specify the base URL, operation names, credentials and access policies once. The host supplies `authenticate`, `storage`, `token`, `authorize` and `reviewer`. The real model reads `DEEPSEEK_API_KEY` on the server and may incur charges.

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'office', name: 'travel', tenant: 'shop',
  model: 'deepseek', authenticate, storage,
  business: {
    baseURL: 'https://erp.example.com/ai', token,
    operations: ['getLeaveBalance', 'getBudget', 'getStock', 'reserveStock'],
    authorize, reviewer,
  },
})
await app.listen(4321)
```

- `authenticate(session)` returns `{ tenant, user }` or `null`. Use `token(principal, signal)` to obtain a short-lived credential for the applicant. Check access to each employee and cost center separately.
- `authorize(who, operation, input)` checks the specific resource on each call. Reads recheck access before returning, strip unlisted fields and reject mismatched record identifiers, including warehouse and SKU.
- `reviewer(who, operation, input, { owner, runId, decision })` verifies a different reviewer in the same tenant. Only read-only configurations may omit it. On the `office` preset, an explicit stable `name` and `storage` configure approval storage with version `1`. Override with `approvals`. Reconcile in-flight requests and update the version when changing the policy or system.
- Run `app.run(session, input)` from the backend or mount `app.handler`. For `pending_approval` retain the `runId`. After an authorized reviewer makes an explicit decision, call `app.resume(reviewerSession, runId, { decision })`. Applicants check `app.approvalStatus(session, runId)`. Call `app.close()` at shutdown.

With the example base URL, stock queries use `GET /ai/inventory/getStock?warehouseId=WH01&sku=USB-C`. Approved reservations send JSON to `POST /ai/inventory/reserveStock` with `Idempotency-Key`. Receipt lookup uses `GET /ai/inventory/reserveStock/receipts/{idempotencyKey}`. The host chooses the allowlist explicitly.

## listBusinessOperations

From `travel-agent` after installation, run `npx --no-install dsh-app business` for the entire catalog or `npx --no-install dsh-app business inventory --json` for inventory paths, input and output fields, and approval requirements. Use `listBusinessOperations('inventory')` from code. Types include `BusinessInput<'getStock'>` and `BusinessResult<'getStock'>`.

| Domain | Queries | Require independent approval |
| --- | --- | --- |
| HR `hr` | `getEmployee` department and status, `getLeaveBalance` | `requestLeave` |
| Finance `finance` | `getBudget` by cost center, `getExpense` | `submitExpense` for a verified invoice |
| Inventory `inventory` | `getStock` by warehouse and SKU | `reserveStock`, `transferStock` |
| Procurement `procurement` | `getPurchaseOrder` | `requestPurchase` against a quote and spending cap |
| Sales `sales` | `getSalesOrder` | `requestReturn` |
| Support `service` | `getTicket` | `assignTicket` |

Use integer cents in the currency agreed with the service. Leave is measured in half-day increments within the inclusive calendar range. Transfer warehouses must differ. The service enforces working days, budgets, invoice validity, returnable quantities, warehouse permissions, assignee eligibility and concurrency checks. A product return request does not issue a refund.

## businessTools

For existing systems with different routes or fields, pass operation bindings as `business` on a preset, or use `businessTools` to produce a tool array for an existing `await createApp({ ...config, tools })`. Choose one registration path. Supply the host's `hrToken`, permission functions and warehouse lookup.

```ts
import { businessHttp, businessTools } from '@yuhangwu97/dsh-app-sdk/app'

const hr = businessHttp({ baseURL: 'https://hr.example.com', token: hrToken })
const tools = businessTools({
  tenant: 'shop',
  operations: {
    getLeaveBalance: {
      authorize: canReadLeave,
      read: hr.read('/balances/{employeeId}'),
    },
    requestLeave: {
      authorize: canRequestLeave, reviewer: canReviewLeave,
      ...hr.write('/leave', '/receipts/{idempotencyKey}'),
    },
    getStock: {
      authorize: canReadStock,
      async read({ warehouseId, sku }, { principal, signal }) {
        const row = await warehouse.lookup(principal, warehouseId, sku, signal)
        return { warehouseId: row.site, sku: row.item, available: row.free, revision: row.version }
      },
    },
  },
})
```

Reads require `authorize` and `read`. Writes require `authorize`, `reviewer`, `execute` and `readReceipt`. Per-operation policies take `(who, input)` and `(who, input, review)`. In one business transaction, verify grants, revision, limits and business uniqueness, then apply the change and save the receipt with the same idempotency key.

## businessHttp

`read` fills whole path segments and moves remaining fields into the query. `write` accepts a fixed POST path and a receipt path containing `{idempotencyKey}`. Use HTTPS or loopback HTTP. Redirects are rejected. The default timeout is five seconds. Set `timeoutMs` to 1–60000 milliseconds. The response limit is 256 KiB of JSON.

Return HTTP 200 or 201 and `{ "reference": "RES-001" }` on a committed write. Receipt lookup accepts `{ "status": "completed", "output": { "reference": "RES-001" } }`, `{ "status": "failed" }` for a confirmed terminal failure, or `null`. HTTP 404 on lookup leaves the outcome unknown. If approval returns `running`, the original reviewer can `reconcile` once the request has ended. Never repeat a write to refresh its status. Keep credentials and downstream errors out of model context.

## Extend the agent

Combine the same preset with [knowledge and memory](app-presets.en.md), [extensions and MCP](app-extensions.en.md), [background tasks](app-worker.en.md) or [conversation recovery, forms and receipts](refund.en.md). Supply `conversations.authorize` to check history access independently of execution rights. Keep service tokens on the server.

Install and build in the [`main` checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/main), then choose one of the following examples.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/business/office.mjs
node examples/business/office.mjs reject
node examples/business/office.mjs lost-reply
node examples/business/http.mjs --lost-reply
node examples/business/fulfillment.mjs
```

The [office ledger](../examples/business/office.mjs) uses separate HR, finance and inventory reviewers. Approvals change leave from 5 to 3 days, budget from 100000 to 73200 cents and stock from 12 to 10. Rejection leaves the ledger intact. [HTTP leave requests](../examples/business/http.mjs) reconcile a lost reply. The [after-sales example](../examples/business/fulfillment.mjs) connects returns, ticket assignment, warehouse transfers and purchases with separate decisions. Reconcile partial outcomes independently. All examples use synthetic data.
