import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshNotConfigured, requireDsh } from '../dist/runtime/dsh-adapter/dependencies.js'

const root = resolve('.')
const read = file => readFileSync(resolve(root, file), 'utf8')
const json = file => JSON.parse(read(file))
const rootPkg = json('package.json')
const runtimePkg = json('dsh-runtime/package.json')
const lock = json('package-lock.json')
const pins = [
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-llm-pi-ai',
  '@deepseek-ai/dsh-plugin-market-index',
  '@deepseek-ai/dsh-sdk-client',
  '@deepseek-ai/dsh-tool-web',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-web-fetch-http',
]
const dshVersion = '0.3.0-rc.4'

test('core install carries no DSH optional dependencies while the runtime package pins all eight', () => {
  assert.equal(rootPkg.optionalDependencies, undefined, 'core must not auto-install DSH packages')
  assert.deepEqual(
    Object.keys(rootPkg.devDependencies).filter(name => name.startsWith('@deepseek-ai/')).sort(),
    [...pins].sort(),
    'repository dev/CI dependencies keep the DSH packages for tests and local DSH mode',
  )
  for (const name of pins) assert.equal(rootPkg.devDependencies[name], dshVersion, name)
  assert.equal(runtimePkg.name, '@yuhangwu97/dsh-app-runtime-dsh')
  assert.equal(runtimePkg.version, '0.15.0-dev.1')
  assert.equal(runtimePkg.type, 'module')
  assert.deepEqual(runtimePkg.publishConfig, {
    access: 'public', tag: 'latest', registry: 'https://registry.npmjs.org/',
  })
  assert.deepEqual(Object.keys(runtimePkg.dependencies).sort(), [...pins].sort())
  for (const name of pins) assert.equal(runtimePkg.dependencies[name], dshVersion, name)
  assert.equal(runtimePkg.engines.node, '^24.22.3 || >=26.13.1')
  assert.equal(rootPkg.engines.node, '>=22', 'host-only core stays on Node 22+')
  assert.equal(runtimePkg.peerDependencies['@yuhangwu97/dsh-app-sdk'], '>=0.12.0')
  assert.equal(runtimePkg.peerDependenciesMeta['@yuhangwu97/dsh-app-sdk'].optional, true)
  assert.deepEqual(runtimePkg.files, ['README.md', 'LICENSE', 'index.js'])
  assert.equal(rootPkg.devDependencies['@yuhangwu97/dsh-app-runtime-dsh'], 'file:./dsh-runtime')
})

test('lockfile matches the split: no DSH optionalDependencies, DSH packages are dev, runtime is linked', () => {
  const rootLock = lock.packages['']
  assert.equal(rootLock.optionalDependencies, undefined)
  for (const name of pins) {
    assert.equal(rootLock.devDependencies[name], dshVersion, name)
    assert.equal(rootLock.optionalDependencies?.[name], undefined)
    const entry = lock.packages['node_modules/' + name]
    assert.equal(entry.dev, true, name + ' is dev after the split')
    assert.notEqual(entry.optional, true, name + ' is not optional')
  }
  assert.equal(lock.packages['node_modules/@deepseek-ai/dsh'].dev, true)
  assert.equal(lock.packages['node_modules/@deepseek-ai/dsh'].optional, undefined)
  assert.equal(rootLock.devDependencies['@yuhangwu97/dsh-app-runtime-dsh'], 'file:./dsh-runtime')
  assert.equal(lock.packages['node_modules/@yuhangwu97/dsh-app-runtime-dsh'].resolved, 'dsh-runtime')
  const runtime = lock.packages['dsh-runtime']
  assert.equal(runtime.name, '@yuhangwu97/dsh-app-runtime-dsh')
  assert.equal(runtime.version, '0.15.0-dev.1')
  assert.deepEqual(Object.keys(runtime.dependencies).sort(), [...pins].sort())
})

test('runtime package files are self-describing and license-complete', async () => {
  const { DSH_RUNTIME_PACKAGES, DSH_RUNTIME_VERSION } = await import(
    pathToFileURL(resolve(root, 'dsh-runtime/index.js')).href
  )
  assert.equal(DSH_RUNTIME_VERSION, dshVersion)
  assert.deepEqual([...DSH_RUNTIME_PACKAGES].sort(), [...pins].sort())
  const readme = read('dsh-runtime/README.md')
  assert.match(readme, /npm install @yuhangwu97\/dsh-app-sdk @yuhangwu97\/dsh-app-runtime-dsh/)
  assert.match(readme, /\^24\.22\.3 \|\| >=26\.13\.1/)
  assert.match(readme, /host mode/i)
  assert.match(readFileSync(resolve(root, 'dsh-runtime/LICENSE'), 'utf8'), /MIT License/)
})

test('missing DSH dependencies fail closed with a message naming the runtime package', () => {
  const error = dshNotConfigured()
  assert.equal(error.code, 'NOT_CONFIGURED')
  assert.match(error.message, /@yuhangwu97\/dsh-app-runtime-dsh/)
  assert.match(error.message, /npm install @yuhangwu97\/dsh-app-runtime-dsh/)
  assert.throws(
    () => requireDsh('@deepseek-ai/definitely-not-installed'),
    error => error.code === 'NOT_CONFIGURED' && /@yuhangwu97\/dsh-app-runtime-dsh/.test(error.message),
  )
})
