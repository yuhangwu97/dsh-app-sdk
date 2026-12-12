import test from 'node:test'
import assert from 'node:assert/strict'
import { tool, z, workflow, textKnowledge, createAgent } from '@yuhangwu97/dsh-app-sdk'

const principal = { tenant: 'A', user: 'learner' }
const ctx = { principal, signal: new AbortController().signal }
const lookup = tool({
  name: 'find',
  description: 'Read',
  input: z.object({ id: z.string().min(2) }),
  output: z.object({ value: z.string() }),
  authorize: (p, data) => p.user === 'learner' && data.id !== 'no',
  execute: ({ id }) => ({ value: id === 'bad' ? 42 : id, secret: 'not exposed' }),
})

test('only schema-approved output reaches the model', async () => {
  assert.deepEqual(JSON.parse(await lookup.invoke({ id: 'ok' }, ctx)), { value: 'ok' })
  await assert.rejects(lookup.invoke({ id: 'bad' }, ctx), { code: 'INVALID_OUTPUT' })
})
test('strict input, non-empty identity and authorization', async () => {
  await assert.rejects(lookup.invoke({ id: 'x' }, ctx), { code: 'INVALID_INPUT' })
  await assert.rejects(lookup.invoke({ id: 'ok', tenant: 'B' }, ctx), { code: 'INVALID_INPUT' })
  await assert.rejects(lookup.invoke({ id: 'ok' }, { ...ctx, principal: {} }), { code: 'DENIED' })
  await assert.rejects(lookup.invoke({ id: 'no' }, ctx), { code: 'DENIED' })
})
test('local retrieval filters tenant and readers before ranking, respects revocation', async () => {
  const readers = ['learner']
  const kb = textKnowledge([
    { id: 'secret', tenant: 'B', revision: '2', text: '申请 政策' },
    { id: 'admin', tenant: 'A', revision: '1', text: '申请 政策', readers: ['admin'] },
    { id: 'public', tenant: 'A', revision: '3', text: '申请', readers },
  ])
  assert.deepEqual(await kb.search('申请 政策', principal, 1), [
    { id: 'public', revision: '3', text: '申请' },
  ])
  readers.length = 0
  assert.deepEqual(await kb.search('申请', principal), [])
  await assert.rejects(kb.search('', principal), { code: 'INVALID_INPUT' })
})
test('typed step order, failures stop the remaining steps', async () => {
  const steps = []
  const flow = workflow()
    .step(async (n) => n + 1)
    .step((n) => {
      if (n < 0) throw Error('stop')
      steps.push(n)
      return n
    })
  assert.equal(await flow.run(2, principal), 3)
  await assert.rejects(flow.run(-5, principal), /stop/)
  await assert.rejects(flow.run(3, principal, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(steps, [3])
})
test('collisions, unknown receipt names, slash commands and pre-cancelled runs fail closed', async () => {
  assert.throws(() => createAgent({ tools: [lookup, lookup] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgent({ requiredTools: ['missing'] }), { code: 'INVALID_INPUT' })
  const agent = createAgent()
  await assert.rejects(agent.run(' /plan', principal), { code: 'INVALID_INPUT' })
  await assert.rejects(agent.run('hi', principal, AbortSignal.abort()), { code: 'ABORTED' })
})

test('citations must be present, accessible at response time and from this retrieval', async () => {
  const { askKnowledge } = await import('@yuhangwu97/dsh-app-sdk')
  const readers = ['learner']
  const knowledge = textKnowledge([
    { tenant: 'A', readers, id: 'real', revision: 'v2', text: 'course Friday' },
    { tenant: 'B', id: 'private', revision: '1', text: 'course confidential' },
  ])
  let calls = 0
  const ask = (n, revoke = false) =>
    askKnowledge(
      {
        knowledge,
        question: 'when?',
        query: 'course',
        agent: {
          async run(prompt) {
            assert.doesNotMatch(prompt, /confidential/)
            if (revoke) readers.length = 0
            calls++
            return { text: JSON.stringify({ answer: 'Friday', citations: [n, n] }) }
          },
        },
      },
      principal,
    )
  assert.deepEqual((await ask(1)).citations, [{ id: 'real', revision: 'v2' }])
  await assert.rejects(ask(2), { code: 'INSUFFICIENT_EVIDENCE' })
  await assert.rejects(ask(1, true), { code: 'INSUFFICIENT_EVIDENCE' })
  await assert.rejects(ask(1), { code: 'INSUFFICIENT_EVIDENCE' })
  assert.equal(calls, 3)
})
