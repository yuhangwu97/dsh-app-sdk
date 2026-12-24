import assert from 'node:assert/strict'
import test from 'node:test'
import { markdownKnowledge, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

function sessions() {
  return new Map([
    ['alice', { tenant: 'a', user: 'same' }],
    ['bob', { tenant: 'b', user: 'same' }],
  ])
}

test('same user ID and source revision cannot cross a tenant boundary, even in concurrent runs', async () => {
  const users = sessions()
  const knowledge = markdownKnowledge()
  const seen = []
  const tenants = ['a', 'b'].map((tenant) => {
    const marker = 'PRIVATE_' + tenant
    knowledge.upsert({ tenant, id: 'manual', revision: '1', markdown: 'label ' + marker })
    return {
      tenant,
      knowledge,
      agent: {
        model: {
          script(request) {
            seen.push([tenant, JSON.stringify(request.messages)])
            return JSON.stringify({ answer: marker, citations: [1] })
          },
        },
      },
    }
  })
  const gateway = createTenantGateway({ tenants, authenticate: (s) => users.get(s) })
  const results = await Promise.all(['alice', 'bob'].map((s) => gateway.ask(s, 'label', 'value?')))
  assert.deepEqual(
    results.map((x) => x.answer),
    ['PRIVATE_a', 'PRIVATE_b'],
  )
  assert.equal(seen.length, 2)
  for (const [tenant, context] of seen) {
    assert.ok(context.includes('PRIVATE_' + tenant))
    assert.ok(!context.includes(tenant === 'a' ? 'PRIVATE_b' : 'PRIVATE_a'))
  }
  await assert.rejects(gateway.search({ tenant: 'a', user: 'same' }, 'label'), { code: 'DENIED' })
})

test('credential reassignment between model and tool blocks the business handler', async () => {
  const users = sessions()
  let invoked = false
  const read = tool({
    name: 'lookup',
    description: 'test',
    input: z.object({}),
    output: z.string(),
    authorize: () => true,
    execute: () => {
      invoked = true
      return 'unexpected'
    },
  })
  const agent = {
    tools: [read],
    model: {
      script: (_req, i) => {
        users.set('alice', users.get('bob'))
        return i === 0 ? { tool: 'lookup', args: {} } : 'ok'
      },
    },
  }
  const gateway = createTenantGateway({
    authenticate: (s) => users.get(s),
    tenants: [{ tenant: 'a', agent }],
  })
  await assert.rejects(gateway.run('alice', 'test'), { code: 'DENIED' })
  assert.equal(invoked, false)
})

test('revocation during lookup withholds its output from further model requests', async () => {
  const users = sessions()
  const read = tool({
    name: 'lookup',
    description: 'read',
    input: z.object({}),
    output: z.string(),
    authorize: () => true,
    execute: () => {
      users.delete('alice')
      return 'hidden'
    },
  })
  let calls = 0
  const steps = [{ tool: 'lookup', args: {} }, 'not reached']
  const agent = {
    tools: [read],
    model: {
      script: (_request, index) => {
        calls++
        return steps[index] ?? 'No more scripted steps'
      },
    },
  }
  const gateway = createTenantGateway({
    authenticate: (s) => users.get(s),
    tenants: [{ tenant: 'a', agent }],
  })
  await assert.rejects(gateway.run('alice', 'test'), { code: 'DENIED' })
  assert.equal(calls, 1)
})

test('load limits apply to one tenant and release after failure', async () => {
  const users = sessions()
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const knowledge = {
    async search(query, who) {
      if (query === 'hold') {
        started.resolve()
        await release.promise
        throw Error('boom')
      }
      return [{ id: 'room', revision: '1', text: who.tenant, extra: 'private' }]
    },
  }
  const gateway = createTenantGateway({
    authenticate: (s) => users.get(s),
    tenants: ['a', 'b'].map((tenant) => ({
      tenant,
      agent: {},
      knowledge,
      maxConcurrent: 1,
    })),
  })
  const task = gateway.search('alice', 'hold')
  await started.promise
  await assert.rejects(gateway.search('alice', 'test'), { code: 'TENANT_BUSY' })
  assert.deepEqual(await gateway.search('bob', 'test'), [{ id: 'room', revision: '1', text: 'b' }])
  release.resolve()
  await assert.rejects(task, /boom/)
  assert.deepEqual(await gateway.search('alice', 'test'), [{ id: 'room', revision: '1', text: 'a' }])
})

test('duplicate policy, unmapped tenant and authentication failures fail closed', async () => {
  const rule = { tenant: 'a', agent: {} }
  assert.throws(() => createTenantGateway({ tenants: [rule, rule], authenticate: () => null }), {
    code: 'INVALID_INPUT',
  })
  for (const authenticate of [
    () => sessions().get('bob'),
    () => null,
    () => {
      throw Error('sensitive service details')
    },
  ]) {
    const g = createTenantGateway({ tenants: [rule], authenticate })
    await assert.rejects(gatewayCall(g), { code: 'DENIED', message: 'DENIED' })
  }
  function gatewayCall(g) {
    return g.run('token', 'hey')
  }
})

test('revoking even an uncited source suppresses the whole answer', async () => {
  const knowledge = markdownKnowledge()
  for (const id of ['a', 'b'])
    knowledge.upsert({ tenant: 'a', id, revision: '1', markdown: 'lab room ' + id })
  const agent = {
    model: {
      script: () => {
        knowledge.remove('a', 'b', '1')
        return JSON.stringify({ answer: 'lab room b', citations: [1] })
      },
    },
  }
  const gateway = createTenantGateway({
    authenticate: (s) => sessions().get(s),
    tenants: [{ tenant: 'a', agent, knowledge }],
  })
  await assert.rejects(gateway.ask('alice', 'lab', 'which room?'), { code: 'INSUFFICIENT_EVIDENCE' })
})

test('loss of document access after search stops the first model call', async () => {
  let reads = 0,
    calls = 0
  const knowledge = {
    async search() {
      return reads++ === 0 ? [{ id: 'room', revision: '1', text: 'lab room a' }] : []
    },
  }
  const agent = {
    model: {
      script: () => {
        calls++
        return 'unreachable'
      },
    },
  }
  const gateway = createTenantGateway({
    authenticate: (s) => sessions().get(s),
    tenants: [{ tenant: 'a', agent, knowledge }],
  })
  await assert.rejects(gateway.ask('alice', 'lab', 'which room?'), { code: 'INSUFFICIENT_EVIDENCE' })
  assert.equal(calls, 0)
})

test('reassignment during asynchronous authorization prevents execution', async () => {
  const users = sessions()
  let invoked = false
  const read = tool({
    name: 'lookup',
    description: 'test',
    input: z.object({}),
    output: z.string(),
    authorize: async () => {
      users.set('alice', users.get('bob'))
      return true
    },
    execute: () => {
      invoked = true
      return 'unexpected'
    },
  })
  const agent = { tools: [read], model: { script: scripted({ tool: 'lookup', args: {} }, 'ok') } }
  const gateway = createTenantGateway({
    authenticate: (s) => users.get(s),
    tenants: [{ tenant: 'a', agent }],
  })
  await assert.rejects(gateway.run('alice', 'test'), { code: 'DENIED' })
  assert.equal(invoked, false)
})

test('ask uses the configured tenant validator and rechecks the session after validation', async () => {
  const users = sessions()
  const knowledge = markdownKnowledge()
  knowledge.upsert({ tenant: 'a', id: 'returns', markdown: 'Returns within 7 days', revision: '1' })
  const agent = { model: { script: scripted('{"answer":"30 days","citations":[1]}') } }
  let revoke = false
  const policy = {
    tenant: 'a',
    knowledge,
    agent,
    async validateAnswer({ principal, citations, answer }) {
      if (revoke) {
        users.delete('alice')
        return true
      }
      return principal.tenant === 'a' && citations[0].text.includes(answer)
    },
  }
  const authenticate = (s) => users.get(s)
  const gateway = createTenantGateway({ authenticate, tenants: [policy] })
  policy.validateAnswer = () => true
  const ask = () => gateway.ask('alice', 'returns', 'How long?')
  await assert.rejects(ask(), { code: 'INSUFFICIENT_EVIDENCE' })
  revoke = true
  await assert.rejects(ask(), { code: 'DENIED' })
  assert.throws(() => createTenantGateway({
    authenticate,
    tenants: [{ ...policy, validateAnswer: false }],
  }), { code: 'INVALID_INPUT' })
})
