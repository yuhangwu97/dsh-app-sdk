import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createMemory,
  memoryCheckpointStore,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'

const alice = { tenant: 'a', user: 'alice' }
const denied = { code: 'DENIED' }

function gateway(memory, script, retain, authenticate = () => alice, tools = []) {
  return createTenantGateway({
    authenticate,
    tenants: [{ tenant: 'a', memory, retain, agent: { model: { script }, tools } }],
  })
}

test('chat is read-only by default and only the selected thread enters the model', async () => {
  const memory = createMemory()
  const empty = await memory.read(alice, 'course')
  const current = await memory.append(alice, 'course', empty.version, { user: 'saved-history' })
  const seen = []
  const app = gateway(memory, (request) => {
    seen.push(JSON.stringify(request.messages))
    return 'private-reply'
  })
  await app.chat('session', 'course', 'private-request')
  await app.chat('session', 'other', 'follow-up')
  assert.match(seen[0], /saved-history/)
  assert.doesNotMatch(seen[1], /saved-history|private-request|private-reply/)
  assert.deepEqual(await memory.read(alice, 'course'), current)
  assert.deepEqual((await memory.read(alice, 'other')).turns, [])
})

test('the host can retain a summary while omitting original turns and model responses', async () => {
  const memory = createMemory()
  const selected = []
  const seen = []
  const app = gateway(
    memory,
    (request) => {
      seen.push(JSON.stringify(request.messages))
      return 'private-reply'
    },
    async (turn, principal) => {
      selected.push({ turn, principal })
      return turn.input === 'private-request' ? { user: 'approved-summary' } : null
    },
  )
  await app.chat('session', 'course', 'private-request')
  assert.deepEqual(selected[0], {
    turn: { thread: 'course', input: 'private-request', text: 'private-reply' },
    principal: alice,
  })
  const state = await memory.read(alice, 'course')
  assert.deepEqual(state.turns, [{ user: 'approved-summary' }])
  await app.chat('session', 'course', 'next')
  assert.match(seen[1], /approved-summary/)
  assert.doesNotMatch(seen[1], /private-request|private-reply/)
  assert.deepEqual(await memory.read(alice, 'course'), state)
})

test('concurrent chats with the same user and thread in two tenants see separate preferences', async () => {
  const memory = createMemory()
  const seen = new Map()
  const tenants = ['a', 'b'].map((tenant) => ({
    tenant,
    memory,
    agent: {
      model: {
        script(request) {
          seen.set(tenant, JSON.stringify(request.messages))
          return 'done'
        },
      },
    },
  }))
  const sessions = new Map()
  for (const { tenant } of tenants) {
    const who = { tenant, user: 'alice' }
    sessions.set('session-' + tenant, who)
    const current = await memory.read(who, 'chat')
    await memory.setPreference(who, 'chat', current.version, 'style', 'private-style-' + tenant)
  }
  const app = createTenantGateway({ tenants, authenticate: (token) => sessions.get(token) })
  await Promise.all(tenants.map(({ tenant }) => app.chat('session-' + tenant, 'chat', 'question')))
  assert.match(seen.get('a'), /private-style-a/)
  assert.doesNotMatch(seen.get('a'), /private-style-b/)
  assert.match(seen.get('b'), /private-style-b/)
  assert.doesNotMatch(seen.get('b'), /private-style-a/)
})

test('clearing memory during inference blocks the requested tool and prevents retention', async () => {
  const memory = createMemory()
  const initial = await memory.read(alice, 'chat')
  const saved = await memory.append(alice, 'chat', initial.version, { user: 'private-history' })
  let clearing
  let invoked = false
  let retained = false
  const lookup = tool({
    name: 'lookup',
    description: 'test',
    input: z.object({}),
    output: z.string(),
    authorize: () => true,
    execute() {
      invoked = true
      return 'tool-result'
    },
  })
  const app = gateway(
    memory,
    () => {
      clearing = memory.clear(alice, 'chat', saved.version, 'all')
      return { tool: 'lookup', args: {} }
    },
    () => {
      retained = true
      return { user: 'late-write' }
    },
    async () => {
      // Finish the concurrent clear before the next host access check.
      if (clearing) await clearing
      return alice
    },
    [lookup],
  )
  await assert.rejects(app.chat('session', 'chat', 'run lookup'), denied)
  assert.ok(clearing)
  assert.equal(invoked, false)
  assert.equal(retained, false)
  assert.deepEqual((await memory.read(alice, 'chat')).turns, [])
})

test('login revocation during inference withholds the reply and skips retention', async () => {
  const memory = createMemory()
  const initial = await memory.read(alice, 'chat')
  let active = true
  let retained = false
  const app = gateway(
    memory,
    () => {
      active = false
      return 'private-reply'
    },
    () => {
      retained = true
      return { user: 'late-write' }
    },
    () => (active ? alice : null),
  )
  await assert.rejects(app.chat('session', 'chat', 'question'), denied)
  assert.equal(active, false)
  assert.equal(retained, false)
  assert.deepEqual(await memory.read(alice, 'chat'), initial)
})

test('a concurrent update during retention wins and the gateway never retries the stale turn', async () => {
  const memory = createMemory()
  const initial = await memory.read(alice, 'chat')
  let calls = 0
  const app = gateway(
    memory,
    () => 'private-reply',
    async () => {
      calls++
      await memory.setPreference(alice, 'chat', initial.version, 'language', '中文')
      return { user: 'late-write' }
    },
  )
  await assert.rejects(app.chat('session', 'chat', 'question'), { code: 'MEMORY_CONFLICT' })
  assert.equal(calls, 1)
  const current = await memory.read(alice, 'chat')
  assert.deepEqual(current.turns, [])
  assert.deepEqual(current.preferences, { language: '中文' })
})

test('gateway rejects a mismatched tenant binding, missing memory and invalid retention policies', async () => {
  const invalid = { code: 'INVALID_INPUT' }
  const bound = createMemory({ store: { ...memoryCheckpointStore(), tenant: 'b' } })
  const script = () => 'unexpected model call'
  assert.throws(() => gateway(bound, script), invalid)
  assert.throws(() => gateway(undefined, script, () => null), invalid)
  assert.throws(() => gateway(createMemory(), script, 'all'), invalid)
  await assert.rejects(gateway(undefined, script).chat('session', 'chat', 'question'), {
    code: 'NOT_CONFIGURED',
  })
  await assert.rejects(gateway(createMemory(), script).chat('session', 'chat', ' /help'), invalid)
})
