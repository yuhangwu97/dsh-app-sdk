import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import semver from 'semver'

const file = resolve('examples/mcp-presets.json')
const presets = JSON.parse(await readFile(file, 'utf8'))
const metaCheckedAt = '2026-12-23'
const installCheckedAt = '2026-12-24'
const methodProbe = 'npm pack inspection + isolated plugins install --trust + DSH probe'
const methodDry = 'npm pack inspection + plugins install --dry-run'
const methodLookup = 'npm registry metadata + pack lookup'
const methodNone = 'none'
const methods = new Set([methodProbe, methodDry, methodLookup, methodNone])
const statuses = new Set(['verified', 'dry-run', 'failed', 'skipped', 'not-found', 'not-applicable'])
const forbiddenEvidence = /\/tmp\/|\/Users\/|\/private\/|https?:\/\/|Bearer\s|secret|token/i

// Offline snapshot of the 2026-12-23 npm metadata review and the 2026-12-24
// isolated install/probe re-verification. Tests never touch the network.
const expected = {
  modlens: {
    package: '@liustack/modlens', category: 'vision', kind: 'plugin-preset',
    published: true, version: '3.28.1', enginesDsh: null, dsh03: 'unknown',
    pin: 'verified', install: { status: 'verified', method: methodProbe, includes: ['modlens_read_image'] },
  },
  'dsh-vision-router': {
    package: 'dsh-vision-router', category: 'vision', kind: 'plugin-preset',
    published: true, version: '3.7.0', enginesDsh: '>=0.2.1-rc.5 <0.3.1-0', dsh03: 'declared-compatible',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['PLUGIN_CAPABILITY_MISSING'] },
  },
  'dsh-vision-toolkit': {
    package: '@anionex/dsh-vision-toolkit', category: 'vision', kind: 'plugin-preset',
    published: true, version: '0.1.56', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['PLUGIN_CAPABILITY_MISSING'] },
  },
  'archify-dsh': {
    package: '@tt-a1i/archify-dsh', category: 'vision', kind: 'skill-preset',
    published: true, version: '1.2.0', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['PLUGIN_CAPABILITY_MISSING'] },
  },
  'browser-skill-dsh-plugin': {
    package: '@wxg-prc-cpg/browser-skill-dsh-plugin', category: 'browser', kind: 'plugin-preset',
    published: true, version: '0.7.1', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['PLUGIN_CAPABILITY_MISSING'] },
  },
  'dsh-windows-mcp': {
    package: 'dsh-windows-mcp', category: 'computer-use', kind: 'mcp-preset',
    published: true, version: '0.2.24', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'skipped', method: methodDry, includes: ['Windows desktop automation', 'not executed'] },
  },
  'dsh-computer-use-win': {
    package: 'dsh-computer-use-win', category: 'computer-use', kind: 'plugin-preset',
    published: true, version: '0.7.2', enginesDsh: '>=0.1.0-0', dsh03: 'declared-compatible',
    pin: 'unverified', install: { status: 'skipped', method: methodDry, includes: ['Windows computer-use', 'not executed'] },
  },
  'dsh-cua-mcp': {
    package: '@deepseek-ai/dsh-cua-mcp', category: 'computer-use', kind: 'mcp-preset',
    published: true, version: '0.2.3-alpha.1', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'skipped', method: methodDry, includes: ['desktop/OS automation not executed'] },
  },
  'next-ai-drawio': {
    package: '@next-ai-drawio/dsh', category: 'artifacts', kind: 'plugin-preset',
    published: true, version: '0.1.1', enginesDsh: null, dsh03: 'unknown',
    pin: 'verified', install: { status: 'verified', method: methodProbe, includes: ['draw.io MCP tools', 'tools/list only', 'unpinned npx MCP server'] },
  },
  'dsh-genui': {
    package: '@changfenhuang/dsh-genui', category: 'artifacts', kind: 'plugin-preset',
    published: true, version: '0.21.0',
    enginesDsh: '^0.2.0-rc.1 <0.2.3-alpha.1 || ^0.2.1-alpha.1 <0.2.3-alpha.1 || ^0.2.2-alpha.2 <0.2.3-alpha.1 || ^0.2.3-alpha.2 || ^0.3.0-alpha.1 <0.4.0-0',
    dsh03: 'declared-compatible',
    pin: 'verified', install: { status: 'verified', method: methodProbe, includes: ['render_ui', 'validate_dsh_ui'] },
  },
  'dsh-openpencil': {
    package: 'dsh-openpencil', category: 'artifacts', kind: 'plugin-preset',
    published: false, version: null, enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'not-found', method: methodLookup, includes: ['Package not found on npm at check date'] },
  },
  'guizang-design': {
    package: 'dsh-guizang-design', category: 'artifacts', kind: 'skill-preset',
    published: true, version: '0.1.4', enginesDsh: '>=0.2.1-rc.2 <0.3.0', dsh03: 'declared-compatible',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['INSTALL_FAILED'] },
  },
  workbuddy: {
    package: 'dsh-connect-workbuddy', category: 'providers', kind: 'plugin-preset',
    published: true, version: '5.43.1', enginesDsh: '>=0.1.7-rc.1 <0.4.0-0', dsh03: 'declared-compatible',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['PLUGIN_CAPABILITY_MISSING'] },
  },
  openrouter: {
    package: null, category: 'providers', kind: 'plugin-preset',
    published: null, version: null, enginesDsh: null, dsh03: null,
    pin: 'unverified', install: { status: 'not-applicable', method: methodNone, includes: ['no npm package'] },
  },
  'openai-compatible': {
    package: null, category: 'providers', kind: 'plugin-preset',
    published: null, version: null, enginesDsh: null, dsh03: null,
    pin: 'unverified', install: { status: 'not-applicable', method: methodNone, includes: ['no npm package'] },
  },
  'image-gen': {
    package: 'dsh-image-gen', category: 'providers', kind: 'plugin-preset',
    published: true, version: '0.14.1', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'failed', method: methodProbe, includes: ['PLUGIN_CAPABILITY_MISSING'] },
  },
  'dsh-tui': {
    package: '@deepseek-harness-tui/dsh-tui', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '0.21.3', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'dry-run', method: methodDry, includes: ['Client/TUI package', 'not installed'] },
  },
  'dsh-pocket': {
    package: 'dsh-pocket', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '2.13.4', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'dry-run', method: methodDry, includes: ['Client/web-access package'] },
  },
  'dsh-mobile': {
    package: 'dsh-mobile', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '0.9.19', enginesDsh: null, dsh03: 'unknown',
    pin: 'unverified', install: { status: 'dry-run', method: methodDry, includes: ['Client/mobile-access package'] },
  },
  'dsh-zen-remote': {
    package: 'dsh-zen-remote', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '3.1.7', enginesDsh: '>=0.2.1-alpha.2 <0.4.0-0', dsh03: 'declared-compatible',
    pin: 'unverified', install: { status: 'dry-run', method: methodDry, includes: ['Client/remote-access package'] },
  },
}

const keys = [
  'id', 'name', 'package', 'version', 'published', 'enginesDsh', 'dsh03', 'checkedAt',
  'pin', 'category', 'capability', 'kind', 'appRuntimePreset', 'install', 'usage', 'trust',
  'notes', 'installVerification',
]
const verificationKeys = ['status', 'method', 'checkedAt', 'detail']

test('reviewed MCP preset catalog keeps 20 entries, categories and honest pins', () => {
  assert.ok(Array.isArray(presets))
  assert.equal(presets.length, 20)
  assert.deepEqual(presets.map((entry) => entry.id).sort(), Object.keys(expected).sort())
  const categoryCounts = {}
  for (const entry of presets) {
    const wanted = expected[entry.id]
    assert.ok(wanted, `unexpected preset id ${entry.id}`)
    assert.deepEqual(Object.keys(entry).sort(), [...keys].sort(), `${entry.id} shape`)
    assert.equal(entry.package, wanted.package, entry.id)
    assert.equal(entry.category, wanted.category, entry.id)
    assert.equal(entry.kind, wanted.kind, entry.id)
    assert.equal(entry.pin, wanted.pin, entry.id)
    assert.equal(entry.appRuntimePreset, false, entry.id)
    assert.equal(entry.checkedAt, metaCheckedAt, entry.id)
    assert.ok(typeof entry.name === 'string' && entry.name.trim(), entry.id)
    assert.ok(typeof entry.capability === 'string' && entry.capability.trim(), entry.id)
    assert.ok(typeof entry.install === 'string' && entry.install.trim(), entry.id)
    assert.ok(typeof entry.usage === 'string' && entry.usage.trim(), entry.id)
    assert.match(entry.trust, /unverified/i, entry.id)
    assert.match(entry.trust, /review/i, entry.id)
    assert.match(entry.notes, /Install verification 2026-12-24:/, entry.id)
    if (entry.pin === 'verified') {
      assert.match(entry.notes, /Pin verified for this isolated check only/, entry.id)
      assert.doesNotMatch(entry.notes, /pin remains unverified/i, entry.id)
    } else {
      assert.match(entry.notes, /pin remains unverified/i, entry.id)
    }
    for (const forbidden of ['tools', 'probe', 'contextIncludes', 'analysis', 'config'])
      assert.equal(Object.hasOwn(entry, forbidden), false, `${entry.id} must not have ${forbidden}`)
    categoryCounts[entry.category] = (categoryCounts[entry.category] ?? 0) + 1
  }
  assert.deepEqual(categoryCounts, {
    vision: 4,
    browser: 1,
    'computer-use': 3,
    artifacts: 4,
    providers: 4,
    'tui-mobile': 4,
  })
})

test('npm metadata status is internally consistent and declared-only', () => {
  for (const entry of presets) {
    const wanted = expected[entry.id]
    assert.equal(entry.version, wanted.version, entry.id)
    assert.equal(entry.published, wanted.published, entry.id)
    assert.equal(entry.enginesDsh, wanted.enginesDsh, entry.id)
    assert.equal(entry.dsh03, wanted.dsh03, entry.id)
    assert.match(entry.notes, /Install verification 2026-12-24:/, entry.id)
    assert.doesNotMatch(JSON.stringify(entry), forbiddenEvidence, entry.id)
    if (entry.package === null) {
      assert.equal(entry.version, null, entry.id)
      assert.equal(entry.published, null, entry.id)
      assert.equal(entry.enginesDsh, null, entry.id)
      assert.equal(entry.dsh03, null, entry.id)
      assert.match(entry.notes, /No npm package to check/, entry.id)
      assert.match(entry.notes, /not applicable \(no npm package\)/, entry.id)
      assert.match(entry.notes, /pin remains unverified/, entry.id)
      continue
    }
    assert.equal(typeof entry.published, 'boolean', entry.id)
    if (entry.published) {
      assert.ok(typeof entry.version === 'string' && semver.valid(entry.version), entry.id)
      assert.match(entry.notes, new RegExp(`npm metadata check ${metaCheckedAt}: published ${entry.version}`), entry.id)
      if (entry.enginesDsh === null) {
        assert.equal(entry.dsh03, 'unknown', entry.id)
        assert.match(entry.notes, /no engines\.dsh declared/, entry.id)
      } else {
        assert.equal(typeof entry.enginesDsh, 'string', entry.id)
        const computed = semver.satisfies('0.3.0-rc.4', entry.enginesDsh, { includePrerelease: true })
          ? 'declared-compatible'
          : 'declared-incompatible'
        assert.equal(entry.dsh03, computed, entry.id)
        assert.ok(entry.notes.includes(JSON.stringify(entry.enginesDsh)), entry.id)
        assert.ok(entry.notes.includes(entry.dsh03), entry.id)
      }
    } else {
      assert.equal(entry.version, null, entry.id)
      assert.equal(entry.enginesDsh, null, entry.id)
      assert.equal(entry.dsh03, 'unknown', entry.id)
      assert.match(entry.notes, /Package not found on npm at check date/, entry.id)
    }
    if (entry.pin === 'verified') {
      assert.match(entry.notes, /Pin verified for this isolated check only/, entry.id)
      assert.match(entry.notes, /not plugin-kit matrix, global DSH compatibility or app-runtime adoption/, entry.id)
    } else {
      assert.match(entry.notes, /pin remains unverified/, entry.id)
    }
    assert.doesNotMatch(entry.notes, /plugin-kit verified|runtime verified|verified compatible/i, entry.id)
  }
})

test('install verification schema, evidence and pin consistency stay bounded and honest', () => {
  for (const entry of presets) {
    const wanted = expected[entry.id].install
    const record = entry.installVerification
    assert.ok(record && typeof record === 'object' && !Array.isArray(record), entry.id)
    assert.deepEqual(Object.keys(record).sort(), [...verificationKeys].sort(), `${entry.id} installVerification shape`)
    assert.ok(statuses.has(record.status), `${entry.id} status`)
    assert.ok(methods.has(record.method), `${entry.id} method`)
    assert.equal(record.checkedAt, installCheckedAt, entry.id)
    assert.ok(typeof record.detail === 'string' && record.detail.trim(), entry.id)
    assert.ok(record.detail.length <= 300, `${entry.id} detail bounded`)
    assert.doesNotMatch(record.detail, forbiddenEvidence, entry.id)
    assert.equal(record.status, wanted.status, entry.id)
    assert.equal(record.method, wanted.method, entry.id)
    for (const part of wanted.includes) assert.ok(record.detail.includes(part), `${entry.id} detail: ${part}`)
    // Only an isolated install/probe success may mark a pin verified.
    assert.equal(entry.pin === 'verified', record.status === 'verified', entry.id)
    assert.equal(entry.appRuntimePreset, false, entry.id)
  }
})

test('reviewed metadata and verification snapshot counts stay stable', () => {
  const published = presets.filter((entry) => entry.published === true)
  const notPublished = presets.filter((entry) => entry.published === false)
  const noPackage = presets.filter((entry) => entry.published === null)
  const compatible = presets.filter((entry) => entry.dsh03 === 'declared-compatible')
  const incompatible = presets.filter((entry) => entry.dsh03 === 'declared-incompatible')
  const unknown = presets.filter((entry) => entry.dsh03 === 'unknown')
  assert.equal(published.length, 17)
  assert.equal(notPublished.length, 1)
  assert.equal(noPackage.length, 2)
  assert.deepEqual(notPublished.map((entry) => entry.id), ['dsh-openpencil'])
  assert.deepEqual(noPackage.map((entry) => entry.id).sort(), ['openai-compatible', 'openrouter'])
  assert.deepEqual(
    compatible.map((entry) => entry.id).sort(),
    ['dsh-computer-use-win', 'dsh-genui', 'dsh-vision-router', 'dsh-zen-remote', 'guizang-design', 'workbuddy'],
  )
  assert.equal(incompatible.length, 0)
  assert.equal(unknown.length, 12)

  const byStatus = {}
  for (const entry of presets) {
    const status = entry.installVerification.status
    byStatus[status] = (byStatus[status] ?? 0) + 1
  }
  assert.deepEqual(byStatus, {
    verified: 3,
    failed: 7,
    skipped: 3,
    'dry-run': 4,
    'not-found': 1,
    'not-applicable': 2,
  })
  const verified = presets.filter((entry) => entry.pin === 'verified').map((entry) => entry.id).sort()
  assert.deepEqual(verified, ['dsh-genui', 'modlens', 'next-ai-drawio'])
  assert.equal(presets.filter((entry) => entry.pin === 'unverified').length, 17)
  for (const entry of presets) {
    assert.equal(entry.appRuntimePreset, false, entry.id)
    // Even verified presets remain reviewed community/catalog entries, not app-runtime presets.
    assert.match(entry.trust, /unverified/i, entry.id)
  }
  const tui = presets.find((entry) => entry.id === 'dsh-tui')
  assert.match(tui.notes, /0\.2-only/)
  assert.match(tui.notes, /no engines\.dsh declared/)
})
