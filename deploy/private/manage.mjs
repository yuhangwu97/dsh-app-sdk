// Node 24.9+; uses only the standard library. Never pass credentials in argv.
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
    ...readdirSync(join(root, 'src'))
      .filter((name) => /\.(ts|js)$/.test(name))
      .map((name) => 'src/' + name),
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

async function verify(config, compose, mode) {
  const recreate = mode === '--recreate'
  const seconds = mode === '--soak' ? Number(process.env.DSH_SOAK_SECONDS ?? 300) : 0
  if (mode === '--soak' && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400))
    throw Error('DSH_SOAK_SECONDS must be an integer from 1 to 86400')
  function checkEndpoints() {
    // Refuse to send a credential to an unrelated process after the stack stops.
    for (const tenant of tenantNames) {
      const ports = docker(
        [
          'ps',
          '-q',
          '--filter',
          'label=com.docker.compose.project=' + config.project,
          '--filter',
          'label=com.docker.compose.service=' + tenant,
          '--filter',
          'health=healthy',
        ],
        true,
      )
      if (!ports || docker(['port', ports, '8787/tcp'], true) !== '127.0.0.1:' + config[tenant])
        throw Error('No healthy worker at the expected loopback port for ' + tenant)
    }
  }
  checkEndpoints()
  const id = 'verify-' + randomUUID()
  const query = 'verify' + randomBytes(12).toString('hex')
  const rows = tenantNames.map((tenant, index) => ({
    tenant,
    other: tenantNames[1 - index],
    marker: randomBytes(12).toString('hex'),
    url: 'http://127.0.0.1:' + config[tenant] + '/v1/',
  }))
  const request = async (row, path, token, body, expected = 200) => {
    const r = await fetch(row.url + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        connection: 'close',
        authorization: 'Bearer ' + secret(token),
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
  try {
    for (const row of rows) {
      const body = { changes: [{ op: 'upsert', id, markdown: query + ' ' + row.marker }] }
      await request(row, 'sync', row.tenant + '_reader', body, 403)
      await request(row, 'sync', row.other + '_editor', body, 403)
      await request(row, 'search', row.other + '_reader', { query }, 403)
      await request(row, 'search', row.tenant + '_reader', { query, tenant: row.other }, 400)
      await request(row, 'run', row.tenant + '_editor', { input: 'example' }, 403)
      const report = await request(row, 'sync', row.tenant + '_editor', body)
      row.revision = report.results[0].revision
      assert.equal(report.created, 1)
    }
    await confirm()
    if (seconds) {
      // One loop at a time. Each minute recheck container ownership before using role tokens.
      const start = performance.now()
      let window = start
      let pairs = 0
      let denied = 0
      let slowest = 0
      do {
        const before = performance.now()
        await confirm()
        slowest = Math.max(slowest, performance.now() - before)
        if (pairs++ % 20 === 0) {
          for (const row of rows) {
            await request(row, 'search', row.other + '_reader', { query }, 403)
            denied++
          }
        }
        await delay(100)
        const now = performance.now()
        if (now - window >= 60000 || now - start >= seconds * 1000) {
          checkEndpoints()
          console.log(JSON.stringify({
            elapsedMs: Math.round(now - start), windowMs: Math.round(now - window),
            verifiedSearches: pairs * rows.length, foreignReadsDenied: denied,
            maxPairMs: Math.ceil(slowest),
          }))
          window = now
          pairs = denied = slowest = 0
        }
      } while (performance.now() - start < seconds * 1000)
    }
    if (recreate) {
      console.log('Recreating the selected stack to check persistence')
      compose('down')
      start(compose)
      checkEndpoints()
      await confirm()
    }
  } finally {
    if (rows.some((row) => row.revision)) {
      try {
        checkEndpoints()
      } catch {
        throw Error(
          'Check gateways and reconcile synthetic document ' + id + ' in the selected stack',
        )
      }
    }
    const cleanups = await Promise.allSettled(
      rows
        .filter((row) => row.revision)
        .map(async (row) => {
          const body = { changes: [{ op: 'remove', id, expectedRevision: row.revision }] }
          const result = await request(row, 'sync', row.tenant + '_editor', body)
          assert.equal(result.removed, 1)
        }),
    )
    if (cleanups.some((result) => result.status === 'rejected'))
      throw Error('Reconcile synthetic document ' + id + ' in the selected stack')
  }
  console.log(
    'PASS tenant credentials, route and write grants, same-ID retrieval, cleanup' +
      (recreate ? ', persistence' : ''),
  )
}

const [action, flag, ...extra] = process.argv.slice(2)
if (
  !['init', 'preflight', 'up', 'verify', 'status', 'down'].includes(action) ||
  (flag && !(action === 'verify' && ['--recreate', '--soak'].includes(flag))) ||
  extra.length
)
  throw Error(
    'Usage: node deploy/private/manage.mjs init|preflight|up|verify [--recreate|--soak]|status|down',
  )
if (action === 'init') {
  init()
} else {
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
    if (action === 'verify') await verify(config, compose, flag)
    for (const name of tenantNames) console.log(name + ' http://127.0.0.1:' + config[name])
  }
}
