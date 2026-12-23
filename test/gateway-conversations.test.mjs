import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const owner = { tenant: 'shop', user: 'owner' }
const session = 'owner-session'
// Minimal historical knowledge adapter: revalidates the passages behind saved answers.
const knowledge = {
  revalidateHistory: true,
  bindingId: 'binding-1',
  async search() { return [{ id: 'returns', revision: '1', text: '七天可退' }] },
}
const answer = JSON.stringify({ answer: '七天可退', citations: [1] })

/**
 * A store whose compareAndSwap resolves the current gate once a target turn reaches
 * a persisted status. This lets a test hold per-turn authorization open until the
 * concurrent conversation execution has committed its row, deterministically
 * exercising the reload-after-authorization path.
 */
function gatedStore(targets) {
  const base = memoryCheckpointStore()
  let gate = Promise.withResolvers()
  return {
    get gate() { return gate },
    reset() { gate = Promise.withResolvers(); return gate },
    async read(key) { return base.read(key) },
    async compareAndSwap(key, expected, next) {
      const changed = await base.compareAndSwap(key, expected, next)
      if (changed && typeof next === 'string') {
        try {
          const row = JSON.parse(next)
          const turns = Array.isArray(row?.turns) ? row.turns : []
          if (turns.some(turn => targets.some(target => turn.id === target.id && turn.status === target.done)))
            gate.resolve()
        } catch { /* not a conversation row */ }
      }
      return changed
    },
  }
}

async function call(port, body) {
  const response = await fetch(`http://127.0.0.1:${port}/v1/conversations`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('conversation acknowledgement is the current stored turn with complete per-turn authorization', async () => {
  const authorizations = []
  const gated = gatedStore([{ id: 'turn-1', done: 'completed' }])
  const app = await createApp({
    preset: 'assistant',
    tenant: 'shop',
    authenticate: (token) => token === session ? owner : null,
    model: { script: scripted(answer) },
    knowledge,
    storage: gated,
    conversations: {
      authorize: async (_who, _thread, turn) => {
        authorizations.push(turn)
        // Hold authorization open while the concurrent execution commits the answer.
        if (turn && turn.id === 'turn-1' && turn.status === 'running') await gated.gate.promise
        return true
      },
    },
  })
  try {
    const server = await app.listen(0)
    const { port } = server.address()
    const sent = await call(port, { op: 'send', thread: 't1', turnId: 'turn-1', input: '退货期限' })
    assert.equal(sent.status, 200)
    const turn = sent.body.turns.find(t => t.id === 'turn-1')
    // The acknowledgement reflects the stored row after the execution committed.
    assert.equal(turn.status, 'completed')
    assert.equal(turn.text, '七天可退')
    assert.deepEqual(turn.citations, [{ id: 'returns', revision: '1' }])
    // Per-turn authorization saw the complete persisted turn (citations included),
    // never a synthetic pre-update turn with fields stripped.
    assert.ok(
      authorizations.some(t => t && t.id === 'turn-1' && t.status === 'completed' &&
        Array.isArray(t.citations) && t.citations.length === 1),
      'authorize never saw the persisted completed turn: ' + JSON.stringify(authorizations),
    )
    const read = await call(port, { op: 'read', thread: 't1', turnId: 'turn-1' })
    assert.equal(read.status, 200)
    assert.equal(read.body.turns[0].status, 'completed')
    assert.equal(read.body.turns[0].text, '七天可退')
  } finally {
    await app.close()
  }
})

test('a waiting-input turn is returned and authorized with its persisted question after send', async () => {
  const authorizations = []
  const gated = gatedStore([{ id: 'turn-2', done: 'waiting_input' }, { id: 'turn-2', done: 'completed' }])
  const app = await createApp({
    preset: 'assistant',
    tenant: 'shop',
    authenticate: (token) => token === session ? owner : null,
    model: { script: scripted(answer) },
    knowledge,
    storage: gated,
    conversations: {
      authorize: async (_who, _thread, turn) => {
        authorizations.push(turn)
        // Hold authorization open while the concurrent execution persists the turn.
        if (turn && turn.id === 'turn-2' && turn.status === 'running') await gated.gate.promise
        return true
      },
      prepare: async ({ answers }) => {
        if (answers) return undefined
        return {
          question: {
            title: '请补充订单号',
            fields: [{ name: 'orderId', label: '订单号', type: 'text', required: true }],
          },
        }
      },
    },
  })
  try {
    const server = await app.listen(0)
    const { port } = server.address()
    const sent = await call(port, { op: 'send', thread: 't2', turnId: 'turn-2', input: '申请退货' })
    assert.equal(sent.status, 200)
    const turn = sent.body.turns.find(t => t.id === 'turn-2')
    assert.equal(turn.status, 'waiting_input')
    assert.equal(turn.text, '请补充订单号')
    assert.equal(turn.question?.title, '请补充订单号')
    assert.deepEqual(turn.question?.fields, [
      { name: 'orderId', label: '订单号', type: 'text', required: true },
    ])
    assert.ok(
      authorizations.some(t => t && t.id === 'turn-2' && t.status === 'waiting_input' &&
        t.question?.title === '请补充订单号'),
      'authorize never saw the persisted waiting-input question: ' + JSON.stringify(authorizations),
    )

    // Answering the form runs the model and acknowledges the completed current row.
    gated.reset()
    const question = turn.question
    const answered = await call(port, {
      op: 'answer', thread: 't2', turnId: 'turn-2', questionId: question.id,
      answers: { orderId: 'A41' },
    })
    assert.equal(answered.status, 200)
    const done = answered.body.turns.find(t => t.id === 'turn-2')
    assert.equal(done.status, 'completed')
    assert.equal(done.text, '七天可退')
    assert.equal(done.question, undefined)
    assert.ok(
      authorizations.some(t => t && t.id === 'turn-2' && t.status === 'completed' &&
        t.text === '七天可退'),
      'authorize never saw the complete answered turn: ' + JSON.stringify(authorizations),
    )
  } finally {
    await app.close()
  }
})
