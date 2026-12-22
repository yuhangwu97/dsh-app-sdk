import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import pkg from '../package.json' with { type: 'json' }
import studioPkg from '../studio/package.json' with { type: 'json' }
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

  // Studio is released in lockstep with core: same version, exact core dependency.
  assert.equal(studioPkg.name, '@yuhangwu97/dsh-app-studio')
  assert.equal(studioPkg.version, pkg.version)
  assert.equal(studioPkg.dependencies['@yuhangwu97/dsh-app-sdk'], pkg.version)
  assert.equal(studioPkg.publishConfig.access, pkg.publishConfig.access)
  assert.equal(studioPkg.publishConfig.tag, pkg.publishConfig.tag)
  assert.equal(studioPkg.publishConfig.registry, pkg.publishConfig.registry)
  assert.equal(lock.packages['studio']?.version, pkg.version)
  assert.equal(lock.packages['studio']?.dependencies?.['@yuhangwu97/dsh-app-sdk'], pkg.version)
  assert.equal(lock.packages['node_modules/@yuhangwu97/dsh-app-studio']?.resolved, 'studio')
  assert.equal(pkg.devDependencies['@yuhangwu97/dsh-app-studio'], 'file:./studio')
})
