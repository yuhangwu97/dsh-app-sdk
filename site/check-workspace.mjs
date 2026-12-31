// Smoke test the freshly extracted, lockfile-installed Studio workspace.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

const cwd = process.argv[2]
async function start(args, find) {
  const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const exit = once(child, 'exit')
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout })
  const timer = setTimeout(() => child.kill(), 20000)
  try {
    for await (const line of lines) {
      const matched = find(line)
      if (matched) return { child, exit, matched }
    }
    throw Error('Studio did not report a listening endpoint')
  } catch (error) {
    child.kill()
    await exit
    throw error
  } finally {
    clearTimeout(timer)
    lines.close()
    child.stdout.resume()
  }
}
async function stop(instance) {
  instance.child.kill()
  await instance.exit
}
const wizard = await start(['configure/server.mjs'], line => /^(http:\/\/127\.0\.0\.1:\d+)\/#([a-f0-9]{64})$/.exec(line))
try {
  const [, origin, token] = wizard.matched
  const response = await fetch(origin + '/api/info', { method: 'POST', signal: AbortSignal.timeout(4000),
    headers: { authorization: 'Bearer ' + token, origin, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).fresh, true)
} finally { await stop(wizard) }

const demo = await start([join('node_modules', '@yuhangwu97', 'dsh-app-sdk', 'dist', 'cli.js'),
  'console', '--studio', '--port', '0', '--app-port', '0'], line => /http:\/\/127\.0\.0\.1:\d+/.exec(line))
try {
  const response = await fetch(demo.matched[0] + '/api/info', { signal: AbortSignal.timeout(4000) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).demo, true)
} finally { await stop(demo) }
console.log('Locked workspace: Studio configuration wizard and demo started')
