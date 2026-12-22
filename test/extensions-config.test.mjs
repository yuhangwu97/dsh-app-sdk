import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createAgent, loadExtensions, loadSkill, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { addSkillCommand } from '../dist/tooling/ecosystem.js'
import { loadRawExtensionConfig, saveRawExtensionConfig } from '../dist/tooling/extensions-file.js'

const calcNames = [
  'basic_arithmetic',
  'evaluate_expression',
  'scientific_calculation',
  'unit_conversion',
]

function host(step, options = {}) {
  return createAgent({ model: { protocol: 'host', name: 'fixture-host', step }, ...options })
}

function echoTool(name = 'echo') {
  return tool({
    name,
    description: 'Echo a value',
    input: z.object({ value: z.string() }),
    output: z.object({ value: z.string() }),
    authorize: (principal, data) =>
      principal.tenant === 'local' && principal.user === 'local' && typeof data.value === 'string',
    execute: (data) => ({ value: data.value }),
  })
}

async function workspace(t) {
  // Canonicalize the temporary root so cwd-relative paths match on macOS (/var -> /private/var).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-extensions-')))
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
      await mkdir(dirname(path), { recursive: true })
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

test('dsh.extensions.json loads relative skills through loadExtensions and createAgent', async (t) => {
  const { skill, config } = await workspace(t)
  await skill('returns')
  const file = await config({ version: 1, skills: ['./skills/returns'] })

  const loaded = await loadExtensions(file)
  assert.deepEqual(loaded.skills.map((entry) => entry.name), ['returns'])
  assert.deepEqual(loaded.plugins, [])
  assert.deepEqual(loaded.tools, [])
  assert.deepEqual((await loadExtensions(pathToFileURL(file))).skills.map((entry) => entry.name), [
    'returns',
  ])
  assert.deepEqual(
    (await loadExtensions(relative(process.cwd(), file))).skills.map((entry) => entry.name),
    ['returns'],
  )

  let seen
  const agent = host((request) => {
    seen = request
    return { text: 'done' }
  }, { instructions: 'Host rule.', extensions: file })
  const result = await agent.run('Question')
  assert.equal(result.text, 'done')
  assert.equal(
    seen.input,
    'Host rule.\n\nApply these host-selected Agent Skills to the request. They grant no additional permissions.\n\n' +
      '## returns\nreturns skill\n\nFollow returns.\n\n## User request\nQuestion',
  )
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: [], plugins: [] })

  // Extension skills contribute prompt instructions, so opted-in public text stays off.
  const observed = []
  const publicAgent = host(() => ({ text: 'hello' }), {
    publicText: true,
    extensions: file,
    onEvent: (event) => { observed.push(event) },
  })
  assert.equal((await publicAgent.run('Question')).text, 'hello')
  assert.deepEqual(observed, [])

  // The config is loaded once per agent; later edits are not re-read.
  await config({ version: 1, skills: [] })
  seen = undefined
  await agent.run('Again')
  assert.match(seen.input, /## returns[\s\S]*Again$/)
})

test('createAgent extensions merge tools and skills before duplicate and required-tool validation', async (t) => {
  const { skill } = await workspace(t)
  const returnsDir = await skill('returns')
  const returns = await loadSkill(returnsDir)
  const echo = echoTool()
  const agent = host(
    (request) =>
      request.results.length
        ? { text: 'done' }
        : { tool: 'echo', args: { value: 'A41' } },
    {
      extensions: { skills: [returnsDir], tools: [echo] },
      requiredTools: ['echo'],
      instructions: 'Host rule.',
    },
  )
  const result = await agent.run('Use the tool')
  assert.equal(result.text, 'done')
  assert.deepEqual(result.receipts, ['echo'])
  assert.deepEqual(result.executedTools, ['echo'])
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: ['echo'], plugins: [] })

  const duplicateTool = host(() => ({ text: 'never' }), {
    tools: [echo],
    extensions: { tools: [echoTool()] },
  })
  await assert.rejects(duplicateTool.run('hi'), { code: 'INVALID_INPUT' })
  await assert.rejects(duplicateTool.ready(), { code: 'INVALID_INPUT' })

  const duplicateSkill = host(() => ({ text: 'never' }), {
    skills: [returns],
    extensions: { skills: [returnsDir] },
  })
  await assert.rejects(duplicateSkill.run('hi'), { code: 'INVALID_INPUT' })

  const missingRequired = host(() => ({ text: 'never' }), {
    extensions: { tools: [echo] },
    requiredTools: ['missing'],
  })
  await assert.rejects(missingRequired.run('hi'), { code: 'INVALID_INPUT' })

  const baseSkills = []
  const extensionDirs = []
  for (let i = 0; i < 5; i++) baseSkills.push(await loadSkill(await skill('base-' + i)))
  for (let i = 0; i < 4; i++) extensionDirs.push(await skill('ext-' + i))
  const tooMany = host(() => ({ text: 'never' }), {
    skills: baseSkills,
    extensions: { skills: extensionDirs },
  })
  // Five base skills plus four distinct extension skills exceed the active-skill limit.
  await assert.rejects(tooMany.run('hi'), { code: 'INVALID_INPUT' })
})

test('extensions load lazily before ready, stream and generate', async (t) => {
  const { skill, config } = await workspace(t)
  await skill('returns')
  const file = await config({ version: 1, skills: ['./skills/returns'] })
  const seen = []
  const agent = host((request) => {
    seen.push(request.input)
    return request.input.includes('Return only JSON matching this schema:')
      ? { text: '{"ok":true}' }
      : { text: 'done' }
  }, { extensions: file })

  const generated = await agent.generate('Check', { output: z.object({ ok: z.boolean() }) })
  assert.deepEqual(generated.data, { ok: true })
  assert.match(
    seen[0],
    /^Return only JSON matching this schema: \{.*\}\nApply these host-selected Agent Skills to the request\.[\s\S]*## returns[\s\S]*## User request\nCheck$/,
  )

  const events = []
  for await (const event of agent.stream('Streamed')) events.push(event)
  assert.equal(events.at(-1).type, 'run.finish')
  assert.equal(events.at(-1).result.text, 'done')
  assert.match(seen[1], /## returns[\s\S]*Streamed$/)

  // Invalid extension configuration surfaces on first use, not at construction.
  const broken = host(() => ({ text: 'never' }), {
    extensions: join(dirname(file), 'missing.json'),
  })
  await assert.rejects(broken.ready(), { code: 'INVALID_INPUT' })
  await assert.rejects(broken.run('hi'), { code: 'INVALID_INPUT' })
  const brokenEvents = []
  for await (const event of broken.stream('hi')) brokenEvents.push(event)
  assert.deepEqual(brokenEvents, [
    { type: 'run.start' },
    { type: 'run.error', code: 'INVALID_INPUT' },
  ])
})

test('dsh.extensions.json resolves relative plugin and manifest paths against the config directory', async (t) => {
  const { root, config, plugin } = await workspace(t)
  await plugin('plugins/calc')
  const pluginFile = await config({
    version: 1,
    plugins: [{ source: './plugins/calc', trust: true, version: '0.2.1', tools: calcNames }],
  })
  const loadedPlugin = await loadExtensions(pluginFile)
  assert.equal(loadedPlugin.plugins.length, 1)
  assert.equal(loadedPlugin.plugins[0].id, 'calculator')
  assert.deepEqual(loadedPlugin.plugins[0].tools, calcNames)

  await plugin('node_modules/dsh-plugin-calculator')
  await writeFile(
    join(root, 'plugins.json'),
    JSON.stringify([
      {
        id: 'calculator',
        package: 'dsh-plugin-calculator',
        version: '0.2.1',
        tools: calcNames,
      },
    ]),
  )
  const manifestFile = await config({
    version: 1,
    manifests: [
      { file: './plugins.json', trust: true, allow: { 'dsh-plugin-calculator@0.2.1': calcNames } },
    ],
  })
  const loadedManifest = await loadExtensions(manifestFile)
  assert.equal(loadedManifest.plugins.length, 1)
  assert.equal(loadedManifest.plugins[0].id, 'calculator')

  // Extension plugins are merged before the host-model/plugin conflict check.
  const conflict = host(() => ({ text: 'never' }), { extensions: manifestFile })
  await assert.rejects(conflict.ready(), { code: 'INVALID_INPUT' })

  // Duplicate plugin IDs are rejected after resolution.
  const duplicate = await config({
    version: 1,
    plugins: [
      { source: './plugins/calc', trust: true, version: '0.2.1', tools: calcNames },
      { source: './plugins/calc', trust: true, version: '0.2.1', tools: calcNames },
    ],
  }, 'duplicate.json')
  await assert.rejects(loadExtensions(duplicate), { code: 'INVALID_INPUT' })
})

test('extension config files fail closed on invalid content', async (t) => {
  const { root, skill, config } = await workspace(t)
  await skill('returns')
  await mkdir(join(root, 'skills', 'other', 'returns'), { recursive: true })
  await writeFile(
    join(root, 'skills', 'other', 'returns', 'SKILL.md'),
    '---\nname: returns\ndescription: other skill\n---\nOther.',
  )

  for (const data of [
    { version: 0, skills: ['./skills/returns'] },
    { version: '1', skills: [] },
    { version: 1, unknown: true },
    { version: 1, tools: [] },
    { version: 1, skills: 'skills/returns' },
    { version: 1, skills: [42] },
    { version: 1, skills: Array.from({ length: 9 }, () => './skills/returns') },
    { version: 1, plugins: 'nope' },
    { version: 1, manifests: {} },
    { version: 1, mcp: 'nope' },
    { version: 1, mcp: [{ id: 'bad' }] },
    { version: 1, skills: ['./skills/returns', './skills/other/returns'] },
  ]) {
    await assert.rejects(loadExtensions(await config(data)), { code: 'INVALID_INPUT' })
  }

  for (const text of ['{not json', '[]', 'null', '1', '"text"']) {
    await assert.rejects(loadExtensions(await config(text, 'raw.json')), { code: 'INVALID_INPUT' })
  }

  const big = join(root, 'big.json')
  await writeFile(big, JSON.stringify({ version: 1, skills: [], pad: 'x'.repeat(1024 * 1024) }))
  await assert.rejects(loadExtensions(big), { code: 'INVALID_INPUT' })

  await assert.rejects(loadExtensions(join(root, 'missing.json')), { code: 'INVALID_INPUT' })
  await assert.rejects(loadExtensions(root), { code: 'INVALID_INPUT' })
  await assert.rejects(loadExtensions('https://example.org/dsh.extensions.json'), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(loadExtensions(new URL('https://example.org/dsh.extensions.json')), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(loadExtensions({ tools: [echoTool()], unknown: true }), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(loadExtensions({ tools: [echoTool(), echoTool()] }), {
    code: 'INVALID_INPUT',
  })
})

test('dsh.extensions.json loads MCP entries and duplicate validation includes MCP tools', async (t) => {
  const { config, plugin } = await workspace(t)
  const fixture = join(process.cwd(), 'test', 'fixtures', 'mcp-echo-server.mjs')
  const entry = {
    id: 'echo',
    command: process.execPath,
    args: [fixture],
    tools: [{ name: 'mcp_echo', remoteName: 'echo.lookup' }],
  }
  const file = await config({ version: 1, mcp: [entry] })
  const loaded = await loadExtensions(file)
  assert.deepEqual(loaded.tools.map((tool) => tool.name), ['mcp_echo'])

  const seen = []
  const agent = host(
    (request) => {
      seen.push(request)
      return request.results.length
        ? { text: 'done' }
        : { tool: 'mcp_echo', args: { value: 'A41' } }
    },
    { extensions: file, requiredTools: ['mcp_echo'] },
  )
  const result = await agent.run('Call echo')
  assert.equal(result.text, 'done')
  assert.deepEqual(result.receipts, ['mcp_echo'])
  assert.deepEqual(result.executedTools, ['mcp_echo'])
  assert.equal(seen[1].results.length, 1)
  assert.equal(seen[1].results[0].tool, 'mcp_echo')
  assert.deepEqual(seen[1].results[0].args, { value: 'A41' })
  assert.deepEqual(JSON.parse(JSON.parse(seen[1].results[0].result)), { value: 'A41' })
  assert.deepEqual(await agent.ready(), { profile: 'host', tools: ['mcp_echo'], plugins: [] })
  await assert.rejects(agent.run('Call echo', { tenant: 'other', user: 'kai' }), { code: 'DENIED' })

  // MCP tools participate in duplicate tool checks against programmatic and plugin tools.
  await assert.rejects(
    loadExtensions({ mcp: [entry], tools: [echoTool('mcp_echo')] }),
    { code: 'INVALID_INPUT' },
  )
  await plugin('plugins/calc')
  const colliding = await config({
    version: 1,
    plugins: [{ source: './plugins/calc', trust: true, version: '0.2.1', tools: calcNames }],
    mcp: [
      {
        ...entry,
        tools: [{ name: 'basic_arithmetic', remoteName: 'echo.lookup' }],
      },
    ],
  }, 'collision.json')
  await assert.rejects(loadExtensions(colliding), { code: 'INVALID_INPUT' })

  const duplicateMcp = await config({
    version: 1,
    mcp: [
      { ...entry, id: 'first' },
      { ...entry, id: 'second' },
    ],
  }, 'duplicate-mcp.json')
  await assert.rejects(loadExtensions(duplicateMcp), { code: 'INVALID_INPUT' })
})

test('dsh.extensions.json resolves MCP cwd relative to the config directory; programmatic options keep cwd untouched', async (t) => {
  const { root, config } = await workspace(t)
  const fixture = join(process.cwd(), 'test', 'fixtures', 'mcp-echo-server.mjs')
  const cwdName = 'mcp-cwd-' + Math.random().toString(36).slice(2, 10)
  await mkdir(join(root, cwdName), { recursive: true })
  const entry = {
    id: 'cwd_echo',
    command: process.execPath,
    args: [fixture],
    cwd: './' + cwdName,
    tools: [{ name: 'mcp_echo', remoteName: 'echo.lookup' }],
  }
  const file = await config({ version: 1, mcp: [entry] })
  const loaded = await loadExtensions(file)
  assert.deepEqual(loaded.tools.map((tool) => tool.name), ['mcp_echo'])
  const result = await loaded.tools[0].invoke(
    { value: 'A41' },
    { principal: { tenant: 'local', user: 'local' }, signal: new AbortController().signal },
  )
  assert.deepEqual(JSON.parse(JSON.parse(result)), { value: 'A41' })

  // The config file resolves cwd against its own directory; the same relative
  // value passed programmatically is resolved against the process cwd (where the
  // directory does not exist), so the programmatic entry fails to spawn.
  await assert.rejects(loadExtensions({ mcp: [entry] }), { code: 'NOT_CONFIGURED' })

  // An absolute cwd stays unchanged in both paths.
  const absolute = { ...entry, cwd: join(root, cwdName) }
  assert.deepEqual(
    (await loadExtensions(await config({ version: 1, mcp: [absolute] }, 'absolute-cwd.json'))).tools.map(
      (tool) => tool.name,
    ),
    ['mcp_echo'],
  )
  assert.deepEqual(
    (await loadExtensions({ mcp: [absolute] })).tools.map((tool) => tool.name),
    ['mcp_echo'],
  )

  // Invalid cwd types still fail closed in files and programmatic options.
  await assert.rejects(
    loadExtensions(await config({ version: 1, mcp: [{ ...entry, cwd: 5 }] }, 'bad-cwd.json')),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(loadExtensions({ mcp: [{ ...entry, cwd: 5 }] }), { code: 'INVALID_INPUT' })
})

test('raw extension config helpers bound input and write atomically', async (t) => {
  const { root } = await workspace(t)
  const file = join(root, 'nested', 'dsh.extensions.json')
  await saveRawExtensionConfig(file, { version: 1, skills: [] })
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await loadRawExtensionConfig(file), { version: 1, skills: [] })
  assert.deepEqual(await readdir(dirname(file)), ['dsh.extensions.json'])

  for (const bad of ['[]', 'null', '1', '"text"', '{bad json']) {
    await writeFile(file, bad)
    await assert.rejects(loadRawExtensionConfig(file), { code: 'INVALID_INPUT' })
  }
  await writeFile(file, 'x'.repeat(1024 * 1024 + 1))
  await assert.rejects(loadRawExtensionConfig(file), { code: 'INVALID_INPUT' })
  await assert.rejects(loadRawExtensionConfig(join(root, 'missing.json')), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(saveRawExtensionConfig(file, []), { code: 'INVALID_INPUT' })
  await assert.rejects(saveRawExtensionConfig(file, { bad: 1n }), { code: 'INVALID_INPUT' })
  await assert.rejects(saveRawExtensionConfig(' ', {}), { code: 'INVALID_INPUT' })
})

test('addSkillCommand creates, updates and preserves dsh.extensions.json', async (t) => {
  const { root, skill } = await workspace(t)
  const returns = await skill('returns')
  const replies = await skill('replies')
  const file = join(root, 'dsh.extensions.json')

  const first = await addSkillCommand([returns, '--config', file])
  assert.deepEqual(first.skill, { name: 'returns', description: 'returns skill' })
  assert.equal(first.added, true)
  assert.equal(first.config, file)
  assert.match(first.next, /^createAgent\(\{ extensions: '.*dsh\.extensions\.json' \}\)$/)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  let data = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(data, { version: 1, skills: ['skills/returns'] })
  assert.deepEqual((await loadExtensions(file)).skills.map((entry) => entry.name), ['returns'])

  // Existing keys, including unknown plugin/manifest/mcp payloads, are preserved.
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      skills: ['skills/returns'],
      plugins: [{ marker: 'keep' }],
      manifests: [{ marker: 'keep' }],
      mcp: [{ marker: 'keep' }],
    }),
  )
  const second = await addSkillCommand([replies, '--config=' + file, '--json'])
  assert.equal(second.skill.name, 'replies')
  data = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(data, {
    version: 1,
    skills: ['skills/returns', 'skills/replies'],
    plugins: [{ marker: 'keep' }],
    manifests: [{ marker: 'keep' }],
    mcp: [{ marker: 'keep' }],
  })

  // A missing version is filled in; the stored path stays relative to the config dir.
  const nestedSkill = await skill('local')
  const nestedConfig = await (async () => {
    const path = join(root, 'nested', 'dsh.extensions.json')
    await mkdir(dirname(path), { recursive: true })
    await cp(nestedSkill, join(root, 'nested', 'skills', 'local'), { recursive: true })
    return path
  })()
  const third = await addSkillCommand([join(root, 'nested', 'skills', 'local'), '--config', nestedConfig])
  assert.equal(third.skill.name, 'local')
  assert.deepEqual(JSON.parse(await readFile(nestedConfig, 'utf8')), {
    version: 1,
    skills: ['skills/local'],
  })
  assert.deepEqual(
    (await loadExtensions(nestedConfig)).skills.map((entry) => entry.name),
    ['local'],
  )

  // A skill outside the config directory is stored as an absolute path.
  const outsideConfig = join(root, 'other', 'dsh.extensions.json')
  const outside = await addSkillCommand([returns, '--config', outsideConfig])
  assert.equal(outside.skill.name, 'returns')
  assert.ok(isAbsolute(JSON.parse(await readFile(outsideConfig, 'utf8')).skills[0]))
  assert.deepEqual((await loadExtensions(outsideConfig)).skills.map((entry) => entry.name), [
    'returns',
  ])
})

test('addSkillCommand rejects duplicates, invalid skills, bad flags and bad configs', async (t) => {
  const { root, skill } = await workspace(t)
  const returns = await skill('returns')
  await skill('other-name')
  await mkdir(join(root, 'skills', 'other', 'returns'), { recursive: true })
  await writeFile(
    join(root, 'skills', 'other', 'returns', 'SKILL.md'),
    '---\nname: returns\ndescription: other skill\n---\nOther.',
  )
  await mkdir(join(root, 'broken'), { recursive: true })
  const file = join(root, 'dsh.extensions.json')

  await addSkillCommand([returns, '--config', file])
  const before = await readFile(file, 'utf8')
  await assert.rejects(addSkillCommand([returns, '--config', file]), { code: 'INVALID_INPUT' })
  await assert.rejects(
    addSkillCommand([join(root, 'skills', 'other', 'returns'), '--config', file]),
    { code: 'INVALID_INPUT' },
  )
  assert.equal(await readFile(file, 'utf8'), before)

  await assert.rejects(
    addSkillCommand([join(root, 'broken'), '--config', join(root, 'fresh.json')]),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(readFile(join(root, 'fresh.json')), { code: 'ENOENT' })

  for (const badConfig of [
    { version: 2, skills: [] },
    { version: 1, skills: [], unknown: true },
    { version: 1, skills: 'returns' },
    { version: 1, skills: [42] },
    { version: 1, plugins: 'nope' },
    { version: 1, skills: Array.from({ length: 8 }, (_, i) => 'skills/' + i) },
  ]) {
    const bad = join(root, 'bad.json')
    await writeFile(bad, JSON.stringify(badConfig))
    const contents = await readFile(bad, 'utf8')
    await assert.rejects(addSkillCommand([returns, '--config', bad]), { code: 'INVALID_INPUT' })
    assert.equal(await readFile(bad, 'utf8'), contents)
  }

  // An existing skill entry that cannot be read fails closed.
  const brokenRef = join(root, 'broken-ref.json')
  await writeFile(brokenRef, JSON.stringify({ version: 1, skills: ['skills/missing'] }))
  await assert.rejects(addSkillCommand([returns, '--config', brokenRef]), {
    code: 'INVALID_INPUT',
  })

  // Duplicate entries already present in the config are rejected too.
  const duplicatePath = join(root, 'duplicate-path.json')
  await writeFile(
    duplicatePath,
    JSON.stringify({ version: 1, skills: ['skills/returns', 'skills/returns'] }),
  )
  await assert.rejects(addSkillCommand([join(root, 'skills', 'other-name'), '--config', duplicatePath]), {
    code: 'INVALID_INPUT',
  })
  const duplicateName = join(root, 'duplicate-name.json')
  await writeFile(
    duplicateName,
    JSON.stringify({ version: 1, skills: ['skills/returns', 'skills/other/returns'] }),
  )
  await assert.rejects(addSkillCommand([join(root, 'skills', 'other-name'), '--config', duplicateName]), {
    code: 'INVALID_INPUT',
  })

  for (const args of [
    [],
    ['--config', file],
    [returns, returns, '--config', file],
    [returns, '--bogus', '--config', file],
    [returns, '--config'],
    [returns, '--config', '--json'],
  ]) {
    await assert.rejects(addSkillCommand(args), { code: 'INVALID_INPUT' })
  }
})

test('addSkillCommand defaults to dsh.extensions.json in the working directory', async (t) => {
  const { root, skill } = await workspace(t)
  const returns = await skill('returns')
  const previous = process.cwd()
  process.chdir(root)
  t.after(() => process.chdir(previous))
  const result = await addSkillCommand([returns])
  assert.equal(result.config, 'dsh.extensions.json')
  assert.equal(result.next, "createAgent({ extensions: './dsh.extensions.json' })")
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dsh.extensions.json'), 'utf8')), {
    version: 1,
    skills: ['skills/returns'],
  })

  await cp(returns, join(root, 'nested', 'skills', 'returns'), { recursive: true })
  const nested = await addSkillCommand([
    join(root, 'nested', 'skills', 'returns'),
    '--config',
    'nested/extensions.json',
  ])
  assert.equal(nested.config, 'nested/extensions.json')
  assert.equal(nested.next, "createAgent({ extensions: './nested/extensions.json' })")
  assert.deepEqual(JSON.parse(await readFile(join(root, 'nested', 'extensions.json'), 'utf8')), {
    version: 1,
    skills: ['skills/returns'],
  })
  assert.deepEqual(
    (await loadExtensions(join(root, 'nested', 'extensions.json'))).skills.map((entry) => entry.name),
    ['returns'],
  )
})
