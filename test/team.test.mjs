import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AppError,
  createAgent,
  createAgentTeam,
  createMemory,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  estimateTokenCost,
} from '@yuhangwu97/dsh-app-sdk/governance'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const who = { tenant: 'blue', user: 'alice' }
const delegate = { tool: 'delegate', args: { specialist: 'orders', task: 'lookup A41' } }
const lookup = { tool: 'order_info', args: { id: 'A41' } }
const model = (...steps) => ({ script: scripted(...steps) })
function options(execute = () => 'secret shipping data') {
  const orders = tool({
    name: 'order_info',
    description: 'Read your order',
    input: z.object({ id: z.string() }),
    output: z.string(),
    authorize: (p, v) => p.tenant === 'blue' && p.user === 'alice' && v.id === 'A41',
    execute,
  })
  return {
    supervisor: { model: model(delegate, 'answer') },
    specialists: [
      {
        name: 'orders',
        description: 'order status',
        agent: {
          tools: [orders],
          model: model(lookup, 'private result'),
          requiredTools: ['order_info'],
        },
      },
    ],
    requiredSpecialists: ['orders'],
    authorize: () => true,
  }
}

test('team scopes identities, tool inventories, receipts and usage to one request', async () => {
  const seen = [],
    traces = []
  const config = options((data, { principal }) => {
    seen.push(principal)
    return 'secret shipping data'
  })
  let childMessages, childTools, supervisorTools
  config.specialists[0].agent.model.script = (req, i) => {
    childMessages = JSON.stringify(req.messages)
    childTools = req.tools.map((t) => t.name)
    return i === 0 ? lookup : 'private result'
  }
  config.supervisor.model.script = (req, i) => {
    supervisorTools = req.tools.map((t) => t.name)
    return i === 0 ? delegate : 'answer'
  }
  const team = createAgentTeam({
    ...config,
    maxModelCalls: 4,
    maxDelegations: 1,
    onTrace: (t) => traces.push(t),
  })
  config.specialists[0].agent.tools.length = 0
  const result = await team.run('hidden supervisor instructions', who)
  assert.deepEqual(seen, [who])
  assert.deepEqual(childTools, ['order_info'])
  assert.deepEqual(supervisorTools, ['delegate'])
  assert.match(childMessages, /lookup A41/)
  assert.doesNotMatch(childMessages, /hidden supervisor/)
  assert.equal(result.text, 'answer')
  assert.deepEqual(result.receipts, ['delegate'])
  assert.deepEqual(result.delegations[0].receipts, ['order_info'])
  assert.equal(result.modelCalls, 4)
  assert.equal(result.usage.totalTokens, 60)
  assert.equal(result.trace.modelCalls, 2)
  assert.equal(result.delegations[0].trace.modelCalls, 2)
  assert.deepEqual(
    traces.map((t) => t.role),
    ['specialist', 'supervisor'],
  )
  assert.equal(traces[0].parentSpanId, traces[1].spanId)
  assert.equal(traces[0].traceId, traces[1].traceId)
  assert.deepEqual(
    traces[0].operations.map((op) => op.tool ?? op.kind),
    ['model', 'order_info', 'model'],
  )
  assert.ok(traces.every((t) => t.status === 'succeeded' && t.durationMs > 0))
  assert.doesNotMatch(
    JSON.stringify(result),
    /alice|blue|A41|shipping|private result|hidden supervisor/,
  )
  await assert.rejects(team.run('other tenant', { ...who, tenant: 'red' }), { code: 'DENIED' })
  assert.equal(seen.length, 1)
})

test('required specialists, assignment policy and shared budgets fail closed', async () => {
  let reads = 0
  const config = options(() => {
    reads++
    return 'ok'
  })
  for (const [overrides, code] of [
    [{ supervisor: { model: model('skip') } }, 'MISSING_RECEIPT'],
    [{ authorize: () => false }, 'DENIED'],
    [{ maxModelCalls: 1 }, 'MODEL_LIMIT'],
    [
      {
        supervisor: { model: model({ ...delegate, args: { ...delegate.args, tenant: 'green' } }) },
      },
      'INVALID_INPUT',
    ],
  ]) {
    await assert.rejects(createAgentTeam({ ...config, ...overrides }).run('go', who), { code })
  }
  assert.equal(reads, 0)
  await assert.rejects(
    createAgentTeam({
      ...config,
      maxDelegations: 1,
      supervisor: { model: model(delegate, delegate, 'done') },
    }).run('go', who),
    { code: 'DELEGATION_LIMIT' },
  )
  assert.equal(reads, 1)
})

test('revocation mid-tool prevents the next specialist and supervisor model turns', async () => {
  const traces = []
  let allowed = true
  const team = createAgentTeam({
    ...options(() => {
      allowed = false
      return 'secret shipping data'
    }),
    authorize: async () => allowed,
    onTrace: (t) => traces.push(t),
  })
  await assert.rejects(team.run('go', who), { code: 'DENIED' })
  assert.deepEqual(
    traces.map((t) => [t.role, t.modelCalls, t.status]),
    [
      ['specialist', 1, 'failed'],
      ['supervisor', 1, 'failed'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(traces), /shipping|alice|A41/)
})

test('tenant chat can delegate without automatically retaining the supervisor response', async () => {
  const memory = createMemory()
  const team = createAgentTeam(options())
  let active = true
  const gateway = createTenantGateway({
    authenticate: (s) => (active && s === 'login' ? who : null),
    tenants: [
      {
        tenant: who.tenant,
        agent: {},
        team,
        memory,
        chatWith: 'team',
        retain: ({ input }) => ({ user: input }),
      },
    ],
  })
  const result = await gateway.chat('login', 'ticket', 'check order')
  assert.equal(result.text, 'answer')
  assert.deepEqual((await memory.read(who, 'ticket')).turns, [{ user: 'check order' }])
  active = false
  await assert.rejects(gateway.team('login', 'go'), { code: 'DENIED' })
})

test('cancellation during specialist work joins the child and skips more model calls', async () => {
  const traces = [],
    stop = new AbortController()
  const team = createAgentTeam({
    ...options(() => {
      stop.abort()
      return 'never delivered'
    }),
    onTrace: (t) => traces.push(t),
  })
  await assert.rejects(team.run('go', who, stop.signal), { code: 'ABORTED' })
  assert.equal(traces.length, 2)
  assert.ok(traces.every((t) => t.status === 'cancelled' && t.modelCalls === 1))
})

test('invalid team policy is rejected before any DSH process starts', () => {
  const config = options()
  for (const override of [
    { maxDelegations: -1 },
    { maxModelCalls: 0 },
    { timeoutMs: Infinity },
    { specialists: [] },
    { specialists: [...config.specialists, ...config.specialists] },
    { requiredSpecialists: ['unknown'] },
    { supervisor: { tools: [{ ...config.specialists[0].agent.tools[0], name: 'delegate' }] } },
  ])
    assert.throws(() => createAgentTeam({ ...config, ...override }), { code: 'INVALID_INPUT' })
})

test('standalone trace observers cannot alter return values or fail a run', async () => {
  const agent = createAgent({
    model: model('ok'),
    onTrace: async (trace) => {
      trace.usage.totalTokens = 0
      trace.operations.length = 0
      throw Error('sink failed')
    },
  })
  const result = await agent.run('go', who)
  assert.equal(result.usage.totalTokens, 15)
  assert.equal(result.trace.operations.length, 1)
  assert.equal(result.trace.role, 'agent')
})
test('rate calculation handles missing cache telemetry and rejects inconsistent inputs', () => {
  const rates = { inputPerMillion: 2, outputPerMillion: 4 }
  const discounted = { ...rates, cachedInputPerMillion: 1 }
  const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: null }
  assert.equal(estimateTokenCost(null, rates), null)
  assert.equal(estimateTokenCost(usage, rates), 240 / 1e6)
  assert.equal(estimateTokenCost(usage, discounted), null)
  assert.equal(estimateTokenCost({ ...usage, cacheReadTokens: 20 }, discounted), 220 / 1e6)
  assert.throws(() => estimateTokenCost({ ...usage, totalTokens: 109 }, rates), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => estimateTokenCost(usage, { ...rates, inputPerMillion: -1 }), {
    code: 'INVALID_INPUT',
  })
})

test('a completed model call is counted when the last access check denies the answer', async () => {
  const traces = []
  let allowed = true
  const agent = createAgent({
    model: {
      script: () => {
        allowed = false
        return 'withheld'
      },
    },
    checkAccess: async () => {
      if (!allowed) throw new AppError('DENIED')
    },
    onTrace: (t) => traces.push(t),
  })
  await assert.rejects(agent.run('go', who), { code: 'DENIED' })
  assert.equal(traces[0].status, 'failed')
  assert.equal(traces[0].usage.totalTokens, 15)
  assert.doesNotMatch(JSON.stringify(traces), /withheld/)
})
test('revoking delegation during retention blocks the write and delivery', async () => {
  const memory = createMemory()
  let allowed = true
  const team = createAgentTeam({ ...options(), authorize: () => allowed })
  const gateway = createTenantGateway({
    authenticate: () => who,
    tenants: [
      {
        tenant: who.tenant,
        agent: {},
        team,
        memory,
        chatWith: 'team',
        retain: async ({ input, text }) => {
          allowed = false
          return { user: input, assistant: text }
        },
      },
    ],
  })
  await assert.rejects(gateway.chat('login', 'case', 'order'), { code: 'DENIED' })
  assert.deepEqual((await memory.read(who, 'case')).turns, [])
})

test('two concurrent requests share a team definition but never share budgets, task text or trace IDs', async () => {
  const team = createAgentTeam({
    supervisor: {
      model: {
        script(req, i) {
          const tag = JSON.stringify(req.messages).includes('north') ? 'north' : 'south'
          return i === 2
            ? tag
            : { tool: 'delegate', args: { specialist: i === 0 ? 'tax' : 'stock', task: tag } }
        },
      },
    },
    specialists: ['tax', 'stock'].map((name) => ({
      name,
      description: name,
      agent: { model: model('ok') },
    })),
    requiredSpecialists: ['tax', 'stock'],
    maxDelegations: 2,
    maxModelCalls: 5,
    authorize: (p, { task }) => task === p.tenant,
  })
  const rows = await Promise.all(
    ['north', 'south'].map((tenant) => team.run(tenant, { tenant, user: 'same' })),
  )
  assert.notEqual(rows[0].trace.traceId, rows[1].trace.traceId)
  assert.deepEqual(
    rows.map((r) => r.text),
    ['north', 'south'],
  )
  for (const row of rows) {
    assert.deepEqual(
      row.delegations.map((d) => d.specialist),
      ['tax', 'stock'],
    )
    assert.equal(new Set(row.delegations.map((d) => d.trace.spanId)).size, 2)
    assert.ok(row.delegations.every((d) => d.trace.parentSpanId === row.trace.spanId))
    assert.equal(row.modelCalls, 5)
    assert.equal(row.usage.totalTokens, 75)
  }
})
