import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'

// In a service, authenticate the applicant and reviewer separately and supply a durable store.
export function expenseFlow(store, issue) {
  return durableWorkflow({
    name: 'expenses',
    version: '1',
    store,
    authorize: ({ owner }) => owner.tenant === 'demo' && owner.user === 'staff',
  })
    .step('validate', ({ cents }) => {
      if (!Number.isSafeInteger(cents) || cents < 1) throw Error('Invalid expense')
      return { cents, currency: 'CNY' }
    })
    .approval(
      'finance',
      (draft, { owner, reviewer, decision }) =>
        reviewer.tenant === owner.tenant &&
        reviewer.user === 'finance' &&
        reviewer.user !== owner.user &&
        (decision === 'reject' || draft.cents <= 100000),
    )
    .step('record', async (draft, { checkAccess, idempotencyKey }) => {
      await checkAccess()
      return issue(draft, idempotencyKey)
    })
}
if (import.meta.main) {
  const decision = process.argv[2] || 'pending'
  if (!['approve', 'reject', 'pending'].includes(decision))
    throw Error('Use approve, reject or pending')
  const owner = { tenant: 'demo', user: 'staff' }
  const reviewer = { tenant: 'demo', user: 'finance' }
  const ledger = new Map()
  const store = memoryCheckpointStore()
  const flow = expenseFlow(store, (draft, key) => {
    if (!ledger.has(key)) ledger.set(key, draft)
    return ledger.get(key)
  })
  const run = 'travel-41'
  let state = await flow.start(run, { cents: 8800 }, owner)
  if (decision !== 'pending')
    state = await flow.review(run, owner, { step: 'finance', reviewer, decision })
  console.log(JSON.stringify({ status: state.status, recorded: ledger.size }))
}
