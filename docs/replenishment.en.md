# Inventory replenishment

**Available in v0.8.0+**. Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). Run `npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent` or [download the project ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)), extract it and enter `dsh-replenishment`. The demo includes a local HTTP service, scripted model and simulated reviewers with zero model keys required.

```sh
npm install --ignore-scripts
npm start
npm start -- purchase
npm start -- chat
```

Alternatively, generate the project from the root of a main checkout, then run the install and start commands above.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init replenishment ./restock-agent
cd restock-agent
```

Each invocation resets the fixtures. See `app.mjs` for the entry point and `replenishment-demo.mjs` for the directory, field mapping and ledger. The repository sources are `examples/templates/replenishment.mjs` and `examples/templates/replenishment-demo.mjs`.

| Argument | Decision and observable result |
| --- | --- |
| Default | EAST needs eight units. WEST has 20. After keeper approval the balances are 10 and 12, with receipt `TRANSFER-001`. |
| `purchase` | WEST has 11. A quote for 20000 cents fits the 100000 cent budget. Buyer and finance approve in order, creating request `PO-001`. Receiving goods is a later event. |
| `small` | A quote of exactly 10000 cents needs buyer approval only. It creates request `PO-001`. |
| `chat`, `assign` | Read the receipt on the original turn or transfer review to another eligible keeper. |
| `enough`, `budget` | Return `sufficient` or `over_budget` without an approval. |
| `reject`, `withdraw`, `revoked`, `conflict` | Rejection, withdrawal, revoked access or a stock change prevents the write. |
| `lost-reply`, `timeout`, `manual` | The service commits before disconnecting or timing out. The first two modes query the receipt automatically. In the last mode the final reviewer reconciles it. |
| `duplicate`, `restart` | Retrieve the existing request or recreate the app after buyer approval and continue with finance. The restart demo shares in-memory storage in one process. |

## stockReplenishment

Extend an existing `office` app. The host supplies tenant, authentication, model, storage, [directory policies](office-identity.en.md), [business connector](connector-mapping.en.md) and a trusted quote function. Optionally validate the policy up front with `stockReplenishment(options)`.

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'office', name: 'replenishment', tenant, authenticate, model, storage,
  business, identity,
  replenishment: {
    warehouseId: 'EAST', minimum: 10, sources: ['WEST'],
    costCenter: 'SALES', quote,
  },
  inbox: { routes: {
    transferStock: ['keeper'],
    requestPurchase: [
      { upToCents: 10000, reviewers: ['buyer'] },
      { reviewers: ['buyer', 'finance'] },
    ],
  } },
})
```

Enable `getStock`, `getBudget`, `transferStock` and `requestPurchase`. Both writes require receipt lookup by idempotency key. The planner checks authorized locations in `sources` order and picks the first one that can fill the entire gap while retaining its reserve. Set `reserves: { WEST: 12 }` to override the default `minimum` for a location. If no single location qualifies, the planner requests a purchase for the full shortage.

`quote(demand, context)` returns the original `sku`, `warehouseId`, `costCenter` and `quantity` plus a trusted `quoteId` and positive integer `totalCents`. The buyer reviews amounts up to 10000 cents. Larger amounts also require finance approval. The planner recalculates before final approval. If stock revisions, quotes or the plan change, investigate `REVISION_CONFLICT`, withdraw the pending request and submit a fresh one.

## app.replenish

Trigger one SKU from a server-side event or button without a model call.

```ts
const result = await app.replenish(session, { sku: 'USB-C', requestId: 'restock-001' })
if ('runId' in result) console.log(result.runId, result.status)
else console.log(result.status, result.shortage)
```

Once an approval exists, the same tenant, app, requester and request ID retrieve it. Reusing the ID for another SKU conflicts. Read-only outcomes do not reserve an ID. In chat the model selects a SKU through `replenishStock({ sku })` and the server chooses the write. Track progress on the original conversation or through `client.inbox`. Use a fresh business request ID for a new request.

Replace the simulated services and reviewers and configure persistent storage before deployment. Within the write transaction, the downstream service must enforce stock, quote, budget and business uniqueness constraints, deduplicate by `Idempotency-Key` and retain receipts. For unknown outcomes, query the original receipt. See [inbox and recovery](inbox.en.md) and [six domain templates](business-templates.en.md).
