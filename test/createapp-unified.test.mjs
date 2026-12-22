import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, z } from '@yuhangwu97/dsh-app-sdk'

const tenant = 'shop'
const session = 'unified-session'
const principal = { tenant, user: 'lin' }
const authenticate = token => token === session ? principal : null
const headers = { authorization: 'Bearer ' + session, 'content-type': 'application/json' }

function loopback(server) {
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  assert.equal(address.address, '127.0.0.1')
  return 'http://127.0.0.1:' + address.port
}

function assertUnifiedSurface(app) {
  for (const method of ['run', 'generate', 'stream', 'streamText', 'approvalStatus', 'resume', 'listen', 'close'])
    assert.equal(typeof app[method], 'function', method)
  assert.equal(typeof app.handler, 'function')
}

test('createApp awaits single-operation configs and only serves run', async () => {
  await assert.rejects(
    createApp({ mode: 'run', tenant, authenticate, model: { script: () => 'x' }, extra: true }),
    { code: 'INVALID_INPUT' },
  )
  const app = await createApp({
    mode: 'run', tenant, authenticate,
    model: { script: () => 'single-operation reply' },
  })
  assertUnifiedSurface(app)
  const result = await app.run(session, 'hello')
  assert.equal(result.text, 'single-operation reply')
  assert.deepEqual(result.receipts, [])

  await assert.rejects(app.generate(session, 'hello', { output: z.object({}) }), { code: 'NOT_CONFIGURED' })
  await assert.rejects(app.stream(session, 'hello').next(), { code: 'NOT_CONFIGURED' })
  await assert.rejects(app.streamText(session, 'hello').next(), { code: 'NOT_CONFIGURED' })
  await assert.rejects(app.approvalStatus(session, 'run-1'), { code: 'NOT_CONFIGURED' })
  await assert.rejects(app.resume(session, 'run-1', { decision: 'approve' }), { code: 'NOT_CONFIGURED' })

  const server = await app.listen(0)
  try {
    const response = await fetch(loopback(server) + '/v1/run', {
      method: 'POST', headers, body: JSON.stringify({ input: 'hello' }),
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).text, 'single-operation reply')
  } finally {
    await app.close()
  }
  await app.close()
  await assert.rejects(app.listen(0), { code: 'ABORTED' })
})

test('createApp awaits composed configs with run, positional generate, stream and loopback HTTP', async () => {
  const app = await createApp({
    tenant, authenticate,
    model: { script: () => '{"ok":true}' },
  })
  assertUnifiedSurface(app)

  const outcome = await app.run(session, 'hello')
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.text, '{"ok":true}')
  assert.deepEqual(outcome.citations, [])

  const generated = await app.generate(session, 'hello', { output: z.strictObject({ ok: z.boolean() }) })
  assert.equal(generated.status, 'completed')
  assert.deepEqual(generated.data, { ok: true })
  assert.equal(generated.text, '{"ok":true}')

  const events = []
  for await (const event of app.stream(session, 'hello')) events.push(event)
  assert.ok(events.some(event => event.type === 'run.finish'))
  assert.ok(events.some(event => event.type === 'text.delta' && event.text === '{"ok":true}'))

  let streamed = ''
  for await (const part of app.streamText(session, 'hello')) streamed += part
  assert.equal(streamed, '{"ok":true}')

  await assert.rejects(app.resume(session, 'run-1', { decision: 'approve' }), { code: 'NOT_CONFIGURED' })
  await assert.rejects(app.approvalStatus(session, 'run-1'), { code: 'NOT_CONFIGURED' })

  const server = await app.listen(0)
  try {
    const response = await fetch(loopback(server) + '/v1/app', {
      method: 'POST', headers, body: JSON.stringify({ input: 'hello' }),
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).text, '{"ok":true}')
  } finally {
    await app.close()
  }
  await assert.rejects(app.listen(0), { code: 'ABORTED' })
})

test('createApp awaits preset knowledge configs and returns verified citations', async () => {
  const app = await createApp({
    preset: 'knowledge', tenant, authenticate,
    knowledge: [{ id: 'returns', revision: '7', readers: ['lin'], markdown: 'Returns are accepted within seven days.' }],
    model: { script: () => JSON.stringify({ answer: 'Seven days.', citations: [1] }) },
  })
  assertUnifiedSurface(app)
  const result = await app.run(session, 'How many days?')
  assert.equal(result.status, 'completed')
  assert.equal(result.text, 'Seven days.')
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0].id, 'returns#p1')
  assert.equal(result.citations[0].revision, '7')
  await app.close()
})

test('createApp awaits integrated presets with a string extensions path and keeps extras', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-createapp-'))
  try {
    const configPath = join(dir, 'dsh.extensions.json')
    await writeFile(configPath, JSON.stringify({ version: 1 }))
    const app = await createApp({
      preset: 'assistant', tenant, authenticate,
      extensions: configPath,
      tasks: true,
      conversations: true,
      model: { script: () => '{"ok":true}' },
    })
    assertUnifiedSurface(app)
    assert.equal(typeof app.tasks?.status, 'function')
    assert.equal(typeof app.conversations?.handler, 'function')

    const outcome = await app.run(session, 'hello')
    assert.equal(outcome.status, 'completed')
    assert.equal(outcome.text, '{"ok":true}')
    const generated = await app.generate(session, 'hello', { output: z.strictObject({ ok: z.boolean() }) })
    assert.equal(generated.status, 'completed')
    assert.deepEqual(generated.data, { ok: true })

    const server = await app.listen(0)
    try {
      const response = await fetch(loopback(server) + '/v1/app', {
        method: 'POST', headers, body: JSON.stringify({ input: 'hello' }),
      })
      assert.equal(response.status, 200)
      assert.equal((await response.json()).text, '{"ok":true}')
    } finally {
      await app.close()
    }
    await app.close()
    await assert.rejects(app.listen(0), { code: 'ABORTED' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
