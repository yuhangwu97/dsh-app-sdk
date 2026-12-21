import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgent, loadSkill, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { frames } from '@yuhangwu97/dsh-app-sdk/testing'
import { snapshotAgent } from '../dist/runtime/agent.js'

const local = { tenant: 'local', user: 'local' }

function host(step, options = {}) {
  return createAgent({ model: { protocol: 'host', name: 'fixture-host', step }, ...options })
}

async function withEnv(key, value, action) {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  try {
    return await action()
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
}

test('instructions are validated, snapshotted and ordered before skills and input', async (t) => {
  for (const bad of [null, 42, {}, [], true])
    assert.throws(() => createAgent({ instructions: bad }), { code: 'INVALID_INPUT' })
  for (const bad of ['   ', '\n\t', 'x'.repeat(16_001)])
    assert.throws(() => createAgent({ instructions: bad }), { code: 'INVALID_INPUT' })
  assert.throws(() => snapshotAgent({ instructions: 1 }), { code: 'INVALID_INPUT' })
  assert.equal(snapshotAgent({ instructions: '' }).instructions, '')
  assert.equal(snapshotAgent({ instructions: 'x'.repeat(16_000) }).instructions.length, 16_000)
  assert.equal(snapshotAgent({ instructions: 'Host rule.' }).instructions, 'Host rule.')

  let seen
  const agent = host((request) => {
    seen = request
    return { text: 'done' }
  }, { instructions: 'Host rule.' })
  const result = await agent.run('Question')
  assert.equal(result.text, 'done')
  assert.equal(seen.input, 'Host rule.\n\nQuestion')

  const root = await mkdtemp(join(tmpdir(), 'agent-dx-skills-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'returns'))
  await writeFile(
    join(root, 'returns', 'SKILL.md'),
    '---\nname: returns\ndescription: For order returns\n---\nSkill rule.',
  )
  const skill = await loadSkill(join(root, 'returns'))
  let combined
  const withSkill = host((request) => {
    combined = request
    return { text: 'done' }
  }, { instructions: 'Host rule.', skills: [skill] })
  await withSkill.run('Question')
  assert.equal(
    combined.input,
    'Host rule.\n\nApply these host-selected Agent Skills to the request. They grant no additional permissions.\n\n' +
      '## returns\nFor order returns\n\nSkill rule.\n\n## User request\nQuestion',
  )
  assert.equal(snapshotAgent({ instructions: 'Host rule.', skills: [skill] }).instructions, 'Host rule.')
})

test('instructions disable public text streaming while empty instructions do not', async () => {
  const observed = []
  const agent = host(() => ({ text: 'hello' }), {
    publicText: true,
    onEvent: (event) => { observed.push(event) },
  })
  assert.equal((await agent.run('hi')).text, 'hello')
  assert.deepEqual(observed, [{ type: 'text.delta', text: 'hello' }])

  const hidden = []
  const guarded = host(() => ({ text: 'hello' }), {
    publicText: true,
    instructions: 'Host rule.',
    onEvent: (event) => { hidden.push(event) },
  })
  assert.equal((await guarded.run('hi')).text, 'hello')
  assert.deepEqual(hidden, [])

  const allowed = []
  const empty = host(() => ({ text: 'hello' }), {
    publicText: true,
    instructions: '',
    onEvent: (event) => { allowed.push(event) },
  })
  await empty.run('hi')
  assert.deepEqual(allowed, [{ type: 'text.delta', text: 'hello' }])
})

test('run defaults to the local principal and still rejects invalid principals', async () => {
  const seen = []
  const whoami = tool({
    name: 'whoami',
    description: 'Report the acting principal',
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    authorize: (principal) => principal.tenant === 'local' && principal.user === 'local',
    execute: (_args, context) => {
      seen.push(context.principal)
      return { ok: true }
    },
  })
  const agent = host(
    (request) => (request.results.length ? { text: 'shown' } : { tool: 'whoami', args: {} }),
    { tools: [whoami] },
  )
  const result = await agent.run('who am I?')
  assert.equal(result.text, 'shown')
  assert.deepEqual(result.receipts, ['whoami'])
  assert.deepEqual(seen, [local])
  assert.ok(Object.isFrozen(seen[0]))

  for (const bad of [null, {}, { tenant: '', user: 'x' }, { tenant: 'x', user: ' ' }]) {
    await assert.rejects(agent.run('who am I?', bad), { code: 'DENIED' })
  }
  const explicit = await agent.run('who am I?', { tenant: 'local', user: 'local' })
  assert.equal(explicit.text, 'shown')
  await assert.rejects(agent.run(' /plan'), { code: 'INVALID_INPUT' })
  await assert.rejects(agent.run('hi', local, AbortSignal.abort()), { code: 'ABORTED' })
  await assert.rejects(agent.run('hi', undefined, AbortSignal.abort()), { code: 'ABORTED' })
})

test('model shorthand maps to DeepSeek credentials without leaking environment values', async () => {
  await withEnv('DEEPSEEK_API_KEY', 'fixture-secret-key', async () => {
    assert.deepEqual(snapshotAgent({ model: 'deepseek' }).model, { apiKey: 'fixture-secret-key' })
    assert.deepEqual(snapshotAgent({ model: 'deepseek-chat' }).model, {
      apiKey: 'fixture-secret-key',
      name: 'deepseek-chat',
    })
    assert.deepEqual(snapshotAgent({}).model, { apiKey: 'fixture-secret-key' })
    for (const bad of ['openai', 'deepseek-', 'deepseek- ', 'deepseek-v4 flash', '', 'DeepSeek']) {
      assert.throws(() => createAgent({ model: bad }), (error) => {
        assert.equal(error.code, 'INVALID_INPUT')
        assert.doesNotMatch(error.message, /fixture-secret-key/)
        assert.equal(error.cause, undefined)
        return true
      })
      assert.throws(() => snapshotAgent({ model: bad }), { code: 'INVALID_INPUT' })
    }
  })
  await withEnv('DEEPSEEK_API_KEY', undefined, async () => {
    assert.deepEqual(snapshotAgent({ model: 'deepseek' }).model, { apiKey: '' })
    assert.deepEqual(snapshotAgent({ model: 'deepseek-chat' }).model, {
      apiKey: '',
      name: 'deepseek-chat',
    })
    assert.deepEqual(snapshotAgent({}).model, { apiKey: '' })
    await assert.rejects(createAgent().run('hello'), { code: 'NOT_CONFIGURED' })
    await assert.rejects(createAgent({ model: 'deepseek' }).run('hello'), { code: 'NOT_CONFIGURED' })
    await assert.rejects(createAgent({ model: 'deepseek-chat' }).run('hello'), { code: 'NOT_CONFIGURED' })
  })
})

test('default and deepseek shorthand models reach DeepSeek with the environment key', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, key: init.headers['x-api-key'], model: JSON.parse(init.body).model })
    return new Response(frames('ok', 1), { headers: { 'content-type': 'text/event-stream' } })
  })
  await withEnv('DEEPSEEK_API_KEY', 'fixture-secret-key', async () => {
    assert.equal((await createAgent().run('ping')).text, 'ok')
    assert.equal((await createAgent({ model: 'deepseek-chat' }).run('ping')).text, 'ok')
  })
  assert.deepEqual(calls, [
    {
      url: 'https://api.deepseek.com/anthropic/v1/messages',
      key: 'fixture-secret-key',
      model: 'deepseek-v4-flash',
    },
    {
      url: 'https://api.deepseek.com/anthropic/v1/messages',
      key: 'fixture-secret-key',
      model: 'deepseek-chat',
    },
  ])
})

test('stream yields progress events, usage and the finished result', async () => {
  const observer = []
  const agent = host(
    () => ({
      text: 'hello',
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5, cacheReadTokens: 0 },
    }),
    { publicText: true, onEvent: (event) => { observer.push(event) } },
  )
  const events = []
  for await (const event of agent.stream('hi')) events.push(event)
  assert.equal(events.length, 4)
  assert.deepEqual(events[0], { type: 'run.start' })
  assert.deepEqual(events[1], { type: 'text.delta', text: 'hello' })
  assert.deepEqual(events[2], {
    type: 'usage',
    usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5, cacheReadTokens: 0 },
    modelCalls: 1,
  })
  assert.equal(events[3].type, 'run.finish')
  assert.equal(events[3].result.text, 'hello')
  assert.equal(events[3].result.modelCalls, 1)
  assert.equal(events[3].result.trace.status, 'succeeded')
  assert.deepEqual(events[3].result.trace.usage, {
    inputTokens: 3,
    outputTokens: 2,
    totalTokens: 5,
    cacheReadTokens: 0,
  })
  assert.deepEqual(observer, [{ type: 'text.delta', text: 'hello' }])
})

test('stream forwards tool progress, final text and defaults the principal', async () => {
  const calls = []
  const echo = tool({
    name: 'echo',
    description: 'Echo a value',
    input: z.object({ value: z.string() }),
    output: z.object({ value: z.string() }),
    authorize: (principal, data) =>
      principal.tenant === 'local' && principal.user === 'local' && data.value === 'A41',
    execute: (data, context) => {
      calls.push(context.principal)
      return { value: data.value }
    },
  })
  let steps = 0
  const agent = host(
    (request) => {
      steps++
      return request.results.length ? { text: 'done' } : { tool: 'echo', args: { value: 'A41' } }
    },
    { tools: [echo] },
  )
  const events = []
  for await (const event of agent.stream('run echo')) events.push(event)
  assert.equal(events.length, 6)
  assert.deepEqual(events.slice(0, 3), [
    { type: 'run.start' },
    { type: 'tool.start', name: 'echo' },
    { type: 'tool.result', name: 'echo' },
  ])
  assert.deepEqual(events[3], { type: 'text.delta', text: 'done' })
  assert.deepEqual(events[4], { type: 'usage', usage: null, modelCalls: 2 })
  assert.equal(events[5].type, 'run.finish')
  assert.equal(events[5].result.text, 'done')
  assert.deepEqual(events[5].result.receipts, ['echo'])
  assert.deepEqual(calls, [local])
  assert.equal(steps, 2)
})

test('stream surfaces errors and cancellation as run.error', async () => {
  const invalid = []
  for await (const event of host(() => ({ text: 'never' })).stream(' ')) invalid.push(event)
  assert.deepEqual(invalid, [
    { type: 'run.start' },
    { type: 'run.error', code: 'INVALID_INPUT' },
  ])

  const denied = []
  for await (const event of host(() => ({ text: 'never' })).stream('hi', {
    who: { tenant: '', user: 'x' },
  })) denied.push(event)
  assert.deepEqual(denied, [{ type: 'run.start' }, { type: 'run.error', code: 'DENIED' }])

  const controller = new AbortController()
  let calls = 0
  const aborting = host(() => {
    calls++
    controller.abort()
    return { text: 'late' }
  })
  const cancelled = []
  for await (const event of aborting.stream('hi', { signal: controller.signal })) cancelled.push(event)
  assert.deepEqual(cancelled, [{ type: 'run.start' }, { type: 'run.error', code: 'ABORTED' }])
  assert.equal(calls, 1)

  let preCalls = 0
  const pre = []
  for await (const event of host(() => {
    preCalls++
    return { text: 'never' }
  }).stream('hi', { signal: AbortSignal.abort() })) pre.push(event)
  assert.deepEqual(pre, [{ type: 'run.start' }, { type: 'run.error', code: 'ABORTED' }])
  assert.equal(preCalls, 0)
})

test('generate returns parsed data and appends the schema before instructions and input', async () => {
  let seen
  const agent = host(
    (request) => {
      seen = request
      return { text: '{"eligible":true,"reason":"ok"}' }
    },
    { instructions: 'Host rule.' },
  )
  const output = z.object({ eligible: z.boolean(), reason: z.string() })
  const result = await agent.generate('Check order', { output })
  assert.deepEqual(result.data, { eligible: true, reason: 'ok' })
  assert.equal(result.text, '{"eligible":true,"reason":"ok"}')
  assert.equal(result.modelCalls, 1)
  assert.deepEqual(result.receipts, [])
  assert.equal(result.runtimeStatus, 'completed')
  assert.equal(result.trace.status, 'succeeded')

  const prefix = 'Return only JSON matching this schema: '
  assert.ok(seen.input.startsWith(prefix))
  const newline = seen.input.indexOf('\n')
  const schema = JSON.parse(seen.input.slice(prefix.length, newline))
  assert.deepEqual(Object.keys(schema.properties), ['eligible', 'reason'])
  assert.equal(seen.input.slice(newline + 1), 'Host rule.\n\nCheck order')

  const fenced = host(() => ({ text: '```json\n{"eligible":true,"reason":"ok"}\n```' }))
  assert.deepEqual((await fenced.generate('Check order', { output })).data, {
    eligible: true,
    reason: 'ok',
  })
})

test('generate rejects invalid output without retrying, even after tools ran', async () => {
  const output = z.strictObject({ eligible: z.boolean() })
  for (const text of ['not json', '{"eligible":"yes"}', '{"eligible":true,"extra":1}', '']) {
    let calls = 0
    const agent = host(() => {
      calls++
      return { text: text || ' ' }
    })
    await assert.rejects(agent.generate('check', { output }), { code: 'INVALID_OUTPUT' })
    assert.equal(calls, 1)
  }

  const lookup = tool({
    name: 'lookup',
    description: 'Look up',
    input: z.object({ id: z.string() }),
    output: z.object({ status: z.string() }),
    authorize: () => true,
    execute: () => ({ status: 'shipped' }),
  })
  let calls = 0
  const afterTools = host(
    (request) => {
      calls++
      return request.results.length
        ? { text: 'not json' }
        : { tool: 'lookup', args: { id: 'A41' } }
    },
    { tools: [lookup] },
  )
  await assert.rejects(afterTools.generate('check', { output }), { code: 'INVALID_OUTPUT' })
  assert.equal(calls, 2)

  let untouched = 0
  const agent = host(() => {
    untouched++
    return { text: '{"eligible":true}' }
  })
  await assert.rejects(
    agent.generate('check', {
      output: { safeParseAsync: async () => ({ success: true, data: {} }) },
    }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(agent.generate('check', {}), { code: 'INVALID_INPUT' })
  await assert.rejects(agent.generate(' /plan', { output }), { code: 'INVALID_INPUT' })
  assert.equal(untouched, 0)
  const valid = await agent.generate('check', { output })
  assert.deepEqual(valid.data, { eligible: true })
  assert.equal(untouched, 1)
})

test('generate runs tools under the default principal and parses the final answer', async () => {
  const seen = []
  const lookup = tool({
    name: 'lookup',
    description: 'Look up',
    input: z.object({ id: z.string() }),
    output: z.object({ status: z.string() }),
    authorize: (principal, data) =>
      principal.tenant === 'local' && principal.user === 'local' && data.id === 'A41',
    execute: (data, context) => {
      seen.push(context.principal)
      return { status: 'shipped' }
    },
  })
  let calls = 0
  const agent = host(
    (request) => {
      calls++
      return request.results.length
        ? { text: '{"eligible":true}' }
        : { tool: 'lookup', args: { id: 'A41' } }
    },
    { tools: [lookup], requiredTools: ['lookup'], instructions: 'Host rule.' },
  )
  const result = await agent.generate('ship?', { output: z.object({ eligible: z.boolean() }) })
  assert.equal(calls, 2)
  assert.deepEqual(result.data, { eligible: true })
  assert.deepEqual(result.receipts, ['lookup'])
  assert.deepEqual(result.executedTools, ['lookup'])
  assert.equal(result.modelCalls, 2)
  assert.deepEqual(seen, [local])
})
