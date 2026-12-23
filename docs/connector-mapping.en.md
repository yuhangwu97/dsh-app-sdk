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
