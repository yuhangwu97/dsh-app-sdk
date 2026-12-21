import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const sample = new URL('../examples/plugins.json', import.meta.url)
const [calc, clock] = JSON.parse(await readFile(sample, 'utf8'))

async function withManifest(check) {
  const dir = await mkdtemp(resolve('.sdk-plugins-'))
  try {
    const path = join(dir, 'plugins.json')
    await check(async (data) => {
      await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data))
      return loadPlugins(path)
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('loadPlugins accepts local paths and file URLs, retaining only runtime fields', async () => {
  const plugins = await loadPlugins(sample)
  assert.deepEqual(plugins, await loadPlugins('examples/plugins.json'))
  assert.deepEqual(plugins, await loadPlugins(sample.href))
  assert.deepEqual(plugins, [
    { id: calc.id, entry: import.meta.resolve(calc.package), tools: calc.tools },
    {
      id: clock.id,
      entry: import.meta.resolve(clock.package),
      tools: [],
      contextIncludes: clock.contextIncludes,
      config: clock.config,
    },
  ])
})

test('loading a manifest never executes a probe and rejects undeclared probes', async () => {
  await withManifest(async (load) => {
    const specs = await load([
      { ...calc, probe: { ...calc.probe, expectedText: 'deliberate mismatch' } },
    ])
    assert.equal(specs[0].id, calc.id)
    await assert.rejects(load([{ ...calc, probe: { ...calc.probe, tool: 'other' } }]), {
      code: 'INVALID_INPUT',
    })
  })
})

test('loadPlugins rejects invalid locations and malformed manifests without leaking details', async () => {
  for (const path of [
    'https://example.org/PRIVATE',
    new URL('https://example.org/PRIVATE'),
    'missing-PRIVATE.json',
  ]) {
    await assert.rejects(
      loadPlugins(path),
      (error) => error.code === 'INVALID_INPUT' && !error.message.includes('PRIVATE'),
    )
  }
  await withManifest(async (load) => {
    for (const data of [
      'bad json',
      [],
      [{ ...calc, package: '../relative' }],
      [{ ...calc, entry: 'file:///other.mjs' }],
      [{ ...clock, contextIncludes: '' }],
      [{ ...clock, id: 'business-tools' }],
      [{ ...clock, id: 'app-llm-pi-ai' }],
      [clock, clock],
      [calc, { ...calc, id: 'other' }],
    ]) {
      await assert.rejects(load(data), { code: 'INVALID_INPUT' })
    }
  })
})

test('loadPlugins fails closed for missing dependencies and mismatched versions', async () => {
  await withManifest(async (load) => {
    for (const item of [
      { ...calc, version: '0.0.0' },
      { ...clock, package: 'missing-fixture-plugin' },
    ]) {
      await assert.rejects(load([item]), { code: 'PLUGIN_CAPABILITY_MISSING' })
    }
  })
})
