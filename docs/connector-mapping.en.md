# Map an existing ERP or warehouse API

The `main` source adds `defineConnector` and `dsh-app add business`. If your service already follows the [office gateway contract](business.en.md), select operations by name. For other routes, field names and response envelopes, keep the mapping on your server.

## defineConnector

The example looks up stock and requests a reservation. Supply session authentication, a model, persistent storage, scoped credentials and authorization callbacks from your application.

```ts
import { createApp, defineConnector } from '@yuhangwu97/dsh-app-sdk/app'

const business = defineConnector({
  baseURL: 'https://wms.example.com',
  token, authorize, reviewer,
  operations: {
    getStock: {
      path: '/stock/{site}',
      params: { warehouseId: 'site', sku: 'product_code' },
      success: { path: 'code', equals: 0 },
      responsePath: 'data.items',
      fields: { warehouseId: 'site', sku: 'product_code', available: 'free_qty' },
    },
    reserveStock: {
      path: '/reservations',
      params: { warehouseId: 'site', sku: 'product_code', quantity: 'qty' },
      fields: { reference: 'doc_id' },
      receiptPath: '/receipts/{idempotencyKey}',
    },
  },
})

const app = await createApp({
  preset: 'office', tenant: 'shop', name: 'supplies',
  authenticate, model, storage, business,
})
```

The tool call `getStock({ warehouseId: 'W1', sku: 'USB' })` sends `GET /stock/W1?product_code=USB`. With the reply below, the tool returns `{ warehouseId: 'W1', sku: 'USB', available: 8, revision: 3 }` and drops the internal note.

```json
{
  "code": 0,
  "data": {
    "items": [
      { "site": "W1", "product_code": "USB", "free_qty": 8, "revision": 3, "note": "internal" }
    ]
  }
}
```

- Both `params` and `fields` map SDK names on the left to service names on the right. Omitted mappings preserve the original names. Avoid collisions and use the expected types and monetary units. Inspect the contract with `dsh-app business inventory --json`.
- `success` compares a field in the original reply by strict equality before `responsePath` selects the data. Both paths support up to eight dot-separated object keys. An array of records must contain exactly one matching business key. Handle aggregation and pagination in the business service.
- Reads use GET. Writes use fixed POST paths and require `reviewer` and a `receiptPath` containing the original key. After approval, the sample POST returns `{ "doc_id": "R-42" }`. The receipt GET returns `{ "status": "completed", "output": { "doc_id": "R-42" } }` or uses `reference` inside `output`. The [standard receipt envelope](business.en.md#businesshttp) is independent of the POST's `success` and `responsePath`.
- `authorize(who, operation, input)` and `reviewer(who, operation, input, review)` use SDK field names. Supply tokens, identities and review policies on the server. The service must check the applicant, permissions, quantity and revision in the write transaction and record the receipt by `Idempotency-Key`. If the result is unknown, look up that key without repeating the POST.

## Approval policy and business idempotency key

`defineConnector` (and the direct `businessTools`/`businessBindings` helpers) accepts `required` and `idempotencyKey` at the top level, or as `approval: { required, idempotencyKey }`. The nested `approval` object accepts only those two keys; do not specify the same option in both forms; invalid declarations or callbacks return `INVALID_INPUT`. `required` defaults to `true`. This configuration is new in this source tree and is not in the published `0.12.0` package.

- `required` is `true` (default): writes take the approval path and use the durable approval workflow's key; the `idempotencyKey` callback is validated but not called.
- `required` is `false` or a predicate (`(input) => boolean | Promise<boolean>`) returns `false` for the input: the write executes **directly**, with no durable approval record; the business key returned by `idempotencyKey(input, who)` derives `sha256(['business', tenant, scope, tool, businessKey])` as the idempotency key and a UUID-shaped run ID. A retry with the same business key writes once; different business keys with the same arguments write separately.
- A direct write without `idempotencyKey` keeps the args-hash fallback and emits `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` once per scope+tool in development; `NODE_ENV=production` is silent. Two legitimate same-args writes can merge; give each direct write a stable business key.
- The approval path and the direct path use different key derivations; do not mix them. The downstream service commits the write and receipt atomically under `Idempotency-Key`.

Examples: [procurement-feishu template](../examples/templates/procurement-feishu.md) (passes `idempotencyKey: ({ quoteId }) => quoteId`; the default `required` stays `true`) and [tool approval](tool-approval.en.md). See [tool approval](tool-approval.en.md) for the full business-key semantics and value restrictions.

## Generate a mapping from OpenAPI

Build the source with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and run this command at the repository root. Choose a new output file. The example uses a [local OpenAPI document](../examples/business/mapping.openapi.json) and [field aliases](../examples/business/mapping.aliases.json).

```sh
node dist/cli.js add business examples/business/mapping.openapi.json \
  --select getStock=lookup reserveStock=reserve:receipt \
  --mapping examples/business/mapping.aliases.json \
  --output operations.json
```

Use `operation=getId` for a read. A write requires an explicit `operation=postId:receiptGetId` pair. The receipt GET must accept one string path parameter, replaced by `{idempotencyKey}` in the mapping. Omit `--mapping` for identical field names. The generator reuses [OpenAPI](openapi-tools.en.md) request restrictions and checks the number and scalar types of the selected parameters. POST bodies must be flat JSON objects. The generator recognizes common GET envelopes such as `data.items`. Review custom response paths and write response formats yourself.

Generation reads local JSON only. It never contacts your services or grants write access. Check the paths, names, monetary units and receipt semantics, then keep the file on the server. Replace the inline `operations` above with the generated object.

```js
import operations from './operations.json' with { type: 'json' }

const business = defineConnector({ baseURL, token, authorize, reviewer, operations })
```

Use [custom businessTools callbacks](business.en.md#businesstools) for nested requests, custom signing or nonstandard receipts.
