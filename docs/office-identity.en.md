# Office identity and access

When an employee asks “How much leave do I have?”, the model can call `getLeaveBalance({})`. The server binds `employeeId` from the signed-in employee's directory entry. An employee with access to two warehouses must still specify which warehouse to query.

## enterpriseIdentity

Build the SDK from a checkout containing this feature. Keep the host's `authenticate` function, which validates the session and returns `{ tenant, user }`. The host supplies `directory`, `token`, `storage`, `model` and `authenticate` in this example.

```ts
import { createApp, enterpriseIdentity } from '@yuhangwu97/dsh-app-sdk/app'

const identity = enterpriseIdentity({
  directory: ({ tenant, user }, signal) => directory.lookup(tenant, user, signal),
  grants: {
    getLeaveBalance: ['employee'],
    getBudget: ['employee'],
    getStock: ['employee'],
    reserveStock: ['employee'],
  },
  reviewers: { reserveStock: ['keeper'] },
})

const app = await createApp({
  preset: 'office', name: 'travel', tenant: 'shop',
  authenticate, storage, model, identity,
  business: {
    baseURL: 'https://erp.example.com/ai', token,
    operations: ['getLeaveBalance', 'getBudget', 'getStock', 'reserveStock'],
  },
})
```

The identity policy can supply authorization and review checks for a [shared gateway](business.en.md). If the gateway or custom operation also supplies `authorize` and `reviewer`, both policies must allow the action. Server code can also call `businessTools(options, identity)`. Existing applications without an identity policy keep their explicit authorization callbacks.

## Directory response

```json
{
  "tenant": "shop",
  "user": "lin",
  "active": true,
  "employeeId": "E01",
  "department": "sales",
  "roles": ["employee"],
  "costCenters": ["SALES"],
  "warehouses": ["WH01", "WH02"]
}
```

- Look up both tenant and user on every check. Return `null` for unknown members. Mismatched accounts or tenants, inactive members, errors and timeouts deny access. The default timeout is 3000 ms. Set `timeoutMs` to an integer from 1 through 60000.
- `department` is optional. Supply empty arrays for unavailable warehouses and cost centers. Roles come from a trusted directory. Hosts can apply additional [organization policies](organization.md).
- `grants` lists eligible applicant roles by operation. `reviewers` lists eligible reviewer roles by write operation. Any one listed role meets the role requirement. Missing rules deny access. Reviewers must have distinct account and employee IDs in the same tenant and have access to the relevant warehouses and cost center.
- `employeeId` must identify the applicant. `costCenter` and source `warehouseId` are filled in only when the corresponding list contains exactly one entry. Always supply `targetWarehouseId` explicitly. Both warehouses are checked. Unauthorized identifiers are rejected.
- Binding happens before the initial proposal. Reviews recheck the original snapshot against current permissions. Changes to the directory cannot redirect an existing request to another warehouse. The host or downstream service must check access to individual orders, expenses, invoices and tickets. Enforce revisions and idempotency keys at commit time.

## Try the leave request

From a checkout with dependencies installed, run the commands below. The [leave example](../examples/business/identity.mjs) uses synthetic sessions and a scripted model. Each run starts with five days. Approval reduces that to four, while rejection keeps all five. Replace the simulated decision with an explicit review in the authorized reviewer's own session before deployment.

```sh
npm run build:core
node examples/business/identity.mjs
node examples/business/identity.mjs --reject
```
