import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

function host(step, options = {}) {
  return createAgent({ model: { protocol: 'host', name: 'fixture-host', step }, ...options })
}

function skillFile(instructions) {
  return '---\nname: retry\ndescription: retry skill\n---\n' + instructions
}

function instrumentedExtensions(skillDir) {
  const state = { reads: 0 }
  const extensions = {
    get skills() {
      state.reads++
      return [skillDir]
    },
    get plugins() {
      state.reads++
      return []
    },
    get manifests() {
      state.reads++
      return []
    },
    get tools() {
      state.reads++
      return []
    },
    get mcp() {
      state.reads++
      return []
    },
  }
  return { extensions, state }
}

test('a failed extension load is retried by later ready/run/stream/generate and cached after success', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-retry-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'dsh.extensions.json')
  await writeFile(file, JSON.stringify({ version: 1, skills: ['./skills/retry'] }))
  const prompts = []
  const agent = host(
    (request) => {
      prompts.push(request.input)
      return request.input.includes('Return only JSON matching this schema:')
        ? { text: '{"ok":true}' }
        : { text: 'done' }
    },
    { extensions: file },
  )

  // The skill directory does not exist yet: every first-use entry point fails,
  // and none of the failures poisons the agent.
  await assert.rejects(agent.ready(), { code: 'INVALID_INPUT' })
  await assert.rejects(agent.run('first'), { code: 'INVALID_INPUT' })
  const failed = []
  for await (const event of agent.stream('first')) failed.push(event)
  assert.deepEqual(failed, [{ type: 'run.start' }, { type: 'run.error', code: 'INVALID_INPUT' }])
  await assert.rejects(agent.generate('first', { output: z.object({ ok: z.boolean() }) }), {
    code: 'INVALID_INPUT',
  })
  assert.equal(prompts.length, 0)

  // Repair the config without rebuilding the agent: the next call loads it.
  await mkdir(join(root, 'skills', 'retry'), { recursive: true })
  await writeFile(join(root, 'skills', 'retry', 'SKILL.md'), skillFile('Follow retry.'))
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: [], plugins: [] })
  assert.equal((await agent.run('hello')).text, 'done')
  assert.match(prompts.at(-1), /## retry\nretry skill\n\nFollow retry\.\n\n## User request\nhello$/)
  const events = []
  for await (const event of agent.stream('streamed')) events.push(event)
  assert.equal(events.at(-1).type, 'run.finish')
  const generated = await agent.generate('check', { output: z.object({ ok: z.boolean() }) })
  assert.deepEqual(generated.data, { ok: true })

  // Once loaded successfully the state is cached forever: deleting the skill and
  // rewriting the config to a broken reference does not reload or fail.
  await rm(join(root, 'skills'), { recursive: true, force: true })
  await writeFile(file, JSON.stringify({ version: 1, skills: ['./skills/missing'] }))
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: [], plugins: [] })
  assert.equal((await agent.run('cached')).text, 'done')
  assert.match(prompts.at(-1), /## retry\s/)
})

test('a state build failure after a successful load is also retried', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const skillDir = join(root, 'skills', 'retry')
  await mkdir(skillDir, { recursive: true })
  await writeFile(join(skillDir, 'SKILL.md'), skillFile('Follow retry.'))

  // The first load yields a duplicate tool name, so buildState throws after
  // loadExtensions itself succeeded. Both caches must be cleared so the next
  // call loads again and can succeed once the duplicate is gone.
  const duplicate = tool({
    name: 'dup',
    description: 'Duplicate tool',
    input: z.object({}),
    output: z.object({}),
    authorize: () => true,
    execute: () => ({}),
  })
  const state = { reads: 0, duplicate: true }
  const extensions = {
    get skills() {
      state.reads++
      return [skillDir]
    },
    get plugins() {
      state.reads++
      return []
    },
    get manifests() {
      state.reads++
      return []
    },
    get tools() {
      state.reads++
      return state.duplicate ? [duplicate] : []
    },
    get mcp() {
      state.reads++
      return []
    },
  }
  let prompts = 0
  const agent = host(
    () => {
      prompts++
      return { text: 'done' }
    },
    { extensions, tools: [duplicate] },
  )
  await assert.rejects(agent.ready(), { code: 'INVALID_INPUT' })
  await assert.rejects(agent.run('hi'), { code: 'INVALID_INPUT' })
  const firstReads = state.reads
  assert.ok(firstReads > 0)
  assert.equal(prompts, 0)

  state.duplicate = false
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: ['dup'], plugins: [] })
  assert.ok(state.reads > firstReads, 'buildState failure must clear the extension cache')
  assert.equal((await agent.run('ok')).text, 'done')
  assert.equal(prompts, 1)
})

test('concurrent first-use calls share one extension load; a shared failure still retries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-share-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const skillDir = join(root, 'skills', 'retry')

  // Baseline: one loadExtensions call reads each extension option once.
  await mkdir(skillDir, { recursive: true })
  await writeFile(join(skillDir, 'SKILL.md'), skillFile('Follow retry.'))
  const baseline = instrumentedExtensions(skillDir)
  const probe = host(() => ({ text: 'done' }), { extensions: baseline.extensions })
  assert.deepEqual(await probe.ready(), { profile: 'host', tools: [], plugins: [] })
  const perLoad = baseline.state.reads
  assert.ok(perLoad > 0)

  // Concurrent first-use calls on a fresh agent all share the single load.
  await rm(skillDir, { recursive: true, force: true })
  const failing = instrumentedExtensions(skillDir)
  const agent = host(() => ({ text: 'done' }), { extensions: failing.extensions })
  const settled = await Promise.allSettled([agent.ready(), agent.ready(), agent.run('a'), agent.ready()])
  assert.ok(settled.every((entry) => entry.status === 'rejected'))
  assert.ok(settled.every((entry) => entry.reason.code === 'INVALID_INPUT'))
  assert.equal(failing.state.reads, perLoad, 'concurrent callers must share one load attempt')

  // Repairing the skill directory lets the same agent retry and succeed.
  await mkdir(skillDir, { recursive: true })
  await writeFile(join(skillDir, 'SKILL.md'), skillFile('Follow retry.'))
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: [], plugins: [] })
  assert.equal(failing.state.reads, perLoad * 2, 'the shared failure resets both caches')

  // Four concurrent successful calls now share the second load and stay cached.
  const concurrent = await Promise.all([agent.ready(), agent.run('a'), agent.ready(), agent.run('b')])
  assert.equal(concurrent[1].text, 'done')
  assert.equal(failing.state.reads, perLoad * 2)
})
