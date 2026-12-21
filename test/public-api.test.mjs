import test from 'node:test'
import assert from 'node:assert/strict'
import * as root from '../dist/index.js'
import * as tooling from '../dist/tooling/index.js'
import * as postgres from '../dist/knowledge/adapters/postgres.js'
import {
  ROOT_EXPORTS,
  MOVED_TOOLING_EXPORTS,
  MOVED_POSTGRES_EXPORTS,
} from './public-api.snapshot.mjs'

test('root entrypoint exposes the exact sorted runtime export snapshot', () => {
  assert.deepEqual(Object.keys(root).sort(), ROOT_EXPORTS)
  assert.equal(new Set(ROOT_EXPORTS).size, ROOT_EXPORTS.length, 'snapshot has duplicates')
  assert.deepEqual([...ROOT_EXPORTS].sort(), ROOT_EXPORTS, 'snapshot must stay sorted')
  assert.equal(ROOT_EXPORTS.length, 92)
})

test('root entrypoint does not export tooling-only or postgres symbols', () => {
  assert.equal(MOVED_TOOLING_EXPORTS.length + MOVED_POSTGRES_EXPORTS.length, 79)
  for (const name of [...MOVED_TOOLING_EXPORTS, ...MOVED_POSTGRES_EXPORTS]) {
    assert.equal(name in root, false, `root entrypoint must not export ${name}`)
  }
})

test('tooling and postgres subpaths still expose every moved symbol', () => {
  for (const name of MOVED_TOOLING_EXPORTS) {
    assert.ok(name in tooling, `dist/tooling/index.js is missing ${name}`)
    assert.notEqual(tooling[name], undefined, `dist/tooling/index.js export ${name} is undefined`)
  }
  for (const name of MOVED_POSTGRES_EXPORTS) {
    assert.ok(name in postgres, `dist/knowledge/adapters/postgres.js is missing ${name}`)
    assert.notEqual(
      postgres[name],
      undefined,
      `dist/knowledge/adapters/postgres.js export ${name} is undefined`,
    )
  }
})

test('root entrypoint keeps core 0.12-compatible symbols', () => {
  for (const name of [
    'AppError',
    'identity',
    'createKnowledgeRegistry',
    'tool',
    'textKnowledge',
    'markdownKnowledge',
    'workflow',
    'z',
    'askKnowledge',
    'createAgent',
    'createTenantGateway',
    'loadPlugins',
    'createHttpHandler',
    'estimateTokenCost',
    'createAuditJournal',
    'createMemory',
    'createBudget',
  ]) {
    assert.ok(name in root, `root entrypoint is missing ${name}`)
  }
})
