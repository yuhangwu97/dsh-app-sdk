import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { SaxesParser } from 'saxes'
import pkg from '../package.json' with { type: 'json' }
import lock from '../package-lock.json' with { type: 'json' }
import api from '../docs/openapi.json' with { type: 'json' }

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

// Check the source consumer as well as the modules before release archives exist.
function coordinates(file, element, artifact) {
  const xml = new SaxesParser({ xmlns: true })
  const path = []
  const matches = []
  let fields
  xml.on('opentag', ({ local }) => {
    path.push(local)
    if (path.join('/') === element) fields = {}
  })
  xml.on('text', (text) => {
    if (!fields || path.slice(0, -1).join('/') !== element) return
    const key = path.at(-1)
    if (key === 'artifactId' || key === 'version') fields[key] = (fields[key] ?? '') + text
  })
  xml.on('closetag', () => {
    if (path.join('/') === element) {
      if (fields.artifactId?.trim() === artifact) matches.push(fields.version?.trim())
      fields = undefined
    }
    path.pop()
  })
  xml.write(read('clients/java/' + file)).close()
  assert.deepEqual(matches, [pkg.version], file + ' ' + artifact)
}

test('the source SDK, lockfile, HTTP contract and language packages agree before tagging', () => {
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(api.info.version, pkg.version)
  const python = read('clients/python/pyproject.toml').split(/^\[project\]\s*$/m)[1].split(/^\[/m)[0]
  const version = python.match(/^version\s*=\s*["']([^"']+)["']/m)?.[1]
  assert.equal(version, pkg.version.replace('-dev.', '.dev'))
  coordinates('pom.xml', 'project', 'dsh-app-parent')
  for (const module of ['client', 'starter']) {
    coordinates(module + '/pom.xml', 'project/parent', 'dsh-app-parent')
  }
  coordinates('examples/support/pom.xml', 'project/dependencies/dependency', 'dsh-app-spring-boot-starter')
  // Go modules use Git tags, verified separately by the release workflow.
  const repo = pkg.repository.url.replace(/^git\+https:\/\//, '').replace(/\.git$/, '')
  assert.equal(read('clients/go/go.mod').match(/^module\s+(\S+)/m)?.[1], repo + '/clients/go')
})
