import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import semver from 'semver'

const file = resolve('examples/mcp-presets.json')
const presets = JSON.parse(await readFile(file, 'utf8'))
const checkedAt = '2026-12-23'

// Snapshot of npm registry metadata read on 2026-12-23. Tests are offline:
// they guard the recorded review, not live registry state.
const expected = {
  modlens: {
    package: '@liustack/modlens', category: 'vision', kind: 'plugin-preset',
    published: true, version: '3.28.1', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-vision-router': {
    package: 'dsh-vision-router', category: 'vision', kind: 'plugin-preset',
    published: true, version: '3.7.0', enginesDsh: '>=0.2.1-rc.5 <0.3.1-0', dsh03: 'declared-compatible',
  },
  'dsh-vision-toolkit': {
    package: '@anionex/dsh-vision-toolkit', category: 'vision', kind: 'plugin-preset',
    published: true, version: '0.1.56', enginesDsh: null, dsh03: 'unknown',
  },
  'archify-dsh': {
    package: '@tt-a1i/archify-dsh', category: 'vision', kind: 'skill-preset',
    published: true, version: '1.2.0', enginesDsh: null, dsh03: 'unknown',
  },
  'browser-skill-dsh-plugin': {
    package: '@wxg-prc-cpg/browser-skill-dsh-plugin', category: 'browser', kind: 'plugin-preset',
    published: true, version: '0.7.1', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-windows-mcp': {
    package: 'dsh-windows-mcp', category: 'computer-use', kind: 'mcp-preset',
    published: true, version: '0.2.24', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-computer-use-win': {
    package: 'dsh-computer-use-win', category: 'computer-use', kind: 'plugin-preset',
    published: true, version: '0.7.2', enginesDsh: '>=0.1.0-0', dsh03: 'declared-compatible',
  },
  'dsh-cua-mcp': {
    package: '@deepseek-ai/dsh-cua-mcp', category: 'computer-use', kind: 'mcp-preset',
    published: true, version: '0.2.3-alpha.1', enginesDsh: null, dsh03: 'unknown',
  },
  'next-ai-drawio': {
    package: '@next-ai-drawio/dsh', category: 'artifacts', kind: 'plugin-preset',
    published: true, version: '0.1.1', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-genui': {
    package: '@changfenhuang/dsh-genui', category: 'artifacts', kind: 'plugin-preset',
    published: true, version: '0.21.0',
    enginesDsh: '^0.2.0-rc.1 <0.2.3-alpha.1 || ^0.2.1-alpha.1 <0.2.3-alpha.1 || ^0.2.2-alpha.2 <0.2.3-alpha.1 || ^0.2.3-alpha.2 || ^0.3.0-alpha.1 <0.4.0-0',
    dsh03: 'declared-compatible',
  },
  'dsh-openpencil': {
    package: 'dsh-openpencil', category: 'artifacts', kind: 'plugin-preset',
    published: false, version: null, enginesDsh: null, dsh03: 'unknown',
  },
  'guizang-design': {
    package: 'dsh-guizang-design', category: 'artifacts', kind: 'skill-preset',
    published: true, version: '0.1.4', enginesDsh: '>=0.2.1-rc.2 <0.3.0', dsh03: 'declared-compatible',
  },
  workbuddy: {
    package: 'dsh-connect-workbuddy', category: 'providers', kind: 'plugin-preset',
    published: true, version: '5.43.1', enginesDsh: '>=0.1.7-rc.1 <0.4.0-0', dsh03: 'declared-compatible',
  },
  openrouter: {
    package: null, category: 'providers', kind: 'plugin-preset',
    published: null, version: null, enginesDsh: null, dsh03: null,
  },
  'openai-compatible': {
    package: null, category: 'providers', kind: 'plugin-preset',
    published: null, version: null, enginesDsh: null, dsh03: null,
  },
  'image-gen': {
    package: 'dsh-image-gen', category: 'providers', kind: 'plugin-preset',
    published: true, version: '0.14.1', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-tui': {
    package: '@deepseek-harness-tui/dsh-tui', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '0.21.3', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-pocket': {
    package: 'dsh-pocket', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '2.13.4', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-mobile': {
    package: 'dsh-mobile', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '0.9.19', enginesDsh: null, dsh03: 'unknown',
  },
  'dsh-zen-remote': {
    package: 'dsh-zen-remote', category: 'tui-mobile', kind: 'client-preset',
    published: true, version: '3.1.7', enginesDsh: '>=0.2.1-alpha.2 <0.4.0-0', dsh03: 'declared-compatible',
  },
}

const keys = [
  'id', 'name', 'package', 'version', 'published', 'enginesDsh', 'dsh03', 'checkedAt',
  'pin', 'category', 'capability', 'kind', 'appRuntimePreset', 'install', 'usage', 'trust', 'notes',
]

test('reviewed MCP preset catalog keeps 20 entries, categories and unverified pins', () => {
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
    assert.equal(entry.pin, 'unverified', entry.id)
    assert.equal(entry.appRuntimePreset, false, entry.id)
    assert.equal(entry.checkedAt, checkedAt, entry.id)
    assert.ok(typeof entry.name === 'string' && entry.name.trim(), entry.id)
    assert.ok(typeof entry.capability === 'string' && entry.capability.trim(), entry.id)
    assert.ok(typeof entry.install === 'string' && entry.install.trim(), entry.id)
    assert.ok(typeof entry.usage === 'string' && entry.usage.trim(), entry.id)
    assert.match(entry.trust, /unverified/i, entry.id)
    assert.match(entry.trust, /review/i, entry.id)
    assert.match(entry.notes, /unverified/i, entry.id)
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
    if (entry.package === null) {
      assert.equal(entry.version, null, entry.id)
      assert.equal(entry.published, null, entry.id)
      assert.equal(entry.enginesDsh, null, entry.id)
      assert.equal(entry.dsh03, null, entry.id)
      assert.match(entry.notes, /No npm package to check/, entry.id)
      continue
    }
    assert.equal(typeof entry.published, 'boolean', entry.id)
    if (entry.published) {
      assert.ok(typeof entry.version === 'string' && semver.valid(entry.version), entry.id)
      assert.match(entry.notes, new RegExp(`npm metadata check ${checkedAt}: published ${entry.version}`), entry.id)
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
    assert.match(entry.notes, /Metadata only; pin remains unverified/, entry.id)
    assert.doesNotMatch(entry.notes, /plugin-kit verified|runtime verified|verified compatible/i, entry.id)
  }
})

test('reviewed metadata snapshot counts published, declared-compatible and unknown entries', () => {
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
  // Metadata alone never marks a preset verified or app-runtime compatible.
  for (const entry of presets) {
    assert.equal(entry.pin, 'unverified', entry.id)
    assert.equal(entry.appRuntimePreset, false, entry.id)
  }
  // Research-only notes are preserved alongside npm metadata.
  const tui = presets.find((entry) => entry.id === 'dsh-tui')
  assert.match(tui.notes, /0\.2-only/)
  assert.match(tui.notes, /no engines\.dsh declared/)
})
