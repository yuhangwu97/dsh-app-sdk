// Optional network smoke test. Review the four pins and their dependencies first.
// This runs real third-party code, with the permissions of your current OS user.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'
import {
  callPluginTool,
  describePluginTools,
  installCommunityPlugin,
  restoreCommunityPlugins,
} from '@yuhangwu97/dsh-app-sdk/tooling'

const checks = [
  ['dsh-calc-tool@0.1.0', 'calc', { expression: '15 + 27 * sqrt(9)' }, /= 96\b/],
  ['dsh-pace-calc@0.1.1', 'pace_calc', { dist: 5, min: 30 }, /"speedKmh":\s*10\b/],
  ['dsh-text-count@1.0.1', 'count_text', { text: '你好 DSH SDK' }, /wordCount=4\b/],
  [
    'github:TYEclipse/dsh-units#c2ddd12d56e3bc027eb72cb0e166f86e4417962b',
    'convert_unit',
    { value: 2, from: 'km', to: 'm' },
    /2 km = 2000 m/,
  ],
]
if (process.argv.length !== 3 || process.argv[2] !== '--trust') {
  throw new Error('Review the pinned sources and run with --trust in an isolated environment')
}

const directory = await mkdtemp(resolve('.community-smoke-'))
const manifest = join(directory, 'plugins.json')
try {
  for (const [pin, tool] of checks) {
    const result = await installCommunityPlugin(pin, { directory, trust: true })
    assert.ok(result.tools.includes(tool))
  }
  const pins = await readFile(manifest, 'utf8')
  await rm(join(directory, '.dsh-plugins'), { recursive: true })
  await restoreCommunityPlugins({ directory, trust: true })
  assert.equal(await readFile(manifest, 'utf8'), pins)
  const plugins = await loadPlugins(manifest)
  const tools = (await describePluginTools(plugins)).map((tool) => tool.name)
  assert.deepEqual(tools, JSON.parse(pins).flatMap((p) => p.tools).sort())
  const calls = []
  for (const [selector, name, args, pattern] of checks) {
    const { tool, text } = await callPluginTool(plugins, name, args)
    assert.equal(tool, name)
    assert.match(text, pattern)
    calls.push({ selector, tool, args, text })
  }
  const report = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    checkedAt: new Date().toISOString(),
    restored: true,
    plugins: JSON.parse(pins),
    tools,
    calls,
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  await rm(directory, { recursive: true, force: true })
}
