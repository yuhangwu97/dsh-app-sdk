import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import pkg from '../package.json' with { type: 'json' }
import lock from '../package-lock.json' with { type: 'json' }
import api from '../docs/openapi.json' with { type: 'json' }

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('the source SDK, lockfile, HTTP contract and language packages agree before tagging', () => {
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(api.info.version, pkg.version)
  const python = read('clients/python/pyproject.toml').split(/^\[project\]\s*$/m)[1].split(/^\[/m)[0]
  const version = python.match(/^version\s*=\s*["']([^"']+)["']/m)?.[1]
  assert.equal(version, pkg.version.replace('-dev.', '.dev'))
  // Go modules use Git tags, verified separately by the release workflow.
  const repo = pkg.repository.url.replace(/^git\+https:\/\//, '').replace(/\.git$/, '')
  assert.equal(read('clients/go/go.mod').match(/^module\s+(\S+)/m)?.[1], repo + '/clients/go')
})
