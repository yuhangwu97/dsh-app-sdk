// A read-only delivery estimate. Replace the two lookup functions with your own services.
// For persisted runs, approval gates and receipt reconciliation use workflow({ durable: {...} }).
import { AppError, workflow } from '@yuhangwu97/dsh-app-sdk'

const stores = new Map([['demo', { stock: { A41: 2 }, shippingDays: { local: 1, remote: 4 } }]])

const estimate = workflow()
  .step('validate', ({ sku, region, quantity }, { principal }) => {
    const store = stores.get(principal.tenant)
    if (!store) throw new AppError('DENIED')
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      !Object.hasOwn(store.stock, sku) ||
      !Object.hasOwn(store.shippingDays, region)
    )
      throw new AppError('INVALID_INPUT')
    return { store, sku, region, quantity }
  })
  .parallel(
    {
      available: async ({ store, sku, quantity }) => store.stock[sku] >= quantity,
      days: async ({ store, region }) => store.shippingDays[region],
    },
    { concurrency: 2 },
  )
  .branch(
    ({ available }) => available,
    ({ days }) => ({ status: 'in_stock', estimatedDays: days }),
    () => ({ status: 'check_restock' }),
  )

const buyer = { tenant: 'demo', user: 'lin' }
for (const quantity of [1, 3]) {
  console.log(await estimate.run({ sku: 'A41', region: 'local', quantity }, buyer))
}
