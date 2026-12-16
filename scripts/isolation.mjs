// Run two independent DSH workers using the same read-only image and no external network.
import { randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const docker = promisify(execFile).bind(null, 'docker')
const image = process.env.DSH_ISOLATION_IMAGE || 'dsh-app-gateway:local'
const command = await readFile(
  new URL('../test/integration/isolated-worker.mjs', import.meta.url),
  'utf8',
)
const key = () => randomBytes(24).toString('hex')
const jobs = ['alpha', 'beta'].map((tenant, i) => ({
  tenant,
  reader: key(),
  replacement: key(),
  editor: key(),
  marker: key(),
  price: 100 + i,
}))
const started = performance.now()
const ready = new Set()
const barrier = Promise.withResolvers()
let stage = 'image'

async function run(job, other, imageId) {
  const name = 'dsh-check-' + randomUUID()
  let finished = false
  try {
    const worker = docker(
      [
        'run',
        '--rm',
        '--pull=never',
        '-i',
        '--name',
        name,
        '--network',
        'none',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--user',
        '10001:10001',
        '--memory=768m',
        '--cpus=1',
        '--pids-limit=128',
        imageId,
        'node',
        '--input-type=module',
        '-e',
        command,
      ],
      { timeout: 120000 },
    )
    const { stdin, stdout } = worker.child
    stdin.on('error', () => barrier.resolve(false))
    // Both workers must hold an exclusive file at the same path before either plugin reads it.
    createInterface({ input: stdout }).once('line', (line) => {
      if (line !== 'ready') return barrier.resolve(false)
      ready.add(name)
      if (ready.size === jobs.length) barrier.resolve(true)
    })
    stdin.write(JSON.stringify({ ...job, foreign: other.editor }) + '\n')
    barrier.promise.then((ok) => stdin.end(ok ? 'check\n' : 'stop\n'))
    const output = (await worker).stdout
    finished = true
    const [first, receipt, ...extra] = output.split('\n')
    assert.equal(first, 'ready')
    assert.equal(extra.length, 0)
    const result = JSON.parse(receipt)
    assert.equal(result.marker, job.marker)
    assert.equal(result.total, job.price * 3)
    return result
  } finally {
    barrier.resolve(false)
    // --rm handles normal exits. Stop only this worker if the Docker client timed out.
    if (!finished) await docker(['stop', '--time', '2', name], { timeout: 10000 }).catch(() => {})
  }
}

async function check() {
  const { stdout } = await docker(['image', 'inspect', '--format', '{{.Id}}', '--', image])
  const imageId = stdout.trim()
  assert.match(imageId, /^sha256:[a-f0-9]{64}$/)
  stage = 'workers'
  const results = await Promise.allSettled(jobs.map((job, i) => run(job, jobs[1 - i], imageId)))
  for (const result of results) if (result.status === 'rejected') throw result.reason
  stage = 'comparison'
  const [a, b] = results.map((r) => r.value)
  for (const ns of ['pid', 'net', 'mnt']) {
    const format = new RegExp('^' + ns + ':\\[\\d+\\]$')
    assert.match(a[ns], format)
    assert.match(b[ns], format)
    assert.notEqual(a[ns], b[ns])
  }
  assert.notEqual(a.marker, b.marker)
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(a.sdk, pkg.version)
  assert.equal(a.sdk, b.sdk)
  assert.equal(a.node, b.node)
  assert.match(a.node, /^v\d+\.\d+\.\d+$/)
  return {
    imageId,
    sdk: a.sdk,
    node: a.node,
    workers: jobs.length,
    pluginTotals: [a.total, b.total],
    checks: [
      'separate-pid-net-mount',
      'loopback-only',
      'non-root-no-capabilities',
      'read-only-root',
      'private-tmpfs',
      'trusted-plugin-receipts',
      'reader-write-denied',
      'foreign-read-write-denied',
      'tenant-override-rejected',
      'same-id-distinct-cited-answers',
      'reader-rotation',
    ],
  }
}

const json = process.argv.includes('--json')
let report
try {
  report = { passed: true, ...(await check()) }
} catch {
  // Docker diagnostics and failed assertions can include synthetic credentials and source text.
  report = { passed: false, error: 'ISOLATION_CHECK_FAILED', stage, workersReady: ready.size }
  process.exitCode = 1
}
report.checkedAt = new Date().toISOString()
report.durationMs = Math.round(performance.now() - started)
if (json) console.log(JSON.stringify(report))
else if (report.passed) console.log('PASS two DSH workers: ' + report.checks.join(', '))
else console.error('FAIL worker isolation during ' + stage + '. Check Docker and the local SDK image.')
