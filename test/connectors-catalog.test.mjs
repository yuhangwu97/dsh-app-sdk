import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  CONNECTOR_IDS,
  CONNECTOR_INSTALL_PROFILE,
  CONNECTOR_PIN,
  connectorEntry,
  connectorInstallCommand,
  connectorsCommand,
  installConnector,
  parseConnectorManifest,
  readConnectorCatalog,
  searchConnectors,
} from '../dist/tooling/connectors-catalog.js'
import { searchPlugins } from '@yuhangwu97/dsh-app-sdk/tooling'

const cli = resolve('dist/cli.js')
const connectorsFile = resolve('examples/dsh-connectors.json')
const mcpPresetsFile = resolve('examples/mcp-presets.json')
const rawConnectors = JSON.parse(await readFile(connectorsFile, 'utf8'))
const entries = parseConnectorManifest(rawConnectors)
const byId = new Map(entries.map((entry) => [entry.id, entry]))
const expectedPackages = {
  feishu: '@deepseek-ai/dsh-feishu',
  wecom: '@deepseek-ai/dsh-wecom',
  dingtalk: '@deepseek-ai/dsh-dingtalk',
  'tencent-meeting': '@deepseek-ai/dsh-tencent-meeting',
  notion: '@deepseek-ai/dsh-notion',
  'tencent-docs': '@deepseek-ai/dsh-tencent-docs',
  linear: '@deepseek-ai/dsh-linear',
}
const expectedTitles = {
  feishu: { en: 'Feishu', zh: '飞书' },
  wecom: { en: 'WeCom', zh: '企业微信' },
  dingtalk: { en: 'DingTalk', zh: '钉钉' },
  'tencent-meeting': { en: 'Tencent Meeting', zh: '腾讯会议' },
  notion: { en: 'Notion', zh: 'Notion' },
  'tencent-docs': { en: 'Tencent Docs', zh: '腾讯文档' },
  linear: { en: 'Linear', zh: 'Linear' },
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-connectors-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args, '--json'], {
    encoding: 'utf8',
    timeout: 30000,
    ...options,
  })
}

async function withFakeDsh(dir, fn) {
  const bin = join(dir, 'bin')
  const record = join(dir, 'argv.txt')
  await mkdir(bin, { recursive: true })
  const script = [
    '#!/bin/sh',
    'printf "%s\\n" "$@" > "$FAKE_DSH_RECORD"',
    'printf "FAKE_DSH_STDOUT_SECRET\\n"',
    'printf "FAKE_DSH_STDERR_SECRET\\n" >&2',
    'exit "${FAKE_DSH_EXIT:-0}"',
    '',
  ].join('\n')
  const executable = join(bin, 'dsh')
  await writeFile(executable, script)
  await chmod(executable, 0o755)
  const env = {
    ...process.env,
    PATH: bin + (process.env.PATH ? ':' + process.env.PATH : ''),
    FAKE_DSH_RECORD: record,
    ...(fn.exit !== undefined ? { FAKE_DSH_EXIT: String(fn.exit) } : {}),
  }
  return fn({ env, record })
}

test('official connector manifest has seven pinned DSH connector bundles', () => {
  assert.equal(CONNECTOR_PIN, '0.3.0-rc.4')
  assert.deepEqual(CONNECTOR_IDS, [
    'feishu',
    'wecom',
    'dingtalk',
    'tencent-meeting',
    'notion',
    'tencent-docs',
    'linear',
  ])
  assert.equal(entries.length, 7)
  assert.deepEqual(entries.map((entry) => entry.id), [...CONNECTOR_IDS])
  for (const entry of entries) {
    assert.equal(entry.package, expectedPackages[entry.id])
    assert.match(entry.package, /^@deepseek-ai\/dsh-/)
    assert.equal(entry.version, '0.3.0-rc.4')
    assert.deepEqual(entry.title, expectedTitles[entry.id])
    assert.ok(entry.description.en.trim() && entry.description.zh.trim())
    assert.ok(Array.isArray(entry.capabilities) && entry.capabilities.length > 0)
    assert.ok(entry.capabilities.every((item) => typeof item === 'string' && item.trim()))
    assert.equal(entry.kind, 'connector-bundle')
    assert.equal(entry.appRuntimePreset, false)
    assert.equal(entry.requiresDshProfile, true)
    assert.equal(
      entry.install,
      `dsh plugin --profile web add ${entry.package}@${entry.version}`,
    )
    assert.match(entry.docsUrl, /^https:\/\/github\.com\/deepseek-ai\/deepseek-harness\//)
    assert.match(entry.notes, /not an sdk-minimal app-runtime preset/)
    assert.match(entry.notes, /review/i)
    for (const forbidden of ['tools', 'probe', 'contextIncludes', 'config', 'community'])
      assert.equal(Object.hasOwn(entry, forbidden), false, `${entry.id} must not have ${forbidden}`)
  }
  // Connectors are profile bundles, not app-runtime capability presets.
  assert.ok(entries.every((entry) => entry.appRuntimePreset === false))
  assert.ok(entries.every((entry) => entry.requiresDshProfile === true))
  assert.equal(new Set(entries.map((entry) => entry.package)).size, 7)
})

test('connectors are absent from app-runtime preset catalogs and excluded families', async () => {
  const plugins = JSON.parse(await readFile(resolve('examples/dsh-plugins.json'), 'utf8'))
  const appRuntimePackages = new Set(plugins.map((entry) => entry.package))
  const appRuntimeIds = new Set(plugins.map((entry) => entry.id))
  const catalogPackages = new Set(searchPlugins().map((entry) => entry.package))
  for (const entry of entries) {
    assert.equal(appRuntimePackages.has(entry.package), false, `${entry.package} must not be an app-runtime preset`)
    assert.equal(appRuntimeIds.has(entry.id), false, `${entry.id} must not be an app-runtime preset id`)
    assert.equal(catalogPackages.has(entry.package), false, `${entry.package} must not be in searchPlugins()`)
    assert.doesNotMatch(
      entry.package,
      /^@deepseek-ai\/(?:cordis|dsh-(?:tool-)?(?:fs|bash|pwsh|terminal)|dsh-.*(?:worktree|office-frame))/,
    )
  }
})

test('connector manifest schema rejects malformed, duplicate, unbounded and unsafe entries', async () => {
  const invalidInput = { code: 'INVALID_INPUT' }
  const cases = [
    ['wrong pin', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, version: '0.3.0-rc.5' } : entry))],
    ['wrong package', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, package: '@deepseek-ai/dsh-wecom' } : entry))],
    ['wrong install profile', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, install: '@deepseek-ai/dsh-feishu' } : entry))],
    ['missing install command', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, install: 'dsh plugin add @deepseek-ai/dsh-feishu@0.3.0-rc.4' } : entry))],
    ['missing entries', rawConnectors.slice(0, 6)],
    ['duplicate id', rawConnectors.map((entry, index) => (index === 1 ? { ...entry, id: 'feishu', package: '@deepseek-ai/dsh-feishu' } : entry))],
    ['unknown capability field', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, tools: ['x'] } : entry))],
    ['wrong kind', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, kind: 'plugin-preset' } : entry))],
    ['app-runtime flag set', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, appRuntimePreset: true } : entry))],
    ['no profile requirement', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, requiresDshProfile: false } : entry))],
    ['os tool package', rawConnectors.map((entry) => (entry.id === 'feishu' ? { ...entry, package: '@deepseek-ai/dsh-tool-fs' } : entry))],
  ]
  for (const [name, value] of cases)
    assert.throws(() => parseConnectorManifest(value), invalidInput, name)

  await withTempDir(async (dir) => {
    const badJson = join(dir, 'bad.json')
    await writeFile(badJson, '{"not":"an array"}')
    await assert.rejects(readConnectorCatalog(badJson), (error) => {
      assert.equal(error.code, 'INVALID_INPUT')
      assert.doesNotMatch(error.message, new RegExp(dir))
      return true
    })
    await assert.rejects(searchConnectors('feishu', { manifest: badJson }), invalidInput)
    await assert.rejects(connectorsCommand(['list'], { manifest: badJson }), invalidInput)

    const missing = join(dir, 'missing.json')
    await assert.rejects(readConnectorCatalog(missing), invalidInput)

    const valid = join(dir, 'valid.json')
    await writeFile(valid, JSON.stringify(rawConnectors))
    const link = join(dir, 'link.json')
    await symlink(valid, link)
    await assert.rejects(readConnectorCatalog(link), invalidInput)

    const huge = join(dir, 'huge.json')
    await writeFile(huge, ' '.repeat(256 * 1024 + 1))
    await assert.rejects(readConnectorCatalog(huge), invalidInput)

    const directory = join(dir, 'directory.json')
    await writeFile(directory, 'x')
    await assert.rejects(readConnectorCatalog(dir), invalidInput)
  })

  await assert.rejects(searchConnectors('x'.repeat(129)), invalidInput)
  await assert.rejects(searchConnectors('feishu\u0000'), invalidInput)
  await assert.rejects(connectorEntry(''), invalidInput)
  await assert.rejects(connectorEntry('missing-connector'), invalidInput)
  await assert.rejects(connectorEntry('x'.repeat(215)), invalidInput)
  assert.throws(() => connectorInstallCommand({ id: 'feishu' }), invalidInput)
  await assert.rejects(connectorsCommand(['show', 'feishu']), invalidInput)
  await assert.rejects(connectorsCommand(['list', 'one', 'two']), invalidInput)
  await assert.rejects(connectorsCommand(['list', '--unknown']), invalidInput)
})

test('searchConnectors, connectorEntry and connectorInstallCommand resolve the catalog', async () => {
  assert.deepEqual(await searchConnectors(), entries)
  assert.deepEqual((await searchConnectors('feishu')).map((entry) => entry.id), ['feishu'])
  assert.deepEqual((await searchConnectors('飞书')).map((entry) => entry.id), ['feishu'])
  assert.deepEqual((await searchConnectors('@deepseek-ai/dsh-notion')).map((entry) => entry.id), ['notion'])
  assert.deepEqual((await searchConnectors('recordings')).map((entry) => entry.id), ['tencent-meeting'])
  assert.deepEqual((await searchConnectors('TO-DOS')).map((entry) => entry.id), ['wecom', 'dingtalk'])
  assert.deepEqual(await searchConnectors('does-not-exist'), [])

  assert.equal((await connectorEntry('feishu')).id, 'feishu')
  assert.equal((await connectorEntry('@deepseek-ai/dsh-linear')).id, 'linear')
  assert.equal((await connectorEntry('@deepseek-ai/dsh-dingtalk@0.3.0-rc.4')).id, 'dingtalk')
  assert.equal(
    connectorInstallCommand(await connectorEntry('wecom')),
    'dsh plugin --profile web add @deepseek-ai/dsh-wecom@0.3.0-rc.4',
  )
  for (const entry of entries)
    assert.equal(
      connectorInstallCommand(entry),
      `dsh plugin --profile web add ${entry.package}@0.3.0-rc.4`,
    )
  assert.equal(
    connectorInstallCommand({
      package: '@deepseek-ai/dsh-feishu',
      version: '0.3.0-rc.4',
    }),
    'dsh plugin --profile web add @deepseek-ai/dsh-feishu@0.3.0-rc.4',
  )
  assert.throws(
    () => connectorInstallCommand({ package: '@deepseek-ai/dsh-tool-fs', version: '0.3.0-rc.4' }),
    { code: 'INVALID_INPUT' },
  )
  assert.equal(
    connectorInstallCommand(await connectorEntry('feishu'), 'tui'),
    'dsh plugin --profile tui add @deepseek-ai/dsh-feishu@0.3.0-rc.4',
  )
  const feishuEntry = await connectorEntry('feishu')
  assert.throws(
    () => connectorInstallCommand(feishuEntry, 'Bad_Profile'),
    { code: 'INVALID_INPUT' },
  )
  const preview = await installConnector('feishu')
  assert.equal(preview.ok, true)
  assert.equal(preview.executed, false)
  assert.equal(preview.command, 'dsh plugin --profile web add @deepseek-ai/dsh-feishu@0.3.0-rc.4')
  assert.equal((await installConnector('feishu', { profile: 'tui' })).command, 'dsh plugin --profile tui add @deepseek-ai/dsh-feishu@0.3.0-rc.4')
  assert.equal((await installConnector('feishu', { trust: true, dryRun: true })).executed, false)
  await assert.rejects(installConnector('feishu', { profile: 'Bad_Profile' }), { code: 'INVALID_INPUT' })
  await assert.rejects(installConnector('missing', { trust: true }), { code: 'INVALID_INPUT' })
})

test('CLI connectors list returns the catalog, filters, and fails closed', async () => {
  const listed = runCli(['connectors', 'list'])
  assert.equal(listed.status, 0, listed.stderr)
  const all = JSON.parse(listed.stdout)
  assert.equal(all.ok, true)
  assert.deepEqual(all.connectors.map((entry) => entry.id), [...CONNECTOR_IDS])
  for (const entry of all.connectors) {
    assert.ok(entry.package)
    assert.ok(entry.version === '0.3.0-rc.4')
    assert.ok(entry.title.en && entry.title.zh)
    assert.ok(entry.description.en && entry.description.zh)
    assert.ok(entry.install.startsWith('dsh plugin --profile web add @deepseek-ai/dsh-'))
    assert.equal(entry.requiresDshProfile, true)
    assert.equal(entry.appRuntimePreset, false)
  }
  const filtered = JSON.parse(runCli(['connectors', 'list', '飞书']).stdout)
  assert.deepEqual(filtered.connectors.map((entry) => entry.id), ['feishu'])
  assert.deepEqual(JSON.parse(runCli(['connectors', 'list', 'missing']).stdout).connectors, [])

  for (const args of [
    ['connectors', 'list', '--bad'],
    ['connectors', 'show', 'feishu'],
    ['connectors', 'list', 'a', 'b'],
  ]) {
    const failed = runCli(args)
    assert.equal(failed.status, 1)
    const error = JSON.parse(failed.stderr)
    assert.equal(error.ok, false)
    assert.equal(error.code, 'INVALID_INPUT')
    assert.match(error.message, /connectors list/)
  }

  await withTempDir(async (dir) => {
    const valid = join(dir, 'valid.json')
    const raw = await readFile(connectorsFile, 'utf8')
    await writeFile(valid, raw)
    const env = { ...process.env, DSH_CONNECTORS_MANIFEST: valid }
    const loaded = runCli(['connectors', 'list', '--json'], { env })
    assert.equal(loaded.status, 0, loaded.stderr)
    assert.equal(JSON.parse(loaded.stdout).connectors.length, 7)

    const bad = join(dir, 'bad.json')
    await writeFile(bad, '[]')
    const failed = runCli(['connectors', 'list', '--json'], {
      env: { ...process.env, DSH_CONNECTORS_MANIFEST: bad },
    })
    assert.equal(failed.status, 1)
    const error = JSON.parse(failed.stderr)
    assert.equal(error.code, 'INVALID_INPUT')
    assert.match(error.message, /Invalid connector catalog/)
    assert.doesNotMatch(error.message, new RegExp(dir))
  })
})

test('connectors install previews by default and never executes without trust', async () => {
  await withTempDir(async (dir) => {
    await withFakeDsh(dir, async ({ env, record }) => {
      for (const args of [
        ['connectors', 'install', 'feishu'],
        ['connectors', 'install', 'feishu', '--dry-run'],
        ['connectors', 'install', 'feishu', '--trust', '--dry-run'],
        ['connectors', 'install', '--profile', 'tui', 'feishu'],
        ['connectors', 'install', 'feishu', '--profile=tui'],
      ]) {
        const proc = runCli(args, { env })
        assert.equal(proc.status, 0, proc.stderr)
        const result = JSON.parse(proc.stdout)
        assert.equal(result.ok, true)
        assert.equal(result.executed, false)
        assert.equal(result.connector.id, 'feishu')
        assert.equal(
          result.command,
          `dsh plugin --profile ${args.includes('--profile') || args.some((a) => a.startsWith('--profile=')) ? 'tui' : CONNECTOR_INSTALL_PROFILE} add @deepseek-ai/dsh-feishu@0.3.0-rc.4`,
        )
        await assert.rejects(readFile(record), { code: 'ENOENT' })
      }
      // Invalid targets/flags must fail before any process can start.
      for (const args of [
        ['connectors', 'install'],
        ['connectors', 'install', 'missing', '--trust'],
        ['connectors', 'install', '@deepseek-ai/dsh-tool-fs', '--trust'],
        ['connectors', 'install', 'feishu', '--profile', 'Bad_Profile', '--trust'],
        ['connectors', 'install', 'feishu', '--profile', '--trust'],
        ['connectors', 'install', 'feishu', '--profile', 'web', '--profile', 'tui', '--trust'],
        ['connectors', 'install', 'feishu', 'extra', '--trust'],
        ['connectors', 'install', 'feishu', '--unknown', '--trust'],
        ['connectors', 'install', 'feishu;rm -rf /', '--trust'],
        ['connectors', 'install', 'feishu', '--profile', '../web', '--trust'],
      ]) {
        const proc = runCli(args, { env })
        assert.equal(proc.status, 1, args.join(' '))
        const error = JSON.parse(proc.stderr)
        assert.equal(error.ok, false)
        assert.equal(error.code, 'INVALID_INPUT')
        await assert.rejects(readFile(record), { code: 'ENOENT' })
      }
    })
  })
})

test('connectors install --trust runs dsh with an argv array and no shell', async () => {
  await withTempDir(async (dir) => {
    await withFakeDsh(dir, async ({ env, record }) => {
      const proc = runCli(['connectors', 'install', 'feishu', '--trust'], { env })
      assert.equal(proc.status, 0, proc.stderr)
      const result = JSON.parse(proc.stdout)
      assert.equal(result.ok, true)
      assert.equal(result.executed, true)
      assert.equal(result.connector.id, 'feishu')
      assert.equal(result.command, 'dsh plugin --profile web add @deepseek-ai/dsh-feishu@0.3.0-rc.4')
      assert.doesNotMatch(proc.stdout, /FAKE_DSH_STDOUT_SECRET/)
      assert.doesNotMatch(proc.stderr, /FAKE_DSH_STDERR_SECRET/)
      assert.deepEqual((await readFile(record, 'utf8')).trim().split('\n'), [
        'plugin',
        '--profile',
        'web',
        'add',
        '@deepseek-ai/dsh-feishu@0.3.0-rc.4',
      ])

      const custom = runCli(
        ['connectors', 'install', '--profile', 'tui', '@deepseek-ai/dsh-linear', '--trust'],
        { env },
      )
      assert.equal(custom.status, 0, custom.stderr)
      const customResult = JSON.parse(custom.stdout)
      assert.equal(customResult.executed, true)
      assert.equal(customResult.command, 'dsh plugin --profile tui add @deepseek-ai/dsh-linear@0.3.0-rc.4')
      assert.deepEqual((await readFile(record, 'utf8')).trim().split('\n'), [
        'plugin',
        '--profile',
        'tui',
        'add',
        '@deepseek-ai/dsh-linear@0.3.0-rc.4',
      ])
    })
  })
})

test('connectors install --trust reports fixed errors for nonzero exits and missing dsh', async () => {
  await withTempDir(async (dir) => {
    await withFakeDsh(dir, Object.assign(async ({ env }) => {
      const proc = runCli(['connectors', 'install', 'feishu', '--trust'], { env })
      assert.equal(proc.status, 1)
      const error = JSON.parse(proc.stderr)
      assert.equal(error.ok, false)
      assert.equal(error.code, 'TOOL_FAILED')
      assert.equal(error.message, 'TOOL_FAILED · DSH connector install failed')
      assert.doesNotMatch(proc.stdout + proc.stderr, /FAKE_DSH_STDOUT_SECRET|FAKE_DSH_STDERR_SECRET/)
      assert.doesNotMatch(proc.stderr, new RegExp(dir))
    }, { exit: 7 }))

    const empty = join(dir, 'empty-bin')
    await mkdir(empty, { recursive: true })
    const missing = runCli(['connectors', 'install', 'feishu', '--trust'], {
      env: { ...process.env, PATH: empty },
    })
    assert.equal(missing.status, 1)
    const error = JSON.parse(missing.stderr)
    assert.equal(error.ok, false)
    assert.equal(error.code, 'NOT_CONFIGURED')
    assert.equal(error.message, 'NOT_CONFIGURED · DSH CLI not found')
    assert.doesNotMatch(missing.stderr, new RegExp(dir))
  })
})

test('MCP presets manifest is an honest unverified docs-only reviewed list', async () => {
  const presets = JSON.parse(await readFile(mcpPresetsFile, 'utf8'))
  assert.ok(Array.isArray(presets) && presets.length >= 15)
  const kinds = new Set(['mcp-preset', 'plugin-preset', 'skill-preset', 'client-preset'])
  const categories = new Set(['vision', 'browser', 'computer-use', 'artifacts', 'providers', 'tui-mobile'])
  const ids = new Set()
  for (const preset of presets) {
    assert.equal(typeof preset.id, 'string')
    assert.ok(preset.id.trim())
    assert.equal(ids.has(preset.id), false, `duplicate preset id ${preset.id}`)
    ids.add(preset.id)
    assert.ok(typeof preset.name === 'string' && preset.name.trim())
    assert.ok(preset.package === null || (typeof preset.package === 'string' && preset.package.trim()))
    assert.ok(
      preset.version === null || (typeof preset.version === 'string' && preset.version.trim()),
      `${preset.id} version metadata`,
    )
    assert.ok(
      preset.installVerification && typeof preset.installVerification === 'object',
      `${preset.id} vendor verification metadata`,
    )
    assert.ok(['verified', 'dry-run', 'failed', 'skipped', 'not-found', 'not-applicable'].includes(preset.installVerification.status))
    assert.equal(preset.installVerification.checkedAt, '2026-12-24')
    assert.equal(
      preset.pin,
      preset.installVerification.status === 'verified' ? 'verified' : 'unverified',
      `${preset.id} pin matches isolated verification status`,
    )
    assert.ok(categories.has(preset.category), preset.category)
    assert.ok(typeof preset.capability === 'string' && preset.capability.trim())
    assert.ok(kinds.has(preset.kind), preset.kind)
    assert.equal(preset.appRuntimePreset, false)
    assert.ok(typeof preset.install === 'string' && preset.install.trim())
    assert.ok(typeof preset.usage === 'string' && preset.usage.trim())
    assert.match(preset.trust, /unverified/i, preset.id)
    assert.match(preset.trust, /review/i, preset.id)
    assert.equal(Object.hasOwn(preset, 'tools'), false, `${preset.id} has no tool integration`)
    assert.equal(Object.hasOwn(preset, 'probe'), false, `${preset.id} has no probe`)
    assert.equal(Object.hasOwn(preset, 'contextIncludes'), false, `${preset.id} has no context marker`)
  }
  const text = JSON.stringify(presets)
  for (const expected of [
    'modlens', 'dsh-vision-router', 'dsh-vision-toolkit', 'archify-dsh',
    'browser-skill-dsh-plugin', 'dsh-windows-mcp', 'dsh-computer-use-win', 'dsh-cua-mcp',
    '@next-ai-drawio/dsh', 'dsh-genui', 'dsh-openpencil', 'guizang-design',
    'dsh-connect-workbuddy', 'WorkBuddy', 'OpenRouter', 'OpenAI-compatible', 'image-gen',
    'dsh-tui', 'dsh-pocket', 'dsh-mobile', 'dsh-zen-remote',
  ])
    assert.ok(text.includes(expected), `MCP presets missing ${expected}`)
  assert.deepEqual(new Set(presets.map((preset) => preset.category)), new Set(categories))
  const plugins = JSON.parse(await readFile(resolve('examples/dsh-plugins.json'), 'utf8'))
  const appRuntime = new Set(plugins.map((entry) => entry.package))
  for (const preset of presets)
    if (preset.package !== null)
      assert.equal(appRuntime.has(preset.package), false, `${preset.package} must not be an app-runtime preset`)
})
