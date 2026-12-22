import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, loadSkill, tool, z } from '@yuhangwu97/dsh-app-sdk'

const tenant = 'shop'
const session = 'extensions-session'
const principal = { tenant, user: 'lin' }
const authenticate = token => token === session ? principal : null
const calcNames = [
  'basic_arithmetic',
  'evaluate_expression',
  'scientific_calculation',
  'unit_conversion',
]

function echoTool(name = 'echo') {
  return tool({
    name,
    description: 'Echo a value',
    input: z.object({ value: z.string() }),
    output: z.object({ value: z.string() }),
    authorize: (who, data) => who.tenant === tenant && who.user === 'lin' && typeof data.value === 'string',
    execute: (data) => ({ value: data.value }),
  })
}

function host(steps) {
  let index = 0
  return {
    protocol: 'host',
    name: 'fixture-host',
    step: (request) => {
      const step = steps[Math.min(index, steps.length - 1)]
      index += 1
      return step(request)
    },
  }
}

async function workspace(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-createapp-ext-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return {
    root,
    async skill(name, instructions = 'Follow ' + name + '.') {
      const dir = join(root, 'skills', name)
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, 'SKILL.md'),
        '---\nname: ' + name + '\ndescription: ' + name + ' skill\n---\n' + instructions,
      )
      return dir
    },
    async config(data, name = 'dsh.extensions.json') {
      const path = join(root, name)
      await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data))
      return path
    },
    async plugin(target = 'plugins/calc') {
      await cp(
        join(process.cwd(), 'node_modules', 'dsh-plugin-calculator'),
        join(root, target),
        { recursive: true },
      )
      return join(root, target)
    },
  }
}

test('non-preset createApp merges extension tools into run, generate and stream', async () => {
  const echo = echoTool()
  const step = (request) =>
    request.results.length ? { text: '{"done":true}' } : { tool: 'echo', args: { value: 'A41' } }
  const app = await createApp({
    tenant,
    authenticate,
    model: host([step]),
    requiredTools: ['echo'],
    extensions: { tools: [echo] },
  })
  assert.equal(typeof app.run, 'function')
  assert.equal(typeof app.generate, 'function')
  assert.equal(typeof app.stream, 'function')

  const outcome = await app.run(session, 'Use the tool')
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.text, '{"done":true}')
  assert.deepEqual(outcome.receipts, ['echo'])

  const generated = await app.generate(session, 'Use the tool', {
    output: z.strictObject({ done: z.boolean() }),
  })
  assert.equal(generated.status, 'completed')
  assert.deepEqual(generated.data, { done: true })
  assert.deepEqual(generated.receipts, ['echo'])

  const events = []
  for await (const event of app.stream(session, 'Use the tool')) events.push(event)
  const finished = events.find((event) => event.type === 'run.finish')
  assert.ok(finished)
  assert.deepEqual(finished.result.receipts, ['echo'])
  assert.ok(events.some((event) => event.type === 'text.delta' && event.text === '{"done":true}'))
})

test('createApp loads relative skills from dsh.extensions.json before validation', async (t) => {
  const { root, skill, config } = await workspace(t)
  await skill('returns')
  const file = await config({ version: 1, skills: ['./skills/returns'] })
  let seen
  const app = await createApp({
    tenant,
    authenticate,
    model: host([(request) => {
      seen = request
      return { text: 'done' }
    }]),
    extensions: file,
  })
  const outcome = await app.run(session, 'Question')
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.text, 'done')
  assert.match(seen.input, /## returns\nreturns skill\n\nFollow returns\./)
  assert.match(seen.input, /Question$/)

  // Extension skills make publicText unsafe, mirroring createAgent.
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      publicText: true,
      model: host([() => ({ text: 'never' })]),
      extensions: file,
    }),
    { code: 'INVALID_INPUT' },
  )

  // Extension loading failures reject createApp without a partial runtime.
  const missing = join(root, 'missing.json')
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      extensions: missing,
    }),
    { code: 'INVALID_INPUT' },
  )
})

test('extension tools and skills participate in duplicate, required and approval validation', async (t) => {
  const { skill } = await workspace(t)
  const returnsDir = await skill('returns')
  const returns = await loadSkill(returnsDir)
  const echo = echoTool()

  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      tools: [echo],
      extensions: { tools: [echoTool()] },
    }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      skills: [returns],
      extensions: { skills: [returnsDir] },
    }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      requiredTools: ['missing'],
      extensions: { tools: [echo] },
    }),
    { code: 'INVALID_INPUT' },
  )

  const refund = tool({
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ id: z.string() }),
    output: z.object({ ok: z.boolean() }),
    authorize: () => true,
    approval: { summary: () => 'Review refund', reviewer: () => true, reconcile: () => null },
    execute: async () => ({ ok: true }),
  })
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      extensions: { tools: [refund] },
    }),
    { code: 'INVALID_INPUT' },
  )

  // Extension plugins are merged into the same duplicate checks.
  const { config, plugin } = await workspace(t)
  await plugin('plugins/calc')
  const pluginFile = await config({
    version: 1,
    plugins: [{ source: './plugins/calc', trust: true, version: '0.2.1', tools: calcNames }],
  })
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      plugins: [{ id: 'calculator', entry: './other.js', tools: calcNames }],
      extensions: pluginFile,
    }),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    createApp({
      tenant,
      authenticate,
      model: host([() => ({ text: 'never' })]),
      tools: [tool({
        name: 'basic_arithmetic',
        description: 'Collide with the calculator plugin',
        input: z.object({}),
        output: z.object({}),
        authorize: (who) => who.tenant === tenant,
        execute: async () => ({}),
      })],
      extensions: pluginFile,
    }),
    { code: 'INVALID_INPUT' },
  )
})

test('presets keep extensions support and single-operation configs reject extensions', async (t) => {
  const { skill, config } = await workspace(t)
  await skill('returns')
  const file = await config({ version: 1, skills: ['./skills/returns'] })
  let seen
  const preset = await createApp({
    preset: 'assistant',
    tenant,
    authenticate,
    extensions: file,
    model: host([(request) => {
      seen = request
      return { text: 'preset-done' }
    }]),
  })
  const outcome = await preset.run(session, 'Question')
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.text, 'preset-done')
  assert.match(seen.input, /## returns\nreturns skill/)

  await assert.rejects(
    createApp({
      mode: 'run',
      tenant,
      authenticate,
      model: { script: () => 'never' },
      extensions: { tools: [echoTool()] },
    }),
    { code: 'INVALID_INPUT' },
  )
})
