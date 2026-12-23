# Generate business tools from OpenAPI

Select operations from a reviewed OpenAPI 3.0.x or 3.1.x document at server startup. The generator returns `BusinessTool[]` in the order of `include`. GET tools work with `createApp` or `createAgent`. POST tools require explicit write policies and a [composed application](composed-app.en.md) with approvals.

Build the `main` checkout with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) using the [source build instructions](composed-app.en.md). The [read example](../examples/openapi-tools.mjs) and [refund example](../examples/openapi-approval.mjs) start temporary loopback services and need no provider key.

```sh
node examples/openapi-tools.mjs
node examples/openapi-approval.mjs
node examples/openapi-approval.mjs reject
node examples/openapi-approval.mjs lost-reply
```

## OpenAPI setup wizard

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) at the root of a [`main` checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/main). Inspect the [order API](../examples/openapi-wizard/orders.json), generate a module and run the [loopback example](../examples/openapi-wizard/demo.mjs) without a model key.

```sh
npm ci --ignore-scripts
npm run build:core
node dist/cli.js add openapi examples/openapi-wizard/orders.json --list
node dist/cli.js add openapi examples/openapi-wizard/orders.json --select listOrders:id,status --output orders-local
node examples/openapi-wizard/demo.mjs
```

The server returns `data.items`. The tool returns only `[{"id":"A41","status":"shipped"}]`, excluding `internalNote`. The wizard lists the approval requirements for `createOrder` and generates only GET operations.

In a project with [SDK v0.12.0](quickstart.md) installed, run `npx --no-install dsh-app add openapi ./orders.json` and enter `listOrders:id,status getOrder:id,status` when prompted. Confirm that all selected operations are read-only.

- Use `--list` to see methods, paths, candidate fields and reasons for unsupported operations. With non-interactive input or `--json`, omitting `--select` only lists operations. The wizard reads local JSON up to 16 MiB without contacting the service.
- Repeat `--select operationId:field1,field2` for scripted generation. A 200 `application/json` response schema can describe a row or an array of rows at the root, under `data`, `items` or `data.items`. For missing schemas, configure `fields` manually below.
- The default file is `src/integrations/orders/tools.mjs` for `orders.json`. The adjacent TypeScript declaration `tools.d.mts` exposes the chosen operations as an `OperationId` union. Set `--output` to choose another new directory. Existing directories are never overwritten. Deploy the original JSON at the same relative location. The module verifies its SHA-256 digest. After a change, review paths, fields, model-visible descriptions and permissions before regenerating into a new directory and merging edits.

Supply a trusted base URL, permissions and credentials on the server. Omitting `authorize` denies every call. This snippet uses the default directory.

```ts
import { createTools } from './src/integrations/orders/tools.mjs'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const tools = await createTools({ tenant, baseURL, authorize, headers })
const app = await createApp({ tenant, authenticate, model, tools })
```

## Generate React and Vue views

SDK v0.6.0 adds `--ui`. With the npm package installed, use `npx --no-install dsh-app add openapi` with the options below. In a source checkout, generate into a new directory from the repository root.

```sh
npm ci --ignore-scripts
npm run build:core
node dist/cli.js add openapi examples/openapi-wizard/orders.json \
  --select getOrder:id,status --select listOrders:id,status --ui --output orders-ui
node examples/openapi-wizard/demo.mjs --ui
```

The [offline preview](../examples/openapi-wizard/preview.mjs) prints HTML for a React table and a Vue confirmation control using a loopback GET response. Only `id` and `status` appear for order A41. Keep `tools.mjs` and `tools.d.mts` on the server. Ship `ui.mjs` and its declarations `ui.d.mts` to the frontend. They contain no API document, service URL or credentials. Omitting `--ui` preserves the original output.

```ts
import * as React from 'react'
import { createReactUI } from './orders-ui/ui.mjs'

const { components, tables, forms } = createReactUI(React, {
  labels: { id: 'Order', status: 'Status' },
  actions: {
    getOrder: {
      label: 'Request a refund', confirm: 'Submit for review',
      sent: 'Submitted', unknown: 'Check the request status',
      onConfirm: row => requestReview(row.id),
    },
  },
})
```

For Vue 3, call `createVueUI(Vue, options)` from the same module. The host supplies `requestReview` to start a request. Any write still requires separate [authorization and approval](tool-approval.en.md). Confirming disables the current button. If the callback throws or returns `false`, the control asks the user to check status without retrying. For a custom action, supply a local function returning a framework node as `actions.getOrder`.

| Export | Use |
| --- | --- |
| `fields` | Selected columns by operation. Reuse `fields.getOrder` in a server card policy with a separate display permission check |
| `components` | Pass to [DshChat](chat-ui.en.md#dshchat). Configure `cards.getOrder` with `authorize` on the server and enable `cards: true` on the client |
| `tables.listOrders` | Pass `{ rows }` from an authorized list in your UI. Each chat card can carry only one row |
| `forms.getOrder` | Pass `{ data }` for a standalone confirmation panel. It stays hidden until you configure the corresponding action |

Select 1–16 scalar fields per operation. Operation IDs and columns start with an ASCII letter and contain up to 64 ASCII letters, digits or underscores, excluding `constructor`, `prototype` and `toJSON`. Missing columns, non-scalar data or strings longer than 1024 UTF-16 units suppress the view. Both rendering and callbacks receive only selected fields. Recheck identity, resource version and permissions on the server before processing an action.

## openapi

Assume `GET /orders/{id}` and `GET /policies` expose the operation IDs below. The host supplies the model, authentication, permissions and token service.

```ts
import { createApp, openapi } from '@yuhangwu97/dsh-app-sdk/app'

const tenant = 'shop'
const tools = await openapi({
  spec: './order-api.json',
  baseURL: 'https://orders.example.com/v1',
  tenant,
  include: ['getOrder', 'listPolicies'],
  fields: { getOrder: ['id', 'status'], listPolicies: ['title'] },
  authorize(who, op, args) {
    if (op === 'listPolicies') return orders.canListPolicies(who)
    return op === 'getOrder' && typeof args.id === 'string' && orders.canRead(who, args.id)
  },
  async headers(who, op, signal) {
    return { Authorization: 'Bearer ' + await vault.readToken(who, op, signal) }
  },
})

const app = await createApp({ mode: 'run', tenant, authenticate, model, tools })
const reply = await app.run(session, 'Has order A41 shipped?')
```

| Setting | Contract |
| --- | --- |
| `spec` | A parsed object or local JSON path relative to the working directory. The generator ignores `servers` and makes no discovery requests. Review the operation descriptions because the model sees them. |
| `include` | List 1–128 distinct operation IDs. Start each with an ASCII letter and use letters, digits and underscores, up to 64 characters. Missing, duplicate or unsupported selections fail the whole configuration. |
| `authorize` | Grant only on an explicit `true`. The SDK checks access before sending the request and again before releasing data. Scope permissions to the operation and arguments. |
| `baseURL` and `headers` | Use HTTPS except on loopback. The host supplies credentials scoped to the user and operation. Redirects are refused. |
| `timeoutMs` | Defaults to 5,000 ms. Valid range is 1–60,000 ms. |
| `fields` | Provide 1–64 distinct fields for each selected operation. Every returned row must contain those fields. The SDK removes other fields. |
| `responsePath` | For GET, set `responsePath: { listOrders: ['data', 'items'] }` to traverse 1–8 own object properties before filtering each row. Missing paths fail with `INVALID_OUTPUT`. Array indexes are unsupported. |

The downstream service must enforce row access and verify resource identity. The original [openApiGetTool](connectors.md) remains available for a single string ID with an exact response ID check.

## Supported GET operations

Choose genuinely read-only operations. Path-level and operation-level parameters are combined. Names must be unique. Each path placeholder occupies an entire segment and requires `required: true`. Path segments accept 1–128 ASCII letters, digits, underscores, hyphens and dots, with no leading dot. Query parameters use form encoding.

Supported inputs are strings, integers, numbers and booleans. String enums, length limits and numeric bounds are supported. A parameter or schema can use one local reference under `#/components/parameters/` or `#/components/schemas/`. The generator excludes external references, GET bodies, header and cookie parameters, array inputs, composite schemas and arbitrary regex constraints.

Responses must use `application/json`, fit within 256 KiB and contain an object or an array of objects. GET requires HTTP 200. POST accepts 200 or 201. Selected field values may be strings, numbers, booleans or null. The SDK filters by `fields` and limits the encoded tool output to 64,000 bytes. It does not validate the full response schema in the OpenAPI document. Use a custom tool to check envelope status codes or enforce additional business rules.

## Require approval for POST

Select the same operation in `include` and `writes`. Supply a second authorization check, a review summary, reviewer permissions and a receipt reader. This example assumes the host supplies an order service, credential provider and durable checkpoint store.

```ts
const refundTools = await openapi({
  spec: './refunds.json', baseURL, tenant,
  include: ['createRefund'],
  fields: { createRefund: ['reference'] },
  authorize: (who, op) => permissions.canUse(who, op),
  headers: (who, op, signal) => vault.businessHeaders(who, op, signal),
  writes: {
    createRefund: {
      authorize: (owner, args) => orders.canRequestRefund(owner, args.order),
      message: args => 'Refund order ' + args.order + ' at revision ' + args.revision,
      reviewer: (who, args, review) => orders.canReview(who, args.order, review.owner),
      readReceipt: ({ principal, idempotencyKey, signal }) =>
        orders.lookupReceipt(principal, idempotencyKey, signal),
    },
  },
})

const refunds = await createApp({
  tenant, authenticate, model, tools: refundTools,
  approvals: { name: 'refunds', version: '1', store },
})
const proposal = await refunds.run(session, 'Request a refund for order A41')
if (proposal.status === 'pending_approval') {
  await showReviewRequest(proposal.runId, proposal.approval)
}
```

Only fixed POST paths without path or query parameters are supported. Declare a required `application/json` body with a flat object schema and scalar properties. Its property names become tool arguments. The object and its properties can each use a single local schema reference. Other write methods are unsupported.

Both authorization checks must pass and another authorized user in the same tenant must approve the saved arguments. Direct invocation cannot submit the POST. The SDK sets `Idempotency-Key` for the original request. Verify the business conditions, commit the write and save its receipt atomically on the receiving service.

A timeout, an unexpected status or a malformed reply can leave the outcome uncertain. Keep the original run ID and follow [tool approval and reconciliation](tool-approval.en.md). The HTTP write and the receipt lookup each have their own timeout. The same field rules apply to successful receipts and direct responses.
