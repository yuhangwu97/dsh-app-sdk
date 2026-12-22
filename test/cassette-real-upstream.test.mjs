import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall, recordModel, replayModel } from '@yuhangwu97/dsh-app-sdk/testing'

const who = { tenant: 'shop', user: 'lin' }
const usage = (inputTokens, outputTokens, cacheReadTokens) => ({
  inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens,
})
const request = (extra = {}) => ({ input: 'x', tools: [], results: [], signal: new AbortController().signal, ...extra })

function lookupTool() {
  return tool({
    name: 'lookup_order',
    description: 'Look up an order and its delivery age',
    input: z.object({ id: z.string() }),
    output: z.object({ days: z.int() }),
    authorize: (principal, args) => principal.tenant === 'shop' && args.id === 'A41',
    execute: () => ({ days: 4 }),
  })
}

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cassette-real-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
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

test('records an OpenAI-compatible run through a loopback server and replays it offline', async (t) => {
  const dir = await workspace(t)
  const file = join(dir, 'openai-cassette.json')
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push({ method: req.method, url: req.url, headers: req.headers, body })
    const payload =
      requests.length === 1
        ? {
            choices: [{
              index: 0,
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: 'call_provider',
                  type: 'function',
                  function: { name: 'lookup_order', arguments: '{"id":"A41"}' },
                }],
              },
            }],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              total_tokens: 15,
              prompt_tokens_details: { cached_tokens: 2 },
            },
          }
        : {
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'Order A41 has 4 days left.' },
            }],
            usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
          }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    if (server.listening) server.close()
    server.closeAllConnections()
  })
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
  const lookup = lookupTool()
  const model = cassetteModel(file, {
    mode: 'record',
    upstream: { protocol: 'openai', baseURL, name: 'fake', apiKey: 'test-key' },
  })
  const agent = createAgent({ model, tools: [lookup], requiredTools: ['lookup_order'], maxTokens: 2048 })
  const recorded = await agent.run('Check order A41', who)
  assert.equal(recorded.text, 'Order A41 has 4 days left.')
  assert.deepEqual(recorded.receipts, ['lookup_order'])
  assert.deepEqual(recorded.usage, usage(22, 8, null))
  expectToolCall('lookup_order')(recorded)

  assert.equal(requests.length, 2)
  for (const seen of requests) {
    assert.equal(seen.method, 'POST')
    assert.equal(seen.url, '/v1/chat/completions')
    assert.equal(seen.headers.authorization, 'Bearer test-key')
    assert.match(seen.headers['content-type'], /^application\/json/)
    assert.equal(seen.body.model, 'fake')
    assert.equal(seen.body.max_tokens, 2048)
    assert.equal(seen.body.tools.length, 1)
    assert.equal(seen.body.tools[0].type, 'function')
    assert.equal(seen.body.tools[0].function.name, 'lookup_order')
    assert.equal(seen.body.tools[0].function.description, 'Look up an order and its delivery age')
    assert.deepEqual(seen.body.tools[0].function.parameters, {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    })
  }
  assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: 'Check order A41' }])
  assert.deepEqual(requests[1].body.messages, [
    { role: 'user', content: 'Check order A41' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'call_0',
        type: 'function',
        function: { name: 'lookup_order', arguments: '{"id":"A41"}' },
      }],
    },
    { role: 'tool', tool_call_id: 'call_0', content: '{"days":4}' },
  ])

  const raw = await readFile(file, 'utf8')
  const cassette = JSON.parse(raw)
  assert.deepEqual(cassette, {
    version: 1,
    steps: [
      {
        tool: 'lookup_order',
        args: { id: 'A41' },
        usage: usage(10, 5, 2),
      },
      {
        text: 'Order A41 has 4 days left.',
        usage: usage(12, 3, null),
      },
    ],
  })
  for (const secret of ['Check order A41', 'test-key', '127.0.0.1', '/v1/chat/completions'])
    assert.equal(raw.includes(secret), false)
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)

  // Stop the server and disable fetch: replay needs no network and no key.
  const closed = new Promise(resolve => server.close(resolve))
  server.closeAllConnections()
  await closed
  assert.equal(server.listening, false)
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = async () => {
    fetchCalls++
    throw Error('network disabled')
  }
  try {
    const replayed = await createAgent({
      model: replayModel(file),
      tools: [lookup],
      requiredTools: ['lookup_order'],
    }).run('A different prompt still replays', who)
    assert.equal(replayed.text, recorded.text)
    assert.deepEqual(replayed.receipts, recorded.receipts)
    assert.deepEqual(replayed.usage, recorded.usage)
    assert.equal(replayed.modelCalls, 2)
    assert.equal(fetchCalls, 0)
    expectToolCall('lookup_order')(replayed)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OpenAI-compatible models may omit the key on loopback and honor configured output limits', async (t) => {
  const dir = await workspace(t)
  const seen = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    seen.push({ headers: req.headers, body: JSON.parse(raw) })
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }],
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    if (server.listening) server.close()
    server.closeAllConnections()
  })
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
  try {
    const file = join(dir, 'limits.json')
    const model = recordModel(file, { protocol: 'openai', baseURL, name: 'local-fake', maxTokens: 256 })
    assert.deepEqual(await model.step(request({ input: 'hello', maxTokens: 128 })), { text: 'ok' })
    assert.equal(seen[0].headers.authorization, undefined)
    assert.equal(seen[0].body.model, 'local-fake')
    assert.equal(seen[0].body.max_tokens, 128)
    assert.equal(seen[0].body.tools, undefined)
    assert.deepEqual(seen[0].body.messages, [{ role: 'user', content: 'hello' }])

    assert.deepEqual(await model.step(request({ input: 'again' })), { text: 'ok' })
    assert.equal(seen[1].body.max_tokens, 256)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).steps, [{ text: 'ok' }, { text: 'ok' }])
  } finally {
    const closed = new Promise(resolve => server.close(resolve))
    server.closeAllConnections()
    await closed
  }
})

test('DeepSeek shorthand records Anthropic-compatible tool and text steps and replays keyless', async (t) => {
  const dir = await workspace(t)
  const file = join(dir, 'deepseek-cassette.json')
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      redirect: init.redirect,
      body: JSON.parse(init.body),
    })
    if (calls.length === 1)
      return new Response(JSON.stringify({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'not a text block' },
          { type: 'text', text: 'Calling the tool.' },
          { type: 'tool_use', id: 'toolu_provider', name: 'lookup_order', input: { id: 'A41' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 3 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (calls.length === 2)
      return new Response(JSON.stringify({
        id: 'msg_2',
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'text', text: 'Order A41 has ' },
          { type: 'text', text: '4 days left.' },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 15, output_tokens: 5 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({
      id: 'msg_3',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'default ok' }],
      stop_reason: 'end_turn',
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    await withEnv('DEEPSEEK_API_KEY', 'fixture-deepseek-key', async () => {
      const lookup = lookupTool()
      const recorded = await createAgent({
        model: cassetteModel(file, { mode: 'record', upstream: 'deepseek-chat' }),
        tools: [lookup],
        requiredTools: ['lookup_order'],
      }).run('Check order A41', who)
      assert.equal(recorded.text, 'Order A41 has 4 days left.')
      assert.deepEqual(recorded.receipts, ['lookup_order'])
      assert.deepEqual(recorded.usage, usage(28, 9, null))

      assert.equal(calls.length, 2)
      for (const call of calls) {
        assert.equal(call.method, 'POST')
        assert.equal(call.url, 'https://api.deepseek.com/anthropic/v1/messages')
        assert.equal(call.redirect, 'error')
        assert.equal(call.headers['x-api-key'], 'fixture-deepseek-key')
        assert.equal(call.headers['anthropic-version'], '2023-06-01')
        assert.match(call.headers['content-type'], /^application\/json/)
        assert.equal(call.body.model, 'deepseek-chat')
        assert.equal(call.body.max_tokens, 4096)
        assert.equal(call.body.tools.length, 1)
        assert.equal(call.body.tools[0].name, 'lookup_order')
        assert.equal(call.body.tools[0].description, 'Look up an order and its delivery age')
        assert.deepEqual(call.body.tools[0].input_schema, {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        })
      }
      assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: 'Check order A41' }])
      assert.deepEqual(calls[1].body.messages, [
        { role: 'user', content: 'Check order A41' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_0', name: 'lookup_order', input: { id: 'A41' } }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_0', content: '{"days":4}' }],
        },
      ])

      const raw = await readFile(file, 'utf8')
      assert.equal(raw.includes('fixture-deepseek-key'), false)
      assert.equal(raw.includes('Check order A41'), false)
      assert.deepEqual(JSON.parse(raw).steps, [
        { tool: 'lookup_order', args: { id: 'A41' }, usage: usage(13, 4, 3) },
        { text: 'Order A41 has 4 days left.', usage: usage(15, 5, null) },
      ])

      // The bare shorthand keeps the default DeepSeek model and honors per-step maxTokens.
      const defaultModel = recordModel(join(dir, 'deepseek-default.json'), 'deepseek')
      assert.deepEqual(await defaultModel.step(request({ input: 'ping', maxTokens: 128 })), {
        text: 'default ok',
      })
      assert.equal(calls[2].body.model, 'deepseek-v4-flash')
      assert.equal(calls[2].body.max_tokens, 128)
      assert.equal(calls[2].body.tools, undefined)
      assert.deepEqual(calls[2].body.messages, [{ role: 'user', content: 'ping' }])

      // Replay works without the environment key and without any fetch.
      await withEnv('DEEPSEEK_API_KEY', undefined, async () => {
        const replay = createAgent({
          model: replayModel(file),
          tools: [lookup],
          requiredTools: ['lookup_order'],
        })
        const replayed = await replay.run('Any prompt', who)
        assert.equal(replayed.text, recorded.text)
        assert.deepEqual(replayed.usage, recorded.usage)
        assert.equal(calls.length, 3)

        const auto = createAgent({
          model: cassetteModel(file, { mode: 'auto', upstream: 'deepseek' }),
          tools: [lookup],
          requiredTools: ['lookup_order'],
        })
        assert.equal((await auto.run('auto', who)).text, recorded.text)
        assert.equal(calls.length, 3)
      })
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('missing DeepSeek credentials fail with NOT_CONFIGURED before recording, never on replay', async (t) => {
  const dir = await workspace(t)
  await withEnv('DEEPSEEK_API_KEY', undefined, async () => {
    for (const upstream of ['deepseek', 'deepseek-chat', { apiKey: '' }, { apiKey: '   ', name: 'deepseek-chat' }]) {
      assert.throws(() => recordModel(join(dir, 'a.json'), upstream), { code: 'NOT_CONFIGURED' })
      assert.throws(
        () => cassetteModel(join(dir, 'a.json'), { mode: 'auto', upstream }),
        { code: 'NOT_CONFIGURED' },
      )
      assert.equal(existsSync(join(dir, 'a.json')), false)
    }
    const existing = join(dir, 'existing.json')
    await writeFile(existing, JSON.stringify({ version: 1, steps: [{ text: 'replayed' }] }))
    assert.equal((await createAgent({ model: replayModel(existing) }).run('hi', who)).text, 'replayed')
    const auto = cassetteModel(existing, { mode: 'auto', upstream: 'deepseek' })
    assert.equal((await createAgent({ model: auto }).run('hi again', who)).text, 'replayed')
  })
})

test('provider upstream validation, abort and error mapping fail closed', async (t) => {
  const dir = await workspace(t)
  const file = join(dir, 'case.json')
  const invalid = [
    'openai', 'deepseek-', 'deepseek- ', 'DeepSeek', '', 'openai:gpt-4',
    { script: () => 'x' },
    { script: () => 'x', apiKey: 'k' },
    {},
    { apiKey: 42 },
    { apiKey: 'k', extra: true },
    { apiKey: 'k', protocol: 'unknown' },
    { apiKey: 'k', name: '' },
    { protocol: 'openai', baseURL: 'http://example.com/v1', name: 'x', apiKey: 'k' },
    { protocol: 'openai', baseURL: 'https://example.com', name: 'x' },
    { protocol: 'openai', baseURL: 'not-a-url', name: 'x' },
    { protocol: 'openai', baseURL: 'http://127.0.0.1:1/v1', name: '   ' },
    { protocol: 'openai', baseURL: 'http://127.0.0.1:1/v1', name: 'x', maxTokens: 9_999_999 },
    { protocol: 'openai', baseURL: 'http://127.0.0.1:1/v1', name: 'x', extra: true },
    null, 42, [], ['deepseek'],
  ]
  for (const upstream of invalid) {
    assert.throws(() => recordModel(file, upstream), { code: 'INVALID_INPUT' }, JSON.stringify(upstream))
    assert.throws(() => cassetteModel(file, { mode: 'record', upstream }), { code: 'INVALID_INPUT' })
  }
  await withEnv('DEEPSEEK_API_KEY', 'fixture-secret-env-key', async () => {
    assert.throws(() => recordModel(file, 'not-deepseek'), error => {
      assert.equal(error.code, 'INVALID_INPUT')
      assert.equal(error.message.includes('fixture-secret-env-key'), false)
      return true
    })
    assert.throws(() => recordModel(file, { apiKey: 'fixture-secret-env-key', extra: true }), error => {
      assert.equal(error.code, 'INVALID_INPUT')
      assert.equal(error.message.includes('fixture-secret-env-key'), false)
      return true
    })
  })
  assert.equal(existsSync(file), false)

  const originalFetch = globalThis.fetch
  try {
    await withEnv('DEEPSEEK_API_KEY', 'fixture-deepseek-key', async () => {
      const model = recordModel(join(dir, 'abort.json'), 'deepseek')
      let fetchCalls = 0
      globalThis.fetch = async () => {
        fetchCalls++
        throw Error('should not fetch')
      }
      const preAborted = new AbortController()
      preAborted.abort()
      await assert.rejects(model.step(request({ signal: preAborted.signal })), { code: 'ABORTED' })
      assert.equal(fetchCalls, 0)

      const controller = new AbortController()
      globalThis.fetch = (_url, init) => new Promise((_, reject) => {
        fetchCalls++
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        if (init.signal.aborted) reject(new Error('already aborted'))
      })
      const pending = model.step(request({ signal: controller.signal }))
      controller.abort()
      await assert.rejects(pending, { code: 'ABORTED' })
      assert.equal(existsSync(join(dir, 'abort.json')), false)

      globalThis.fetch = async () => {
        throw new Error('connect ECONNREFUSED with fixture-deepseek-key and Check order A41')
      }
      await assert.rejects(model.step(request({ input: 'Check order A41' })), error => {
        assert.equal(error.code, 'MODEL_UNAVAILABLE')
        assert.doesNotMatch(error.message, /fixture-deepseek-key|Check order A41|ECONNREFUSED/)
        return true
      })

      globalThis.fetch = async () => new Response('upstream secret body', { status: 401 })
      await assert.rejects(model.step(request({ input: 'Check order A41' })), error => {
        assert.equal(error.code, 'MODEL_UNAVAILABLE')
        assert.doesNotMatch(error.message, /upstream secret body|fixture-deepseek-key|401/)
        return true
      })

      const malformed = [
        '{broken',
        JSON.stringify({ content: 'nope' }),
        JSON.stringify({ content: [] }),
        JSON.stringify({ content: [{ type: 'text', text: '   ' }] }),
        JSON.stringify({ content: [{ type: 'text', text: 42 }] }),
        JSON.stringify({ content: [{ type: 'tool_use', name: '', input: {} }] }),
        JSON.stringify({ content: [{ type: 'tool_use', name: 'lookup_order', input: [] }] }),
        JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: -1, output_tokens: 1 } }),
        JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 'x' } }),
        JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: 'nope' }),
        JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: -2 } }),
        'NULL',
      ]
      for (const body of malformed) {
        globalThis.fetch = async () => new Response(body, { status: 200 })
        await assert.rejects(model.step(request()), { code: 'INVALID_OUTPUT' }, body)
      }

      globalThis.fetch = async () => new Response(new Uint8Array([0xff, 0xfe]), { status: 200 })
      await assert.rejects(model.step(request()), { code: 'INVALID_OUTPUT' })

      globalThis.fetch = async () => new Response('x'.repeat(4 * 1024 * 1024 + 1), { status: 200 })
      await assert.rejects(model.step(request()), { code: 'INVALID_OUTPUT' })
      assert.equal(existsSync(join(dir, 'abort.json')), false)
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OpenAI-compatible response parsing rejects malformed payloads and accepts object arguments', async (t) => {
  const dir = await workspace(t)
  const originalFetch = globalThis.fetch
  try {
    const file = join(dir, 'openai-bad.json')
    const model = recordModel(file, {
      protocol: 'openai',
      baseURL: 'http://127.0.0.1:9/v1',
      name: 'fake',
      apiKey: 'test-key',
    })
    const malformed = [
      [],
      { choices: [] },
      { choices: [{ message: { content: null } }] },
      { choices: [{ message: { content: 42 } }] },
      { choices: [{ message: { content: 'ok', tool_calls: 'nope' } }] },
      { choices: [{ message: { tool_calls: [{ function: { name: 'lookup_order', arguments: '{bad' } }] } }] },
      { choices: [{ message: { tool_calls: [{ function: { name: '', arguments: '{}' } }] } }] },
      { choices: [{ message: { tool_calls: [{ function: { name: 'lookup_order', arguments: '[]' } }] } }] },
      { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 99 } },
      { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 11 } } },
      { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: 'nope' } },
      { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: -1, completion_tokens: 5 } },
    ]
    for (const payload of malformed) {
      globalThis.fetch = async () => new Response(JSON.stringify(payload), { status: 200 })
      await assert.rejects(model.step(request()), { code: 'INVALID_OUTPUT' }, JSON.stringify(payload))
    }
    globalThis.fetch = async () => new Response(JSON.stringify({
      choices: [{
        message: {
          tool_calls: [{ function: { name: 'lookup_order', arguments: { id: 'A41' } } }],
        },
      }],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    }), { status: 200 })
    assert.deepEqual(await model.step(request()), { tool: 'lookup_order', args: { id: 'A41' } })
    assert.equal(existsSync(file), true)
  } finally {
    globalThis.fetch = originalFetch
  }
})
