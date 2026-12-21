import assert from 'node:assert/strict'
import { dag } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk/governance'
import { createSupportGateway } from './server.mjs'

// The demo uses the same scripted models and two DSH plugins as the loopback server.
const gateway = await createSupportGateway({ plugins: true })
const session = 'demo-session'
const thread = 'returns'
const user = { tenant: 'shop', user: 'lin' }
await gateway.chat(session, thread, 'Remember order A41')

// Read the policy and check the remembered order independently. No automatic retries
// on chat, which may write memory. This example only prepares a draft for review.
const flow = dag({ concurrency: 2 })
  .node('policy', [], ({ signal }) =>
    gateway.ask(session, 'returns', 'How long is the return window?', signal),
  )
  .node('delivery', [], ({ signal }) =>
    gateway.chat(session, thread, 'How long do I have left?', signal),
  )
  .node('draft', ['policy', 'delivery'], ({ deps: { policy, delivery } }) => ({
    text: policy.answer + ' ' + delivery.text,
    citations: policy.citations,
  }))

const {
  results: { draft, delivery },
  trace,
} = await flow.run(null, user)
const [specialist] = delivery.delegations
assert.deepEqual(specialist.receipts, ['lookup_order'])
assert.deepEqual(specialist.executedTools, ['lookup_order', 'evaluate_expression'])
assert.ok(draft.text.includes('4 days left'))
assert.ok(draft.citations.length > 0)
console.log(draft)
console.table(trace)
console.log({
  teamCalls: delivery.modelCalls,
  teamTokens: delivery.usage?.totalTokens,
  // Illustrative rates and synthetic token counts for the delivery node only.
  exampleCost: estimateTokenCost(delivery.usage, { inputPerMillion: 1, outputPerMillion: 2 }),
})
