// Node 22+ host (DSH runtime needs ^24.22.3 || >=26.13.1); uses only the standard library. Never pass credentials in argv.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readFileSync,
  chmodSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  lstatSync,
} from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const root = fileURLToPath(new URL('../../', import.meta.url))
const state = resolve(process.env.DSH_PRIVATE_DIR || join(homedir(), '.dsh-private'))
const tenantNames = ['alpha', 'beta']
const keys = [
  'postgres',
  ...tenantNames.flatMap((tenant) =>
    ['read', 'ingest', 'reader', 'editor'].map((key) => tenant + '_' + key),
  ),
]
const secret = (key) => readFileSync(join(state, 'secrets', key), 'utf8').trim()
const settings = join(state, 'stack.json')
const gateway = 'dsh-app-gateway:local'
const database = 'dsh-app-postgres:local'
const imageLabel = 'org.dsh-app-sdk.gateway-inputs'
const read = (name) => readFileSync(join(root, name))
const relativeState = relative(root, state)
if (!relativeState.startsWith('..' + sep) || /[\n\r$]/.test(state)) {
  throw Error('Choose a private state directory outside the checkout')
}

function docker(args, quiet = false, input) {
  return execFileSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    stdio: [input ? 'pipe' : 'ignore', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'],
  })?.trim()
}

function image(tag) {
  if (!docker(['image', 'ls', '-q', tag], true)) return null
  return JSON.parse(docker(['image', 'inspect', tag], true))[0]
}

function validate(config) {
  if (
    !/^dsh-private-[a-f0-9]{16}$/.test(config.project) ||
    config.alpha === config.beta ||
    tenantNames.some((t) => !Number.isInteger(config[t]) || config[t] < 1024 || config[t] > 65535)
  )
    throw Error('Invalid stack name or ports')
}

function privateDirectory(dir) {
  const info = lstatSync(dir)
  const path = relative(root, realpathSync(dir))
  if (
    !info.isDirectory() ||
    info.mode & 0o077 ||
    !path.startsWith('..' + sep) ||
    info.uid !== process.getuid()
  )
    throw Error('Expected a private, owner-only directory outside the checkout')
}

function init() {
  const config = {
    project: 'dsh-private-' + randomBytes(8).toString('hex'),
    alpha: Number(process.env.DSH_ALPHA_PORT || 18787),
    beta: Number(process.env.DSH_BETA_PORT || 18788),
  }
  validate(config)
  // Refuse to overwrite an existing deployment or regenerate database keys.
  mkdirSync(state, { mode: 0o700 })
  privateDirectory(state)
  mkdirSync(join(state, 'data'), { mode: 0o700 })
  mkdirSync(join(state, 'secrets'), { mode: 0o700 })
  for (const key of keys) {
    // Compose bind-mounts only the individual file to the non-root worker.
    // The two parent directories never grant host group/other access.
    const file = join(state, 'secrets', key)
    writeFileSync(file, randomBytes(32).toString('hex') + '\n', { mode: 0o400, flag: 'wx' })
    // A restrictive host umask must not prevent the non-root service reading the bind mount.
    chmodSync(file, 0o444)
  }
  writeFileSync(settings, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  console.log('Initialized ' + state + ' · keep the entire directory private')
}

function digest() {
  const hash = createHash('sha256')
  const files = [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    ...readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(ts|js)$/.test(entry.name))
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')),
    ...readdirSync(join(root, 'examples'))
      .filter((name) => name.endsWith('plugins.json'))
      .map((name) => 'examples/' + name),
    ...readdirSync(join(root, 'deploy/tenant'))
      .filter((name) => name.startsWith('Dockerfile') || name.endsWith('.mjs'))
      .map((name) => 'deploy/tenant/' + name),
  ]
  for (const file of files.sort())
    hash
      .update(file + '\0')
      .update(read(file))
      .update('\0')
  return hash.digest('hex')
}

function start(compose) {
  if (!image(database)) {
    docker(['build', '-t', database, '-'], false, 'FROM pgvector/pgvector:pg16\n')
  }
  const signature = digest()
  const previous = image(gateway)
  if (previous?.Config.Labels?.[imageLabel] !== signature) {
    if (previous) console.log('Previous ' + gateway + ' ' + previous.Id)
    docker([
      'build',
      '-f',
      'deploy/tenant/Dockerfile',
      '--label',
      imageLabel + '=' + signature,
      '-t',
      gateway,
      '.',
    ])
  }
  compose('up', '-d', '--wait', '--wait-timeout', '100', 'db')
  compose('run', '--rm', '--no-deps', '-T', 'bootstrap')
  compose('up', '-d', '--wait', '--wait-timeout', '100', 'alpha', 'beta')
  if (previous && image(gateway).Id !== previous.Id) {
    // Only retire this exact predecessor once all of its tags and users are gone.
    const dangling = docker(
      ['image', 'ls', '-q', '--no-trunc', '--filter', 'dangling=true'],
      true,
    ).split('\n')
    const old =
      dangling.includes(previous.Id) &&
      JSON.parse(docker(['image', 'inspect', previous.Id], true))[0]
    if (
      old &&
      !old.RepoTags?.length &&
      !docker(['ps', '-aq', '--filter', 'ancestor=' + previous.Id], true)
    )
      docker(['image', 'rm', previous.Id])
  }
}

// Keep the observation clock and transports replaceable for offline fault tests.
export async function verify(config, compose, mode, {
  run = docker, send = fetch, credential = secret, now = () => performance.now(), sleep = delay,
  emit = (record) => console.log(JSON.stringify(record)), signal,
  seconds = Number(process.env.DSH_SOAK_SECONDS ?? 300),
} = {}) {
  const soak = mode === '--soak'
  if (soak && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400))
    throw Error('DSH_SOAK_SECONDS must be an integer from 1 to 86400')
  const summary = {
    type: 'summary', requestedSeconds: seconds, elapsedMs: 0, windows: 0,
    verifiedSearches: 0, foreignReadsDenied: 0, maxPairMs: 0, complete: false,
    cleanup: 'not_needed', interrupted: false, passed: false,
  }
  const baseline = new Map()
  function checkEndpoints(cleaning = false) {
    // Never send role tokens to a replacement worker, even for cleanup.
    for (const service of soak ? [...tenantNames, 'db'] : tenantNames) {
      const container = run([
        'ps', '-q', '--no-trunc',
        '--filter', 'label=com.docker.compose.project=' + config.project,
        '--filter', 'label=com.docker.compose.service=' + service,
        '--filter', 'health=healthy',
      ], true)
      if (!/^[0-9a-f]{64}$/.test(container) || (service !== 'db' &&
          run(['port', container, '8787/tcp'], true) !== '127.0.0.1:' + config[service]))
        throw Error('Missing healthy service or unexpected binding for ' + service)
      if (!soak) continue
      const started = run(['inspect', '--format', '{{.State.StartedAt}} {{.RestartCount}}', container], true)
      const original = baseline.get(service)
      if (!original) baseline.set(service, { container, started })
      else if (container !== original.container || started !== original.started) {
        summary.change = container !== original.container ? 'replacement' : 'restart'
        summary.service = service
        if (!cleaning || container !== original.container) throw Error('Service changed')
      }
    }
  }
  const id = 'verify-' + randomUUID()
  const query = 'verify' + randomBytes(12).toString('hex')
  const rows = tenantNames.map((tenant, index) => ({
    tenant,
    other: tenantNames[1 - index],
    marker: randomBytes(12).toString('hex'),
    url: 'http://127.0.0.1:' + config[tenant] + '/v1/',
  }))
  const request = async (row, path, token, body, expected = 200) => {
    if (body.changes?.[0]?.op !== 'remove') signal?.throwIfAborted()
    const r = await send(row.url + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        connection: 'close',
        authorization: 'Bearer ' + credential(token),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    assert.equal(
      r.status,
      expected,
      row.tenant + ' ' + path + ' returned ' + r.status + ', expected ' + expected,
    )
    return r.json()
  }
  async function confirm() {
    for (const row of rows) {
      const data = await request(row, 'search', row.tenant + '_reader', { query })
      if (
        data.length !== 1 ||
        data[0].id !== id + '#p1' ||
        data[0].revision !== row.revision ||
        data[0].text !== query + ' ' + row.marker
      )
        throw Error('Unexpected tenant search result')
    }
  }
  async function observe() {
    const start = now()
    let window = start
    let previous = start
    let pairs = 0
    let denied = 0
    let slowest = 0
    for (;;) {
      signal?.throwIfAborted()
      const before = now()
      await confirm()
      slowest = Math.max(slowest, now() - before)
      pairs++
      const checkForeign = (summary.verifiedSearches / rows.length) % 20 === 0
      summary.verifiedSearches += rows.length
      summary.maxPairMs = Math.max(summary.maxPairMs, Math.ceil(slowest))
      if (checkForeign) {
        for (const row of rows) {
          await request(row, 'search', row.other + '_reader', { query }, 403)
          denied++
          summary.foreignReadsDenied++
        }
      }
      await sleep(100)
      const end = now()
      summary.elapsedMs = Math.floor(end - start)
      signal?.throwIfAborted()
      // A suspended host or blocked check cannot stand in for a minute of observations.
      if (end - previous > 60000) {
        summary.gapMs = Math.round(end - previous)
        throw Error('Observation gap')
      }
      previous = end
      const finished = end - start >= seconds * 1000
      if (!finished && end - window < 60000) continue
      checkEndpoints()
      emit({
        type: 'window', elapsedMs: summary.elapsedMs, windowMs: Math.round(end - window),
        verifiedSearches: pairs * rows.length, foreignReadsDenied: denied, maxPairMs: Math.ceil(slowest),
      })
      summary.windows++
      if (finished) break
      window = end
      pairs = denied = slowest = 0
    }
  }
  let stage = 'endpoints'
  try {
    checkEndpoints()
    stage = 'setup'
    for (const row of rows) {
      const body = { changes: [{ op: 'upsert', id, markdown: query + ' ' + row.marker }] }
      // Mark even the negative probes until the gateway confirms denial.
      row.pending = true
      await request(row, 'sync', row.tenant + '_reader', body, 403)
      await request(row, 'sync', row.other + '_editor', body, 403)
      row.pending = false
      await request(row, 'search', row.other + '_reader', { query }, 403)
      await request(row, 'search', row.tenant + '_reader', { query, tenant: row.other }, 400)
      await request(row, 'run', row.tenant + '_editor', { input: 'example' }, 403)
      // The server may commit before a response reaches this process.
      row.pending = true
      const report = await request(row, 'sync', row.tenant + '_editor', body)
      assert.equal(report.created, 1)
      assert.equal(report.results[0].id, id)
      assert.ok(typeof report.results[0].revision === 'string' && report.results[0].revision)
      row.revision = report.results[0].revision
    }
    await confirm()
    if (soak) {
      stage = 'observation'
      await observe()
      summary.complete = true
    }
    if (mode === '--recreate') {
      console.log('Recreating the selected stack to check persistence')
      compose('down')
      start(compose)
      checkEndpoints()
      await confirm()
    }
  } catch (error) {
    if (!soak) throw error
    summary.failure = stage
  } finally {
    if (rows.some(row => row.pending)) {
      summary.cleanup = 'unconfirmed'
      try {
        checkEndpoints(true)
        const cleanups = await Promise.allSettled(rows.map(async row => {
          if (!row.pending) return
          if (!row.revision) throw Error('Missing revision')
          const body = { changes: [{ op: 'remove', id, expectedRevision: row.revision }] }
          const result = await request(row, 'sync', row.tenant + '_editor', body)
          assert.equal(result.removed, 1)
        }))
        if (cleanups.every(result => result.status === 'fulfilled')) summary.cleanup = 'removed'
      } catch {
        // Cleanup is uncertain. Do not expose raw transport or container errors.
      }
      if (summary.cleanup !== 'removed') {
        const message = 'Reconcile synthetic document ' + id + ' in the selected stack'
        if (!soak) throw Error(message)
        console.error(message)
      }
    }
  }
  if (soak) {
    summary.interrupted = Boolean(signal?.aborted)
    summary.passed = summary.complete && !summary.interrupted && !summary.change &&
      summary.cleanup === 'removed'
    emit(summary)
    return summary.passed
  }
  return true
}

async function main() {
  const [action, flag, ...extra] = process.argv.slice(2)
  const json = flag === '--soak' && extra.length === 1 && extra[0] === '--json'
  if (
    !['init', 'preflight', 'up', 'verify', 'status', 'down'].includes(action) ||
    (flag && !(action === 'verify' && ['--recreate', '--soak'].includes(flag))) ||
    (extra.length && !json)
  )
    throw Error(
      'Usage: node deploy/private/manage.mjs init|preflight|up|verify [--recreate|--soak [--json]]|status|down',
    )
  if (action === 'init') return init()
  privateDirectory(state)
  const config = JSON.parse(readFileSync(settings, 'utf8'))
  validate(config)
  Object.assign(process.env, {
    DSH_PRIVATE_DIR: state,
    DSH_ALPHA_PORT: String(config.alpha),
    DSH_BETA_PORT: String(config.beta),
  })
  const compose = (...args) =>
    docker([
      'compose',
      '--env-file',
      '/dev/null',
      '--project-name',
      config.project,
      '--file',
      'deploy/private/compose.yaml',
      ...args,
    ])
  if (action === 'down') compose('down')
  else if (action === 'status') compose('ps')
  else {
    privateDirectory(join(state, 'secrets'))
    if (!lstatSync(join(state, 'data')).isDirectory()) throw Error('Missing database directory')
    for (const key of keys) {
      const info = lstatSync(join(state, 'secrets', key))
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.mode & 0o022 ||
        !/^[a-f0-9]{64}$/.test(secret(key))
      )
        throw Error('Invalid credential file: ' + key)
    }
    if (new Set(keys.map(secret)).size !== keys.length)
      throw Error('Credentials must all be distinct')
    const engine = docker(['version', '--format', '{{.Server.Version}} {{.Server.Os}}'], true)
    if (!engine.endsWith(' linux') || !(Number.parseInt(engine, 10) >= 28))
      throw Error('Use local Docker Engine 28+ with Linux containers')
    const [major, minor] = docker(['compose', 'version', '--short'], true)
      .replace(/^v/, '')
      .split('.')
      .map(Number)
    if (!(major > 2 || (major === 2 && minor >= 24))) throw Error('Use Docker Compose 2.24+')
    compose('config', '--quiet')
    if (action === 'preflight') {
      const current = image(gateway)?.Config.Labels?.[imageLabel] === digest()
      console.log(
        'Preflight OK · ' +
          config.project +
          ' · gateway ' +
          (current ? 'ready' : 'build required') +
          ' · PostgreSQL ' +
          (image(database) ? 'local' : 'pull required'),
      )
    }
    if (action === 'up') start(compose)
    if (action === 'verify') {
      const controller = new AbortController()
      const stop = () => controller.abort()
      if (flag === '--soak') {
        process.on('SIGINT', stop)
        process.on('SIGTERM', stop)
      }
      try {
        const passed = await verify(config, compose, flag, { signal: controller.signal })
        if (!passed) process.exitCode = 1
        if (!passed || json) return
        console.log('PASS tenant credentials, route and write grants, same-ID retrieval, cleanup' +
          (flag === '--recreate' ? ', persistence' : ''))
      } finally {
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
      }
    }
    for (const name of tenantNames) console.log(name + ' http://127.0.0.1:' + config[name])
  }
}

if (import.meta.main) await main()
