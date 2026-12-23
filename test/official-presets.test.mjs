import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { manifest, validateEntries } from '../dist/contracts/plugin.js'
import { catalogEntry, searchPlugins } from '../dist/tooling/plugins/catalog.js'

const cli = resolve('dist/cli.js')
const manifestFile = resolve('examples/dsh-plugins.json')
const manifestSource = readFileSync(manifestFile, 'utf8')
const entries = manifest.parse(JSON.parse(manifestSource))
const byId = new Map(entries.map((entry) => [entry.id, entry]))

const officialPinnedIds = ['todo', 'time-context', 'tool-jobs', 'timeline', 'tool-present']
const docsOnlyPackages = [
  '@deepseek-ai/dsh-tool-web',
  '@deepseek-ai/dsh-web-fetch-http',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-plan-mode',
  '@deepseek-ai/dsh-tool-goal',
  '@deepseek-ai/dsh-tool-schedule',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-experimental-session-search',
  '@deepseek-ai/dsh-experimental-auto-review',
  '@deepseek-ai/dsh-token-meter',
]
const excludedFamilies = [
  /^@deepseek-ai\/cordis(?:-|$)/,
  /^@deepseek-ai\/dsh-(?:tool-)?fs(?:-|$)/,
  /^@deepseek-ai\/dsh-(?:tool-)?bash(?:-|$)/,
  /^@deepseek-ai\/dsh-(?:tool-)?pwsh(?:-|$)/,
  /^@deepseek-ai\/dsh-(?:tool-)?terminal(?:-|$)/,
  /^@deepseek-ai\/dsh-(?:[a-z0-9-]*-)?worktree(?:-|$)/,
  /^@deepseek-ai\/dsh-(?:[a-z0-9-]*-)?office-frame(?:-|$)/,
]

test('official DSH preset manifest parses with pinned safe entries', () => {
  assert.doesNotThrow(() => validateEntries(entries))
  for (const id of officialPinnedIds) assert.ok(byId.has(id), `missing official preset ${id}`)
  for (const entry of entries) {
    assert.equal(entry.version, '0.3.0-rc.4', `${entry.id} version pin`)
    assert.match(entry.package, /^@deepseek-ai\/dsh-/, `${entry.id} official DSH package`)
    assert.ok(entry.tools.length > 0 || entry.contextIncludes, `${entry.id} capability`)
    if (entry.probe) {
      assert.ok(entry.tools.includes(entry.probe.tool), `${entry.id} probe tool declared`)
      assert.ok(entry.probe.expectedText.length > 0, `${entry.id} probe expectation`)
    }
  }

  assert.deepEqual(byId.get('todo').tools, ['todo_write'])
  assert.deepEqual(byId.get('time-context').tools, [])
  assert.equal(byId.get('time-context').contextIncludes, 'Time sampled while preparing turn')

  assert.match(byId.get('tool-jobs').package, /dsh-tool-jobs$/)
  assert.deepEqual(byId.get('tool-jobs').tools, ['job_output', 'job_list', 'job_kill'])
  assert.deepEqual(byId.get('tool-jobs').probe, {
    tool: 'job_list',
    args: {},
    expectedText: '(no background jobs)',
  })

  assert.match(byId.get('timeline').package, /dsh-timeline$/)
  assert.deepEqual(byId.get('timeline').tools, [
    'timeline_tree',
    'timeline_tasks',
    'timeline_pull',
    'timeline_read',
    'timeline_reply',
  ])
  // Timeline hides todo_write by default; allowTodo keeps the todo preset usable together.
  assert.equal(byId.get('timeline').config.allowTodo, true)
  assert.deepEqual(byId.get('timeline').probe, {
    tool: 'timeline_pull',
    args: {},
    expectedText:
      '{"tree":null,"next":"plan","counts":{"active":0,"pending":0,"blocked":0,"paused":0,"done":0},"tasks":[],"total":0,"hasMore":false}',
  })

  assert.match(byId.get('tool-present').package, /dsh-tool-present$/)
  assert.deepEqual(byId.get('tool-present').tools, ['present'])
  assert.deepEqual(byId.get('tool-present').probe, {
    tool: 'present',
    args: { files: [{ path: '/usr/bin/env', description: 'Runtime helper' }] },
    expectedText: 'Presented /usr/bin/env',
  })
})

test('official presets exclude OS, terminal, worktree, cordis and unverified candidates', () => {
  const packages = entries.map((entry) => entry.package)
  const ids = entries.map((entry) => entry.id)
  for (const entry of entries) {
    for (const pattern of excludedFamilies)
      assert.doesNotMatch(entry.package, pattern, `${entry.id} must not include excluded family`)
    assert.doesNotMatch(entry.id, /(?:^|[-_])(?:fs|bash|pwsh|terminal|cordis|worktree|office-frame)(?:[-_]|$)/)
  }
  for (const pkg of docsOnlyPackages)
    assert.ok(!packages.includes(pkg), `${pkg} is docs-only and must not be a manifest preset`)
  assert.ok(!ids.includes('session-search'))
  assert.ok(!ids.includes('auto-review'))
  assert.ok(!ids.includes('token-meter'))
  assert.ok(!ids.includes('tool-web'))
})

test('catalog search finds every official preset entry and tool', () => {
  const catalog = searchPlugins()
  for (const id of officialPinnedIds) {
    const entry = byId.get(id)
    const hit = catalog.find((plugin) => plugin.id === id)
    assert.ok(hit, `catalog search missing ${id}`)
    assert.equal(hit.package, entry.package)
    assert.equal(hit.version, entry.version)
    assert.deepEqual(hit.tools, entry.tools)
    assert.deepEqual(catalogEntry(id), entry)
    assert.deepEqual(catalogEntry(entry.package + '@' + entry.version), entry)
  }
  for (const [tool, id] of [
    ['todo_write', 'todo'],
    ['job_list', 'tool-jobs'],
    ['timeline_pull', 'timeline'],
    ['present', 'tool-present'],
  ]) {
    assert.ok(
      searchPlugins(tool).some((plugin) => plugin.id === id),
      `catalog search by tool ${tool}`,
    )
  }
  for (const pkg of docsOnlyPackages)
    assert.throws(() => catalogEntry(pkg), { code: 'INVALID_INPUT' }, `${pkg} is not a catalog preset`)
})

test('CLI search and DSH verify accept the official preset manifest', () => {
  const search = JSON.parse(
    execFileSync(process.execPath, [cli, 'plugins', 'search', '--local', '--json'], {
      encoding: 'utf8',
      timeout: 60000,
    }),
  )
  const ids = search.plugins.map((plugin) => plugin.id)
  for (const id of officialPinnedIds) assert.ok(ids.includes(id), `CLI search missing ${id}`)

  const verified = JSON.parse(
    execFileSync(process.execPath, [cli, 'plugins', 'verify', manifestFile, '--json'], {
      encoding: 'utf8',
      timeout: 180000,
    }),
  )
  assert.equal(verified.ok, true)
  assert.equal(verified.profile, 'sdk-minimal')
  assert.deepEqual(verified.plugins, ['todo', 'time-context', 'tool-jobs', 'timeline', 'tool-present'])
  const checks = Object.fromEntries(verified.checks.map((row) => [row.id, row]))
  assert.equal(checks.todo.verifiedTool, 'todo_write')
  assert.equal(checks['time-context'].contextChecked, true)
  assert.equal(checks['time-context'].verifiedTool, null)
  assert.equal(checks['tool-jobs'].verifiedTool, 'job_list')
  assert.equal(checks.timeline.verifiedTool, 'timeline_pull')
  assert.equal(checks['tool-present'].verifiedTool, 'present')
  assert.deepEqual(verified.tools, [
    'job_kill',
    'job_list',
    'job_output',
    'present',
    'timeline_pull',
    'timeline_read',
    'timeline_reply',
    'timeline_tasks',
    'timeline_tree',
    'todo_write',
  ])
})
