// Run two independent DSH workers using the same read-only image and no external network.
import { randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const image = 'dsh-app-gateway:local'
const command = await readFile(
  new URL('../test/integration/isolated-worker.mjs', import.meta.url),
  'utf8',
)
const key = () => randomBytes(24).toString('hex')
const jobs = ['alpha', 'beta'].map((tenant) => ({
  tenant,
  reader: key(),
  editor: key(),
  marker: key(),
}))
async function run(job, other) {
  const name = 'dsh-check-' + randomUUID()
  try {
    const output = await new Promise((resolve, reject) => {
      const child = execFile(
        'docker',
        [
          'run',
          '--rm',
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
          image,
          'node',
          '--input-type=module',
          '-e',
          command,
        ],
        { timeout: 120000 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      )
      child.stdin.on('error', reject)
      child.stdin.end(JSON.stringify({ ...job, foreign: other.editor }))
    })
    const result = JSON.parse(output)
    assert.equal(result.marker, job.marker)
    return result
  } finally {
    // Only target our randomly named worker if it survived a failed invocation.
    await promisify(execFile)('docker', ['rm', '-f', name]).catch(() => {})
  }
}
const results = await Promise.allSettled(jobs.map((job, i) => run(job, jobs[1 - i])))
for (const result of results) if (result.status === 'rejected') throw result.reason
const [a, b] = results.map((r) => r.value)
for (const ns of ['pid', 'net', 'mnt']) assert.notEqual(a[ns], b[ns])
assert.notEqual(a.marker, b.marker)
console.log(
  'PASS two DSH workers, distinct PID/network/mount namespaces, read-only root, no external interfaces, role checks, scoped writes and cited answers',
)
