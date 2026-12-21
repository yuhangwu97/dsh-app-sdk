// Compare per-run overhead with fixed local answers. No external model or network service.
import assert from 'node:assert/strict'
import { createAgent } from '../dist/index.js'
import { createTenantGateway } from '../dist/gateway/index.js'

const principal = { tenant: 'demo', user: 'reader' }
const config = { model: { script: () => 'ok' } }
const agent = createAgent(config)
const gateway = createTenantGateway({
  authenticate: () => principal,
  tenants: [{ tenant: principal.tenant, agent: config }],
})
const calls = {
  agent: () => agent.run('hello', principal),
  gateway: () => gateway.run('demo', 'hello'),
}
const timings = { agent: [], gateway: [] }
for (let i = 0; i <= 7; i++) {
  // Warm up once, then alternate which path goes first.
  for (const key of i % 2 ? ['gateway', 'agent'] : ['agent', 'gateway']) {
    const start = performance.now()
    const result = await calls[key]()
    const elapsed = Math.round(performance.now() - start)
    assert.equal(result.text, 'ok')
    assert.equal(result.modelCalls, 1)
    if (i) timings[key].push(elapsed)
  }
}
for (const [name, ms] of Object.entries(timings)) {
  console.log(JSON.stringify({ name, ms, medianMs: ms.toSorted((a, b) => a - b)[3] }))
}
