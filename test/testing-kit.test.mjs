import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createAgent, createApp, tool, z } from '@yuhangwu97/dsh-app-sdk'
import * as testing from '@yuhangwu97/dsh-app-sdk/testing'
import {
  cassetteModel, expectToolCall, frames, recordModel, replayModel, scripted,
} from '@yuhangwu97/dsh-app-sdk/testing'

const who = { tenant: 'shop', user: 'lin' }
const usage = (inputTokens, outputTokens) => ({
  inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens: null,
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

test('cassetteModel records host-model steps and replays an agent run offline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cassette-'))
  try {
    const file = join(dir, 'cassettes', 'orders.json')
    const lookup = lookupTool()
    let upstreamCalls = 0
    const upstream = (step) => {
      upstreamCalls++
      assert.equal(step.tools.some(tool => tool.name === 'lookup_order'), true)
      if (!step.results.length) return { tool: 'lookup_order', args: { id: 'A41' }, usage: usage(10, 5) }
      assert.equal(step.results[0].tool, 'lookup_order')
      return { text: 'Order A41 has 4 days left.', usage: usage(12, 3) }
    }
    const recordAgent = createAgent({
      model: cassetteModel(file, { mode: 'record', upstream }),
      tools: [lookup],
      requiredTools: ['lookup_order'],
    })
    const recorded = await recordAgent.run('Check order A41', who)
    assert.equal(recorded.text, 'Order A41 has 4 days left.')
    assert.deepEqual(recorded.receipts, ['lookup_order'])
    assert.deepEqual(recorded.executedTools, ['lookup_order'])
    assert.equal(recorded.modelCalls, 2)
    assert.deepEqual(recorded.usage, { inputTokens: 22, outputTokens: 8, totalTokens: 30, cacheReadTokens: null })
    assert.equal(upstreamCalls, 2)
    expectToolCall('lookup_order')(recorded)

    // Only replayable model outputs are stored: no prompts, requests, tool results or keys.
    const raw = await readFile(file, 'utf8')
    const cassette = JSON.parse(raw)
    assert.deepEqual(Object.keys(cassette).sort(), ['steps', 'version'])
    assert.equal(cassette.version, 1)
    assert.deepEqual(cassette.steps, [
      { tool: 'lookup_order', args: { id: 'A41' }, usage: usage(10, 5) },
      { text: 'Order A41 has 4 days left.', usage: usage(12, 3) },
    ])
    assert.equal(raw.includes('Check order A41'), false)
    assert.equal(raw.includes('results'), false)
    assert.equal(raw.includes('DEEPSEEK'), false)
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)

    // Replay reproduces the same run without calling the upstream or the network.
    const replayAgent = createAgent({
      model: replayModel(file),
      tools: [lookup],
      requiredTools: ['lookup_order'],
    })
    const replayed = await replayAgent.run('A different prompt still replays', who)
    assert.equal(replayed.text, recorded.text)
    assert.deepEqual(replayed.receipts, recorded.receipts)
    assert.deepEqual(replayed.usage, recorded.usage)
    assert.equal(replayed.modelCalls, 2)
    assert.equal(upstreamCalls, 2)
    expectToolCall('lookup_order')(replayed)

    // Recording replaces the previous cassette instead of appending to it.
    const replaced = createAgent({ model: recordModel(file, () => ({ text: 'replacement' })) })
    assert.equal((await replaced.run('again', who)).text, 'replacement')
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).steps, [{ text: 'replacement' }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cassette replay fails closed for missing, malformed, oversized and exhausted cassettes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cassette-invalid-'))
  try {
    assert.throws(
      () => cassetteModel(join(dir, 'missing.json')),
      error => error.code === 'NOT_CONFIGURED' && /record/.test(error.message),
    )
    const badJson = join(dir, 'bad.json')
    await writeFile(badJson, '{not json')
    assert.throws(
      () => cassetteModel(badJson),
      error => error.code === 'INVALID_OUTPUT' && /re-record/.test(error.message),
    )

    const invalid = [
      { version: 2, steps: [{ text: 'ok' }] },
      { version: 1, steps: [] },
      { version: 1, steps: [{ text: 'ok' }], extra: true },
      { version: 1, steps: [{ text: 'ok', extra: true }] },
      { version: 1, steps: [{ tool: 'lookup_order' }] },
      { version: 1, steps: [{ args: {} }] },
      { version: 1, steps: [{ text: 'ok', tool: 'lookup_order', args: {} }] },
      { version: 1, steps: [{ text: '   ' }] },
      { version: 1, steps: [{ tool: '  ', args: {} }] },
      { version: 1, steps: [{ tool: 'lookup_order', args: [] }] },
      { version: 1, steps: [{ text: 'ok', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 4, cacheReadTokens: null } }] },
      { version: 1, steps: [{ text: 'ok', usage: { inputTokens: -1, outputTokens: 1, totalTokens: 0, cacheReadTokens: null } }] },
      { version: 1, steps: [{ text: 'ok', usage: { inputTokens: 5, outputTokens: 5 } }] },
      { version: 1, steps: 'not-an-array' },
      ['not-an-object'],
    ]
    for (const [index, content] of invalid.entries()) {
      const file = join(dir, 'case-' + index + '.json')
      await writeFile(file, JSON.stringify(content))
      assert.throws(() => cassetteModel(file), { code: 'INVALID_OUTPUT' }, 'case ' + index)
    }

    const big = join(dir, 'big.json')
    await writeFile(big, JSON.stringify({ version: 1, steps: [{ text: 'x'.repeat(1024 * 1024) }] }))
    assert.throws(
      () => cassetteModel(big),
      error => error.code === 'INVALID_OUTPUT' && /1 MiB/.test(error.message),
    )

    // Replaying beyond the recorded steps throws an AppError with a re-record hint.
    const one = join(dir, 'one.json')
    await writeFile(one, JSON.stringify({ version: 1, steps: [{ text: 'only' }] }))
    const model = replayModel(one)
    assert.deepEqual(await model.step(request()), { text: 'only' })
    await assert.rejects(
      model.step(request()),
      error => error.code === 'INVALID_OUTPUT' && /re-record/.test(error.message),
    )

    // Through a full agent run the host runtime reports the exhausted cassette as a model failure.
    const toolOnly = join(dir, 'tool-only.json')
    await writeFile(toolOnly, JSON.stringify({
      version: 1,
      steps: [{ tool: 'lookup_order', args: { id: 'A41' } }],
    }))
    const agent = createAgent({
      model: replayModel(toolOnly),
      tools: [lookupTool()],
      requiredTools: ['lookup_order'],
    })
    await assert.rejects(
      agent.run('Check order A41', who),
      error => error.code === 'MODEL_UNAVAILABLE' || error.code === 'INVALID_OUTPUT',
    )

    // Recording enforces the 1 MiB bound and keeps no oversized step or file.
    const bounded = join(dir, 'bounded.json')
    const recorder = cassetteModel(bounded, { mode: 'record', upstream: () => ({ text: 'x'.repeat(1024 * 1024) }) })
    await assert.rejects(
      recorder.step(request()),
      error => error.code === 'INVALID_OUTPUT' && /1 MiB/.test(error.message),
    )
    assert.equal(existsSync(bounded), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('auto mode replays an existing cassette, records only when absent and never calls upstream on replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cassette-auto-'))
  try {
    const file = join(dir, 'auto.json')
    assert.throws(
      () => cassetteModel(file, { mode: 'auto' }),
      error => error.code === 'NOT_CONFIGURED' && /upstream/.test(error.message),
    )
    let calls = 0
    const upstream = () => {
      calls++
      return { text: 'auto recorded' }
    }
    const first = await createAgent({ model: cassetteModel(file, { mode: 'auto', upstream }) }).run('first', who)
    assert.equal(first.text, 'auto recorded')
    assert.equal(calls, 1)
    assert.equal(existsSync(file), true)

    const replay = cassetteModel(file, { mode: 'auto', upstream: () => { calls++; throw Error('must not record') } })
    const second = await createAgent({ model: replay }).run('second', who)
    assert.equal(second.text, 'auto recorded')
    assert.equal(calls, 1)

    // Default mode is replay: an upstream passed alongside is never called.
    const defaultReplay = cassetteModel(file, { upstream: () => { calls++; return { text: 'nope' } } })
    assert.equal((await createAgent({ model: defaultReplay }).run('third', who)).text, 'auto recorded')
    assert.equal(calls, 1)

    // A corrupt cassette fails closed even in auto mode with an upstream available.
    await writeFile(file, '{broken')
    assert.throws(() => cassetteModel(file, { mode: 'auto', upstream }), { code: 'INVALID_OUTPUT' })
    assert.equal(calls, 1)

    // A full HostModel (not only a bare step function) records, and file URLs replay.
    const hostFile = join(dir, 'host.json')
    const hostUpstream = {
      protocol: 'host',
      name: 'fixture-host',
      step: async () => ({ text: 'host model recorded' }),
    }
    const hostRecorded = await createAgent({ model: recordModel(hostFile, hostUpstream) }).run('first', who)
    assert.equal(hostRecorded.text, 'host model recorded')
    const fromUrl = await createAgent({ model: cassetteModel(pathToFileURL(hostFile)) }).run('second', who)
    assert.equal(fromUrl.text, 'host model recorded')

    // Options and paths are validated at construction.
    const missing = join(dir, 'unused.json')
    assert.throws(() => cassetteModel(missing, { mode: 'bogus' }), { code: 'INVALID_INPUT' })
    assert.throws(() => cassetteModel(missing, { mode: 'record' }), { code: 'INVALID_INPUT' })
    assert.throws(() => cassetteModel(missing, { mode: 'record', upstream: {} }), { code: 'INVALID_INPUT' })
    assert.throws(() => cassetteModel(missing, { mode: 'record', upstream, extra: true }), { code: 'INVALID_INPUT' })
    assert.throws(() => cassetteModel('https://example.test/cassette.json'), { code: 'INVALID_INPUT' })
    assert.equal(existsSync(missing), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cassette host models are accepted by createApp and replay the composed run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cassette-app-'))
  try {
    const file = join(dir, 'app.json')
    let calls = 0
    const model = recordModel(file, () => {
      calls++
      return { text: 'composed answer' }
    })
    const app = await createApp({
      tenant: 'shop',
      authenticate: token => token === 'app-session' ? who : null,
      model,
    })
    try {
      const outcome = await app.run('app-session', 'hello')
      assert.equal(outcome.status, 'completed')
      assert.equal(outcome.text, 'composed answer')
      assert.equal(calls, 1)
      const replayed = await createApp({
        tenant: 'shop',
        authenticate: token => token === 'app-session' ? who : null,
        model: cassetteModel(file),
      })
      try {
        const again = await replayed.run('app-session', 'a different input')
        assert.equal(again.status, 'completed')
        assert.equal(again.text, 'composed answer')
        assert.equal(calls, 1)
      } finally {
        await replayed.close()
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('expectToolCall asserts host receipts', () => {
  expectToolCall('lookup_order')({ receipts: ['lookup_order'] })
  expectToolCall('lookup_order')({ receipts: ['other', 'lookup_order'] })
  assert.throws(
    () => expectToolCall('lookup_order')({ receipts: [] }),
    error => error.code === 'MISSING_RECEIPT' && error.message.includes('lookup_order'),
  )
  assert.throws(
    () => expectToolCall('lookup_order')({ receipts: ['other'] }),
    error => error.code === 'MISSING_RECEIPT' && error.message.includes('other'),
  )
  assert.throws(() => expectToolCall('lookup_order')({ text: 'no receipts' }), { code: 'INVALID_INPUT' })
  assert.throws(() => expectToolCall(''), { code: 'INVALID_INPUT' })
  assert.throws(() => expectToolCall('   '), { code: 'INVALID_INPUT' })
})

test('the testing subpath keeps scripted and frames within its value budget', () => {
  assert.equal(typeof scripted, 'function')
  assert.equal(typeof frames, 'function')
  for (const name of ['cassetteModel', 'recordModel', 'replayModel', 'expectToolCall'])
    assert.equal(typeof testing[name], 'function', name)
  const model = scripted('one', { tool: 'lookup_order', args: {} })
  assert.equal(model.protocol, 'host')
  assert.equal(model.name, 'scripted')
  const hostRequest = (results) => ({
    input: 'x', tools: [], results, signal: new AbortController().signal,
  })
  assert.equal(model.step(hostRequest([])).text, 'one')
  assert.deepEqual(
    { tool: model.step(hostRequest([{ tool: 't', args: {}, result: '' }])).tool,
      args: model.step(hostRequest([{ tool: 't', args: {}, result: '' }])).args },
    { tool: 'lookup_order', args: {} },
  )
  assert.equal(model.step(hostRequest([{}, {}, {}])).text, 'No more scripted steps')
  assert.match(frames('hello', 0), /event: message_start/)
  const values = Object.keys(testing)
  assert.ok(values.length <= 10, 'testing subpath values: ' + values.join(', '))
})

const cli = resolve('dist/cli.js')
const distIndex = pathToFileURL(resolve('dist/index.js')).href
const distTesting = pathToFileURL(resolve('dist/testing.js')).href

function runCli(cwd, args) {
  return spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, USE_DEEPSEEK: '0', DEEPSEEK_API_KEY: '' },
  })
}

test('dsh-app test discovers agent tests, streams output to stderr and reports JSON on stdout', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-agent-test-'))
  try {
    await mkdir(join(dir, 'tests'))
    await mkdir(join(dir, 'node_modules'))
    await mkdir(join(dir, '.hidden'))
    // Not an agent test: must never run.
    await writeFile(join(dir, 'tests', 'ignored.test.mjs'), "import test from 'node:test'\ntest('ignored', () => { throw Error('ignored file ran') })\n")
    await writeFile(join(dir, 'node_modules', 'skip.agent.test.mjs'), "import test from 'node:test'\ntest('skipped', () => { throw Error('node_modules ran') })\n")
    await writeFile(join(dir, '.hidden', 'skip.agent.test.mjs'), "import test from 'node:test'\ntest('skipped', () => { throw Error('hidden ran') })\n")
    await writeFile(join(dir, 'tests', 'pass.agent.test.mjs'), `import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, tool, z } from ${JSON.stringify(distIndex)}
import { scripted, expectToolCall } from ${JSON.stringify(distTesting)}
test('passes offline with a scripted model', async () => {
  const lookup = tool({
    name: 'lookup_order',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ days: z.int() }),
    authorize: () => true,
    execute: () => ({ days: 4 }),
  })
  const agent = createAgent({
    model: { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Four days left.') },
    tools: [lookup],
    requiredTools: ['lookup_order'],
  })
  const result = await agent.run('Check order A41', { tenant: 'shop', user: 'lin' })
  assert.equal(result.text, 'Four days left.')
  expectToolCall('lookup_order')(result)
})
`)
    await writeFile(join(dir, 'tests', 'fail.agent.test.mjs'), `import test from 'node:test'
import assert from 'node:assert/strict'
test('fails on purpose', () => { assert.equal(1, 2) })
`)
    await writeFile(join(dir, 'tests', 'typed.agent.test.ts'), `import test from 'node:test'
import assert from 'node:assert/strict'
const answer: string = 'typed'
test('runs erasable TypeScript', () => { assert.equal(answer, 'typed') })
`)

    const both = runCli(dir, ['test'])
    assert.equal(both.error, undefined)
    assert.equal(both.status, 1)
    assert.equal(both.signal, null)
    const failed = JSON.parse(both.stdout)
    assert.equal(failed.ok, false)
    assert.equal(failed.files, 3)
    assert.match(failed.hint, /dsh-app test/)
    assert.match(both.stderr, /passes offline with a scripted model/)
    assert.match(both.stderr, /fails on purpose/)
    assert.match(both.stderr, /Agent tests failed: 3 file\(s\)/)
    assert.doesNotMatch(both.stderr, /ignored file ran|node_modules ran|hidden ran/)

    const passing = runCli(dir, ['test', 'pass'])
    assert.equal(passing.status, 0)
    const passed = JSON.parse(passing.stdout)
    assert.deepEqual({ ok: passed.ok, files: passed.files, pattern: passed.pattern }, { ok: true, files: 1, pattern: 'pass' })
    assert.match(passing.stderr, /passes offline with a scripted model/)

    const glob = runCli(dir, ['test', 'tests/pass*'])
    assert.equal(glob.status, 0)
    assert.equal(JSON.parse(glob.stdout).files, 1)

    const typed = runCli(dir, ['test', 'typed'])
    assert.equal(typed.status, 0)
    assert.equal(JSON.parse(typed.stdout).files, 1)

    const missing = runCli(dir, ['test', 'nosuch'])
    assert.equal(missing.status, 1)
    const none = JSON.parse(missing.stdout)
    assert.deepEqual({ ok: none.ok, files: none.files, pattern: none.pattern }, { ok: false, files: 0, pattern: 'nosuch' })
    assert.match(none.hint, /agent\.test/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dsh-app test handles an empty project and invalid arguments cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-agent-test-empty-'))
  try {
    const empty = runCli(dir, ['test'])
    assert.equal(empty.status, 0)
    assert.equal(empty.signal, null)
    const result = JSON.parse(empty.stdout)
    assert.equal(result.ok, true)
    assert.equal(result.files, 0)
    assert.match(result.hint, /agent\.test/)
    assert.match(empty.stderr, /No \*\.agent\.test\.\{mjs,js,ts\} files found/)

    const invalid = runCli(dir, ['test', 'a', 'b'])
    assert.equal(invalid.status, 1)
    assert.equal(invalid.stdout, '')
    const error = JSON.parse(invalid.stderr)
    assert.equal(error.ok, false)
    assert.equal(error.code, 'INVALID_INPUT')
    assert.match(error.message, /dsh-app test \[pattern\]/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
