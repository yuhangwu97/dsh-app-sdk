import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  analyzeProject,
  DEFAULT_LAYER_CONFIG,
  formatReport,
  parseImports,
} from '../scripts/check-layers.mjs'

const scriptPath = fileURLToPath(new URL('../scripts/check-layers.mjs', import.meta.url))

function withFixture(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layers-test-'))
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(dir, relPath)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content, 'utf8')
    }
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function validLayeredTree() {
  return {
    'contracts/errors.ts': 'export class AppError extends Error {}\n',
    'contracts/model.ts': 'export interface ModelRequest { messages: unknown[] }\nexport type Script = (r: ModelRequest) => string\n',
    'contracts/knowledge.ts': "import { AppError } from './errors.js'\nexport interface Knowledge { search(): Promise<string[]> }\nexport { AppError }\n",
    'runtime/dsh-adapter/bridge.js': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const name = 'bridge'\nexport { defineTool }\n",
    'runtime/script-frames.ts': "import type { Script } from '../contracts/model.js'\nexport function frames(s: Script) { return s }\n",
    'runtime/plugin-source.ts': "import { AppError } from '../contracts/errors.js'\nexport function resolveSource() { return AppError }\n",
    'runtime/runner.ts': "import { resolveSource } from './plugin-source.js'\nexport function runOnce() { return resolveSource() }\n",
    'runtime/probe.ts': "import { runOnce } from './runner.js'\nexport function probeRuntime() { return runOnce() }\n",
    'runtime/agent.ts': "import { probeRuntime } from './probe.js'\nimport type { Script } from '../contracts/model.js'\nexport function createAgent(s?: Script) { return [probeRuntime(), s] }\n",
    'orchestration/workflow.ts': "import { createAgent } from '../runtime/agent.js'\nexport const runWorkflow = () => createAgent()\n",
    'knowledge/chunking.ts': "import type { Knowledge } from '../contracts/knowledge.js'\nexport const chunk = (k: Knowledge) => k\n",
    'knowledge/sync.ts': "import { chunk } from './chunking.js'\nexport const sync = () => chunk\n",
    'knowledge/adapters/memory.ts': "import { chunk } from '../chunking.js'\nexport const memoryKb = () => chunk\n",
    'connectors/index.ts': "import { AppError } from '../contracts/errors.js'\nexport const connect = () => AppError\n",
    'governance/audit.ts': "import { runWorkflow } from '../orchestration/workflow.js'\nexport const audit = () => runWorkflow()\n",
    'gateway/tenant.ts': "import { audit } from '../governance/audit.js'\nimport { memoryKb } from '../knowledge/adapters/memory.js'\nexport const gateway = () => [audit(), memoryKb()]\n",
    'tooling/cli.ts': "import { gateway } from '../gateway/tenant.js'\nexport const main = () => gateway()\n",
    'index.ts': [
      "export * from './contracts/errors.js'",
      "export * from './runtime/agent.js'",
      "export * from './orchestration/workflow.js'",
      "export * from './knowledge/adapters/memory.js'",
      "export * from './connectors/index.js'",
      "export * from './governance/audit.js'",
      "export * from './gateway/tenant.js'",
    ].join('\n'),
    'testing.ts': [
      "import type { ModelRequest, Script } from './contracts/model.js'",
      "import { frames } from './runtime/script-frames.js'",
      'export type { ModelRequest, Script }',
      'export { frames }',
    ].join('\n'),
    'native.ts': "export * from '@deepseek-ai/dsh-sdk-client'\n",
    'cli.ts': "#!/usr/bin/env node\nimport './tooling/cli.js'\n",
  }
}

test('parseImports distinguishes static runtime, type-only, re-exports, dynamic import(), and TS import-types', () => {
  const source = [
    "// import './ignored-line-comment.js'",
    "/* import './ignored-block-comment.js' */",
    "const fake = \"import './ignored-string.js'\"",
    "const tpl = `import './ignored-template.js' ${await import('./inside-template.js')}`",
    "const rx = /import\\('\\.\\/ignored-regex\\.js'\\)/g",
    "obj.import('./ignored-method-call.js')",
    "import './side-effect.js'",
    "import defaultVal, { a, type B } from './mixed-runtime.js'",
    "import { type OnlyTypeA, type OnlyTypeB as C } from './inline-type.js'",
    "import type { PureType } from './stmt-type.js'",
    "import type DefaultType from './default-type.js'",
    "import type * as TypeNs from './ns-type.js'",
    "import type from './value-named-type.js'",
    "import { type as renamedVal } from './value-named-type-alias.js'",
    "import { type as as renamedType } from './type-named-as.js'",
    "export * from './reexport-star.js'",
    "export type * from './reexport-type-star.js'",
    "export { localOnly }",
    "export { type T1 } from './reexport-inline-type.js'",
    "export { val, type T2 } from './reexport-mixed.js'",
    "const dyn = await import('./dynamic-mod.js').catch(() => null)",
    "let s: import('./inline-import-type.js').Script | null = null",
    "type Mod = typeof import('./typeof-import-type.js')",
    "const casted = x as import('./as-import-type.js').Foo",
  ].join('\n')

  const parsed = parseImports(source).map(({ specifier, kind, statement }) => ({
    specifier,
    kind,
    statement,
  }))

  assert.deepEqual(parsed, [
    { specifier: './inside-template.js', kind: 'dynamic', statement: 'dynamic-import' },
    { specifier: './side-effect.js', kind: 'runtime', statement: 'import' },
    { specifier: './mixed-runtime.js', kind: 'runtime', statement: 'import' },
    { specifier: './inline-type.js', kind: 'type', statement: 'import' },
    { specifier: './stmt-type.js', kind: 'type', statement: 'import' },
    { specifier: './default-type.js', kind: 'type', statement: 'import' },
    { specifier: './ns-type.js', kind: 'type', statement: 'import' },
    { specifier: './value-named-type.js', kind: 'runtime', statement: 'import' },
    { specifier: './value-named-type-alias.js', kind: 'runtime', statement: 'import' },
    { specifier: './type-named-as.js', kind: 'type', statement: 'import' },
    { specifier: './reexport-star.js', kind: 'runtime', statement: 'export' },
    { specifier: './reexport-type-star.js', kind: 'type', statement: 'export' },
    { specifier: './reexport-inline-type.js', kind: 'type', statement: 'export' },
    { specifier: './reexport-mixed.js', kind: 'runtime', statement: 'export' },
    { specifier: './dynamic-mod.js', kind: 'dynamic', statement: 'dynamic-import' },
    { specifier: './inline-import-type.js', kind: 'type', statement: 'import-type' },
    { specifier: './typeof-import-type.js', kind: 'type', statement: 'import-type' },
    { specifier: './as-import-type.js', kind: 'type', statement: 'import-type' },
  ])
})

test('valid 5-layer architecture passes with zero violations', () => {
  withFixture(validLayeredTree(), (dir) => {
    const result = analyzeProject(dir, DEFAULT_LAYER_CONFIG)
    assert.equal(result.ok, true, formatReport(result))
    assert.equal(result.runtimeCycles.length, 0)
    assert.equal(result.typeCycles.length, 0)
    assert.equal(result.layerViolations.length, 0)
    assert.equal(result.entrypointViolations.length, 0)
    assert.equal(result.forbiddenRuleViolations.length, 0)
    assert.equal(result.unclassifiedFiles.length, 0)
    assert.equal(result.unresolvedImports.length, 0)
  })
})

test('detects static, dynamic, and self runtime circular dependencies', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'runtime/a.ts': "import { b } from './b.js'\nexport const a = () => b()\n",
      'runtime/b.ts': "export const b = async () => (await import('./c.js')).c()\n",
      'runtime/c.ts': "import { a } from './a.js'\nexport const c = () => a()\n",
      'contracts/self.ts': "import { x } from './self.js'\nexport const x = 1\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const cyclePaths = result.runtimeCycles.map((c) => c.nodes.join('->'))
      assert.ok(cyclePaths.includes('runtime/a.ts->runtime/b.ts->runtime/c.ts->runtime/a.ts'))
      assert.ok(cyclePaths.includes('contracts/self.ts->contracts/self.ts'))
      const abc = result.runtimeCycles.find((c) => c.nodes[0] === 'runtime/a.ts')
      assert.deepEqual(abc.steps[1].kinds, ['dynamic'])
    },
  )
})

test('detects pure type-only and mixed runtime+type circular dependencies without duplicating runtime cycles', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'contracts/ta.ts': "import type { TB } from './tb.js'\nexport interface TA { b?: TB }\n",
      'contracts/tb.ts': "import type { TA } from './ta.js'\nexport interface TB { a?: TA }\n",
      'governance/ma.ts': "import { mb } from './mb.js'\nexport const ma = () => mb()\n",
      'governance/mb.ts': "export const mb = (x?: import('./ma.js').MA) => x\nexport type MB = typeof mb\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      assert.equal(result.runtimeCycles.length, 0)
      const typeCyclePaths = result.typeCycles.map((c) => c.nodes.join('->'))
      assert.ok(typeCyclePaths.includes('contracts/ta.ts->contracts/tb.ts->contracts/ta.ts'))
      assert.ok(typeCyclePaths.includes('governance/ma.ts->governance/mb.ts->governance/ma.ts'))
    },
  )
})

test('detects upward layer violations, L2 cross-pillar imports, and governance -> gateway inversions', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'contracts/bad.ts': "import type { createAgent } from '../runtime/agent.js'\nexport type Bad = typeof createAgent\n",
      'orchestration/cross.ts': "import { chunk } from '../knowledge/chunking.js'\nexport const bad = chunk\n",
      'governance/bad-gw.ts': "import { gateway } from '../gateway/tenant.js'\nexport const bad = gateway\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const pairs = result.layerViolations.map((v) => `${v.from}->${v.to}`)
      assert.ok(pairs.includes('contracts/bad.ts->runtime/agent.ts'))
      assert.ok(pairs.includes('orchestration/cross.ts->knowledge/chunking.ts'))
      assert.ok(pairs.includes('governance/bad-gw.ts->gateway/tenant.ts'))
    },
  )
})

test('detects root entrypoint violations and production imports of testing.ts', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'runtime/agent.ts':
        "import { probeRuntime } from './probe.js'\nexport const x = (s: import('../testing.js').Script) => [probeRuntime(), s]\n",
      'index.ts': "export * from './testing.js'\n",
      'native.ts': "import { AppError } from './contracts/errors.js'\nexport { AppError }\n",
      'cli.ts': "import './runtime/agent.js'\n",
      'testing.ts': "import { audit } from './governance/audit.js'\nexport { audit }\n",
      'tooling/bad-index.ts': "import { AppError } from '../index.js'\nexport { AppError }\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const pairs = result.entrypointViolations.map((v) => `${v.from}->${v.to}`)
      assert.ok(pairs.includes('runtime/agent.ts->testing.ts'))
      assert.ok(pairs.includes('index.ts->testing.ts'))
      assert.ok(pairs.includes('native.ts->contracts/errors.ts'))
      assert.ok(pairs.includes('cli.ts->runtime/agent.ts'))
      assert.ok(pairs.includes('testing.ts->governance/audit.ts'))
      assert.ok(pairs.includes('tooling/bad-index.ts->index.ts'))
    },
  )
})

test('enforces intra-layer guard rules (runner isolation and knowledge sync/ingestion adapter decoupling)', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'runtime/dsh-plugin.ts': "export const inspect = () => true\n",
      'runtime/runner.ts': "import { inspect } from './dsh-plugin.js'\nexport const runOnce = () => inspect()\n",
      'knowledge/sync.ts': "import { memoryKb } from './adapters/memory.js'\nexport const sync = () => memoryKb()\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const ruleHits = result.forbiddenRuleViolations.map((v) => `${v.ruleId}:${v.from}->${v.to}`)
      assert.ok(ruleHits.includes('runner-isolation:runtime/runner.ts->runtime/dsh-plugin.ts'))
      assert.ok(
        ruleHits.includes('knowledge-sync-no-adapters:knowledge/sync.ts->knowledge/adapters/memory.ts'),
      )
    },
  )
})

test('detects unclassified files and unresolved/escaping relative imports', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'stray.ts': 'export const stray = 1\n',
      'unknown/mod.ts': 'export const u = 1\n',
      'contracts/broken.ts': "import { nope } from './missing.js'\nimport { esc } from '../../outside.js'\nexport { nope, esc }\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      assert.deepEqual(result.unclassifiedFiles, ['stray.ts', 'unknown/mod.ts'])
      assert.equal(result.unresolvedImports.length, 2)
      assert.equal(result.unresolvedImports[0].reason, 'unresolved')
      assert.equal(result.unresolvedImports[1].reason, 'outside-src')
    },
  )
})

test('CLI exits 0 on valid tree and exits 1 with actionable report and valid --json on violations', () => {
  withFixture(validLayeredTree(), (dir) => {
    const out = execFileSync(process.execPath, [scriptPath, '--src', dir], { encoding: 'utf8' })
    assert.match(out, /^PASS:/)
  })

  withFixture(
    {
      ...validLayeredTree(),
      'contracts/up.ts': "import { createAgent } from '../runtime/agent.js'\nexport { createAgent }\n",
    },
    (dir) => {
      assert.throws(
        () => execFileSync(process.execPath, [scriptPath, '--src', dir], { encoding: 'utf8' }),
        (err) => {
          assert.equal(err.status, 1)
          assert.match(err.stdout, /FAIL:/)
          assert.match(err.stdout, /Layer boundary violations/)
          assert.match(err.stdout, /contracts\/up\.ts/)
          return true
        },
      )

      assert.throws(
        () =>
          execFileSync(process.execPath, [scriptPath, '--src', dir, '--json'], {
            encoding: 'utf8',
          }),
        (err) => {
          assert.equal(err.status, 1)
          const parsed = JSON.parse(err.stdout)
          assert.equal(parsed.ok, false)
          assert.equal(parsed.layerViolations.length, 1)
          return true
        },
      )
    },
  )
})


test('forbids the root entrypoint from importing tooling/** or knowledge/adapters/postgres*', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'knowledge/adapters/postgres.ts': "export const postgresKnowledge = () => 'pg'\n",
      'knowledge/adapters/postgres-schema.ts': "export const postgresSchema = 'create table'\n",
      'tooling/cli.ts': "import { postgresKnowledge } from '../knowledge/adapters/postgres.js'\nexport const main = () => postgresKnowledge()\n",
      'index.ts': [
        "export * from './contracts/errors.js'",
        "export * from './tooling/cli.js'",
        "export * from './knowledge/adapters/postgres.js'",
        "export * from './knowledge/adapters/postgres-schema.js'",
      ].join('\n'),
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const hits = result.forbiddenRuleViolations
        .filter((v) => v.ruleId === 'root-entry-no-tooling-or-postgres')
        .map((v) => `${v.from}->${v.to}`)
      assert.ok(hits.includes('index.ts->tooling/cli.ts'))
      assert.ok(hits.includes('index.ts->knowledge/adapters/postgres.ts'))
      assert.ok(hits.includes('index.ts->knowledge/adapters/postgres-schema.ts'))
      assert.match(formatReport(result), /root-entry-no-tooling-or-postgres/)
    },
  )
})

test('allows the root entrypoint to keep importing non-postgres knowledge adapters', () => {
  withFixture(validLayeredTree(), (dir) => {
    const result = analyzeProject(dir)
    assert.equal(result.ok, true, formatReport(result))
    assert.equal(result.forbiddenRuleViolations.length, 0)
  })
})

test('restricts @deepseek-ai/* bare imports to runtime/dsh-adapter/** and native.ts', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'runtime/runner.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport function runOnce() { return defineTool }\n",
      'tooling/cli.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const main = () => defineTool\n",
      'tooling/plugins/call.ts': "export const lazy = () => import('@deepseek-ai/dsh-tools')\n",
      'native.ts': "import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'\nexport { DeepSeekHarness }\n",
      'contracts/dsh.ts': "import type { RunResult } from '@deepseek-ai/dsh-sdk-client'\nexport type R = RunResult\n",
      'orchestration/dsh.ts': "export const lazy = () => import('@deepseek-ai/dsh-app-boot')\n",
      'knowledge/dsh.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const k = defineTool\n",
      'connectors/dsh.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const c = defineTool\n",
      'governance/dsh.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const g = defineTool\n",
      'gateway/dsh.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const gw = defineTool\n",
      'index.ts': "export * from './contracts/errors.js'\nimport '@deepseek-ai/dsh-sdk-client'\n",
      'testing.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport { defineTool }\n",
      'cli.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport { defineTool }\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const byFrom = new Map(
        result.deepseekImportViolations.map((v) => [v.from, v]),
      )
      // Allowed: runtime/dsh-adapter/**, native.ts
      assert.equal(byFrom.has('runtime/dsh-adapter/bridge.js'), false)
      assert.equal(byFrom.has('native.ts'), false)
      // Disallowed: production layers, runtime outside the adapter, tooling, other root entries
      for (const bad of [
        'runtime/runner.ts',
        'tooling/cli.ts',
        'tooling/plugins/call.ts',
        'contracts/dsh.ts',
        'orchestration/dsh.ts',
        'knowledge/dsh.ts',
        'connectors/dsh.ts',
        'governance/dsh.ts',
        'gateway/dsh.ts',
        'index.ts',
        'testing.ts',
        'cli.ts',
      ]) {
        assert.ok(byFrom.has(bad), `expected @deepseek-ai violation from ${bad}`)
        assert.equal(byFrom.get(bad).ruleId, 'deepseek-ai-import-boundary')
      }
      assert.equal(byFrom.get('contracts/dsh.ts').specifier, '@deepseek-ai/dsh-sdk-client')
      assert.equal(byFrom.get('contracts/dsh.ts').kind, 'type')
      assert.equal(byFrom.get('orchestration/dsh.ts').kind, 'dynamic')
      assert.equal(byFrom.get('gateway/dsh.ts').kind, 'runtime')
      assert.equal(byFrom.get('tooling/plugins/call.ts').kind, 'dynamic')
      assert.match(formatReport(result), /Bare package import boundary violations/)
    },
  )
})

test('ignores non-deepseek bare packages for the upstream import boundary', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'contracts/zod-user.ts': "import { z } from 'zod'\nexport const s = z.string()\n",
      'gateway/other-pkg.ts': "import { Pool } from 'pg'\nexport const p = Pool\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.deepseekImportViolations.length, 0)
      assert.equal(result.ok, true, formatReport(result))
    },
  )
})

test('CLI --json reports deepseek import violations while keeping existing fields', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'gateway/bad-dsh.ts': "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const bad = defineTool\n",
    },
    (dir) => {
      assert.throws(
        () =>
          execFileSync(process.execPath, [scriptPath, '--src', dir, '--json'], {
            encoding: 'utf8',
          }),
        (err) => {
          assert.equal(err.status, 1)
          const parsed = JSON.parse(err.stdout)
          assert.equal(parsed.ok, false)
          assert.equal(parsed.deepseekImportViolations.length, 1)
          assert.equal(parsed.deepseekImportViolations[0].from, 'gateway/bad-dsh.ts')
          assert.equal(parsed.deepseekImportViolations[0].specifier, '@deepseek-ai/dsh-tools')
          assert.ok(Array.isArray(parsed.forbiddenRuleViolations))
          assert.ok(Array.isArray(parsed.unresolvedImports))
          assert.match(err.stdout, /"deepseekImportViolations"/)
          return true
        },
      )
    },
  )
})

test('parseImports detects require, createRequire, import=require and dynamic template specifiers', () => {
  const source = [
    "const a = require('./a.js')",
    "const b = createRequire(import.meta.url)('./b.js')",
    "const r = createRequire(import.meta.url)",
    "const c = r('./c.js')",
    "import d = require('./d.js')",
    "const e = require(flag ? './e.js' : 'pkg')",
    "const f = (name) => import(`./f/${name}.js`)",
    "const g = (name) => require(`./g/${name}.js`)",
    "const h = (name) => import(name)",
    "const i = createRequire(import.meta.url)('@deepseek-ai/dsh-tools')",
    "const j = require('../package.json')",
    "const k = createRequire(import.meta.resolve('@yuhangwu97/dsh-app-sdk'))('../package.json')",
    "const target = './t.js'",
    "const l = require(target)",
  ].join('\n')

  const parsed = parseImports(source).map(({ specifier, kind, statement, dynamic, computed }) => ({
    specifier,
    kind,
    statement,
    dynamic: dynamic === true,
    computed: computed === true,
  }))

  assert.deepEqual(parsed, [
    { specifier: './a.js', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: './b.js', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: './c.js', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: './d.js', kind: 'runtime', statement: 'import-equals', dynamic: false, computed: false },
    { specifier: './e.js', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: 'pkg', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: './f/${…}.js', kind: 'dynamic', statement: 'dynamic-import', dynamic: true, computed: false },
    { specifier: './g/${…}.js', kind: 'dynamic', statement: 'require', dynamic: true, computed: false },
    { specifier: '<computed>', kind: 'dynamic', statement: 'dynamic-import', dynamic: false, computed: true },
    { specifier: '@deepseek-ai/dsh-tools', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: '../package.json', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
    { specifier: './t.js', kind: 'runtime', statement: 'require', dynamic: false, computed: false },
  ])
})

test('detects require, createRequire and import=require bypasses in layer and @deepseek-ai guards', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'contracts/require-layer.ts': "export const cli = require('../tooling/cli.js')\n",
      'contracts/require-dsh.ts': "export const dsh = require('@deepseek-ai/dsh-tools')\n",
      'contracts/create-dsh.ts':
        "const require = createRequire(import.meta.url)\nexport const dsh = require('@deepseek-ai/dsh-tools')\n",
      'gateway/require-create.ts':
        "import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)\nexport const cli = require('../tooling/cli.js')\n",
      'contracts/import-eq.ts':
        "import cli = require('../tooling/cli.js')\nexport { cli }\n",
      'knowledge/require-create-direct.ts':
        "const r = createRequire(import.meta.url)\nexport const cli = r('../tooling/cli.js')\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const pairs = result.layerViolations.map((v) => `${v.from}->${v.to}`)
      for (const pair of [
        'contracts/require-layer.ts->tooling/cli.ts',
        'gateway/require-create.ts->tooling/cli.ts',
        'contracts/import-eq.ts->tooling/cli.ts',
        'knowledge/require-create-direct.ts->tooling/cli.ts',
      ]) {
        assert.ok(pairs.includes(pair), `expected layer violation ${pair}`)
      }
      const deepseek = result.deepseekImportViolations.map((v) => `${v.from}:${v.kind}`)
      assert.ok(deepseek.includes('contracts/require-dsh.ts:runtime'))
      assert.ok(deepseek.includes('contracts/create-dsh.ts:runtime'))
      assert.match(formatReport(result), /Layer boundary violations/)
      assert.match(formatReport(result), /Bare package import boundary violations/)
    },
  )
})

test('detects template/computed dynamic specifiers and const-resolved requires', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'contracts/dynamic-template.ts': 'export const load = (name) => import(`../tooling/${name}.js`)\n',
      'gateway/require-template.ts': 'export const load = (name) => require(`../tooling/${name}.js`)\n',
      'contracts/dynamic-dsh.ts': 'export const load = (name) => import(`@deepseek-ai/${name}`)\n',
      'contracts/computed-import.ts': 'export const load = (name) => import(name)\n',
      'gateway/computed-require.ts': 'export const load = (name) => require(name)\n',
      'tooling/other.ts': 'export const load = (name) => import(name)\n',
      'contracts/concatenated.ts': "export const load = (name) => import('../tooling/' + name + '.js')\n",
      'orchestration/resolved-const.ts':
        "const target = '../tooling/cli.js'\nexport const cli = require(target)\n",
      'knowledge/conditional-require.ts':
        "export const load = (flag) => require(flag ? '../tooling/cli.js' : 'safe')\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, false)
      const dynamic = result.unresolvedImports
        .filter((u) => u.reason === 'dynamic')
        .map((u) => `${u.from}:${u.specifier}`)
      assert.ok(dynamic.includes('contracts/dynamic-template.ts:../tooling/${…}.js'))
      assert.ok(dynamic.includes('gateway/require-template.ts:../tooling/${…}.js'))
      assert.ok(dynamic.includes('contracts/computed-import.ts:<computed>'))
      assert.ok(dynamic.includes('gateway/computed-require.ts:<computed>'))
      assert.ok(dynamic.includes('tooling/other.ts:<computed>'))
      assert.ok(dynamic.includes('contracts/concatenated.ts:../tooling/${…}'))
      const pairs = result.layerViolations.map((v) => `${v.from}->${v.to}`)
      assert.ok(pairs.includes('orchestration/resolved-const.ts->tooling/cli.ts'))
      assert.ok(pairs.includes('knowledge/conditional-require.ts->tooling/cli.ts'))
      const deepseek = result.deepseekImportViolations.map((v) => `${v.from}:${v.kind}`)
      assert.ok(deepseek.includes('contracts/dynamic-dsh.ts:dynamic'))
      assert.match(formatReport(result), /dynamic\)/)
    },
  )
})

test('allows computed dynamic specifiers only in configured loader files and external createRequire bases', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'runtime/dsh-adapter/loader.ts': 'export const load = (name) => import(name)\n',
      'runtime/dsh-adapter/dsh-template.ts': 'export const load = (name) => import(`@deepseek-ai/${name}`)\n',
      'runtime/dsh-adapter/dep.ts':
        "import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)\nexport const dsh = require('@deepseek-ai/dsh-tools')\n",
      'tooling/debug.ts': 'export const load = (path) => import(path)\n',
      'tooling/plugins/batch.ts':
        "export const sdk = () => createRequire(import.meta.resolve('@yuhangwu97/dsh-app-sdk'))('../package.json')\n",
    },
    (dir) => {
      const result = analyzeProject(dir)
      assert.equal(result.ok, true, formatReport(result))
      assert.equal(result.unresolvedImports.length, 0)
      assert.equal(result.deepseekImportViolations.length, 0)
    },
  )
})

test('CLI --json fails on dynamic template imports with a dynamic reason', () => {
  withFixture(
    {
      ...validLayeredTree(),
      'contracts/dynamic-template.ts': 'export const load = (name) => import(`../tooling/${name}.js`)\n',
    },
    (dir) => {
      assert.throws(
        () =>
          execFileSync(process.execPath, [scriptPath, '--src', dir, '--json'], {
            encoding: 'utf8',
          }),
        (err) => {
          assert.equal(err.status, 1)
          const parsed = JSON.parse(err.stdout)
          assert.equal(parsed.ok, false)
          assert.equal(parsed.unresolvedImports.length, 1)
          assert.equal(parsed.unresolvedImports[0].reason, 'dynamic')
          assert.equal(parsed.unresolvedImports[0].statement, 'dynamic-import')
          return true
        },
      )
    },
  )
})
