import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { debugCommand, startAppDebugger } from '../dist/tooling/debug.js'

const source = (version) => `export default {
  session: 'reload-session',
  query: 'reload-query',
  app: {
    async *stream(session, input) {
      yield { type: 'text.delta', text: ${JSON.stringify(version)} + ':' + session + ':' + input }
      yield { type: 'run.finish', result: { text: ${JSON.stringify(version)} + ':' + session + ':' + input } }
    },
  },
}
`

function target(version) {
  return {
    session: 'reload-session',
    query: 'reload-query',
    app: {
      async *stream(session, input) {
        yield { type: 'text.delta', text: version + ':' + session + ':' + input }
        yield { type: 'run.finish', result: { text: version + ':' + session + ':' + input } }
      },
    },
  }
}

async function tokenOf(origin) {
  const response = await fetch(origin + '/')
  assert.equal(response.status, 200)
  const html = await response.text()
  const token = html.match(/\("([0-9a-f]{64})"\)/)?.[1]
  assert.ok(token, 'debug page must embed the debug key')
  return { token, html }
}

async function ask(origin, token, input = 'hello') {
  const response = await fetch(origin + '/run', {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      'x-debug-key': token,
    },
    body: JSON.stringify({ input }),
  })
  assert.equal(response.status, 200)
  const lines = (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
  const finished = lines.find((line) => line.event.type === 'run.finish')
  assert.ok(finished, 'expected run.finish event')
  return finished.event.result.text
}

async function waitFor(check, timeoutMs = 4000) {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time')
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25))
  }
}

function captureStderr(t) {
  const lines = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk, ...rest) => {
    lines.push(String(chunk))
    return original(chunk, ...rest)
  })
  t.after(() => {
    process.stderr.write = original
  })
  return lines
}

async function withFile(t, content) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dev-reload-'))
  const file = join(root, 'debug.mjs')
  await writeFile(file, content)
  t.after(() => rm(root, { recursive: true, force: true }))
  return file
}

test('debugCommand hot-reloads the entry module while keeping origin, token and page stable', async (t) => {
  const file = await withFile(t, source('v1'))
  const stderr = captureStderr(t)
  const handle = await debugCommand([file, '--port', '0'])
  t.after(() => handle.close())
  assert.equal(handle.mode, 'local-module')
  assert.match(handle.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(typeof handle.close, 'function')
  const { token, html } = await tokenOf(handle.origin)
  assert.match(html, /本地模块/)
  assert.equal(await ask(handle.origin, token), 'v1:reload-session:hello')

  await writeFile(file, source('v2'))
  await waitFor(async () => (await ask(handle.origin, token)) === 'v2:reload-session:hello')
  assert.equal((await tokenOf(handle.origin)).token, token, 'debug key must stay stable')
  await waitFor(() => stderr.some((line) => /\[dsh-app dev\] reloaded /.test(line)))

  // A broken edit keeps the previous working target and warns without crashing the server.
  const warnings = stderr.length
  await writeFile(file, 'export default { broken(\n')
  await waitFor(() => stderr.slice(warnings).some((line) => /reload failed; keeping previous target/.test(line)))
  assert.equal(await ask(handle.origin, token), 'v2:reload-session:hello')

  // A module without a valid default target is rejected the same way.
  const invalidDefault = stderr.length
  await writeFile(file, 'export const notATarget = 1\n')
  await waitFor(() => stderr.slice(invalidDefault).some((line) => /reload failed/.test(line)))
  assert.equal(await ask(handle.origin, token), 'v2:reload-session:hello')

  // Editors that save via a temporary file and rename are picked up as well.
  const temporary = file + '.tmp'
  await writeFile(temporary, source('v3'))
  await rename(temporary, file)
  await waitFor(async () => (await ask(handle.origin, token)) === 'v3:reload-session:hello')

  // Closing stops the watcher: later edits do not reload or warn.
  await handle.close()
  const afterClose = stderr.length
  await writeFile(file, source('v4'))
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 350))
  assert.equal(stderr.length, afterClose, 'no reload after close')
  await handle.close()
  await assert.rejects(fetch(handle.origin + '/'))
})

test('startAppDebugger keeps fixed targets, accepts a provider, and validates targets', async (t) => {
  const fixedHandle = await startAppDebugger(target('fixed'), 0)
  t.after(() => fixedHandle.close())
  const fixedPage = await tokenOf(fixedHandle.origin)
  assert.match(fixedPage.html, /本地模块/)
  assert.equal(await ask(fixedHandle.origin, fixedPage.token), 'fixed:reload-session:hello')
  await fixedHandle.close()

  let current = target('one')
  const handle = await startAppDebugger(() => current, 0)
  t.after(() => handle.close())
  const { token } = await tokenOf(handle.origin)
  assert.equal(await ask(handle.origin, token), 'one:reload-session:hello')
  current = target('two')
  assert.equal(await ask(handle.origin, token), 'two:reload-session:hello')
  current = { app: { stream: 'not-a-function' }, session: 'reload-session' }
  const rejected = await fetch(handle.origin + '/run', {
    method: 'POST',
    headers: { origin: handle.origin, 'content-type': 'application/json', 'x-debug-key': token },
    body: JSON.stringify({ input: 'hello' }),
  })
  assert.equal(rejected.status, 400)
  current = target('three')
  assert.equal(await ask(handle.origin, token), 'three:reload-session:hello')

  await assert.rejects(startAppDebugger({ app: {}, session: 'x' }), { code: 'INVALID_INPUT' })
  await assert.rejects(startAppDebugger(() => ({ app: {}, session: 'x' })), { code: 'INVALID_INPUT' })
  await assert.rejects(startAppDebugger(target('x'), 70000), { code: 'INVALID_INPUT' })
})

test('debugCommand offline mode is unchanged, starts no watcher, and closes cleanly', async (t) => {
  const handle = await debugCommand(['--port', '0'])
  t.after(() => handle.close())
  assert.equal(handle.mode, 'offline')
  assert.equal(typeof handle.close, 'function')
  const { token, html } = await tokenOf(handle.origin)
  assert.match(html, /离线示例/)
  assert.match(await ask(handle.origin, token, '订单 A41 还能退货吗？'), /4 天/)
  await handle.close()
  await assert.rejects(fetch(handle.origin + '/'))
})

test('CLI dev keeps JSON on stdout, sends reload notices to stderr, and exits on SIGINT', async (t) => {
  const file = await withFile(t, source('cli-v1'))
  const child = spawn(process.execPath, [resolve('dist/cli.js'), 'dev', file, '--port', '0', '--json'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, USE_DEEPSEEK: '0' },
  })
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const started = await waitFor(() => {
    const newline = stdout.indexOf('\n')
    return newline === -1 ? undefined : JSON.parse(stdout.slice(0, newline))
  }, 10000)
  assert.equal(started.ok, true)
  assert.equal(started.mode, 'local-module')
  assert.match(started.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(typeof started.close, 'undefined', 'functions are omitted from the CLI JSON')
  const { token } = await tokenOf(started.origin)
  assert.equal(await ask(started.origin, token), 'cli-v1:reload-session:hello')
  await writeFile(file, source('cli-v2'))
  await waitFor(async () => (await ask(started.origin, token)) === 'cli-v2:reload-session:hello')
  await waitFor(() => /\[dsh-app dev\] reloaded /.test(stderr))
  await writeFile(file, 'export default { syntax error')
  await waitFor(() => /reload failed; keeping previous target/.test(stderr))
  assert.equal(await ask(started.origin, token), 'cli-v2:reload-session:hello')
  assert.equal(stdout.trim().split('\n').length, 1, 'stdout must stay a single JSON line')
  child.removeAllListeners('exit')
  const exited = new Promise((resolvePromise) => child.once('exit', (code, signal) => resolvePromise({ code, signal })))
  child.kill('SIGINT')
  const result = await Promise.race([
    exited,
    new Promise((resolvePromise) => setTimeout(() => resolvePromise('timeout'), 5000)),
  ])
  assert.notEqual(result, 'timeout', 'CLI dev must exit on SIGINT')
  assert.equal(stdout.trim().split('\n').length, 1, 'stdout must stay a single JSON line')
})

function closableSource(version, { failClose = false } = {}) {
  return `export default {
  session: 'reload-session',
  query: 'reload-query',
  app: {
    async *stream(session, input) {
      yield { type: 'run.finish', result: { text: ${JSON.stringify(version)} + ':' + session + ':' + input } }
    },
    close() {
      globalThis.__dshDevCloses = (globalThis.__dshDevCloses ?? 0) + 1
      ${failClose ? "return Promise.reject(new Error('close failed'))" : 'return Promise.resolve()'}
    },
  },
}
`
}

test('hot reload closes the previous target app and handle.close closes the current one', async (t) => {
  globalThis.__dshDevCloses = 0
  t.after(() => { delete globalThis.__dshDevCloses })
  const file = await withFile(t, closableSource('v1'))
  captureStderr(t)
  const handle = await debugCommand([file, '--port', '0'])
  t.after(() => handle.close())
  const { token } = await tokenOf(handle.origin)
  assert.equal(await ask(handle.origin, token), 'v1:reload-session:hello')
  assert.equal(globalThis.__dshDevCloses, 0)

  await writeFile(file, closableSource('v2'))
  await waitFor(async () => (await ask(handle.origin, token)) === 'v2:reload-session:hello')
  await waitFor(() => globalThis.__dshDevCloses === 1)
  assert.equal(globalThis.__dshDevCloses, 1, 'a successful reload closes the previous target exactly once')
  // A request after the swap still runs on the new target.
  assert.equal(await ask(handle.origin, token), 'v2:reload-session:hello')
  await handle.close()
  assert.equal(globalThis.__dshDevCloses, 2, 'handle.close closes the current target exactly once')
  await handle.close()
  assert.equal(globalThis.__dshDevCloses, 2, 'handle.close is idempotent')
})

test('a rejecting target app.close never breaks reloads or teardown', async (t) => {
  globalThis.__dshDevCloses = 0
  t.after(() => { delete globalThis.__dshDevCloses })
  const file = await withFile(t, closableSource('v1', { failClose: true }))
  const stderr = captureStderr(t)
  const handle = await debugCommand([file, '--port', '0'])
  t.after(() => handle.close())
  const { token } = await tokenOf(handle.origin)
  assert.equal(await ask(handle.origin, token), 'v1:reload-session:hello')

  // The failing close of v1 is ignored: the swap and reload notice still happen.
  await writeFile(file, closableSource('v2', { failClose: true }))
  await waitFor(async () => (await ask(handle.origin, token)) === 'v2:reload-session:hello')
  await waitFor(() => globalThis.__dshDevCloses === 1)
  await waitFor(() => stderr.some((line) => /reloaded /.test(line)))
  assert.equal(await ask(handle.origin, token), 'v2:reload-session:hello')
  await handle.close()
  assert.equal(globalThis.__dshDevCloses, 2)
})

test('targets without close still reload, and startAppDebugger closes a fixed target once', async (t) => {
  // Existing behavior: a target without app.close reloads and tears down cleanly.
  const file = await withFile(t, source('v1'))
  captureStderr(t)
  const handle = await debugCommand([file, '--port', '0'])
  t.after(() => handle.close())
  const { token } = await tokenOf(handle.origin)
  assert.equal(await ask(handle.origin, token), 'v1:reload-session:hello')
  await writeFile(file, source('v2'))
  await waitFor(async () => (await ask(handle.origin, token)) === 'v2:reload-session:hello')
  await handle.close()

  // A fixed DebugTarget passed to startAppDebugger is closed best-effort on handle.close.
  let closes = 0
  const fixed = {
    session: 'fixed-session',
    app: {
      async *stream() {
        yield { type: 'run.finish', result: { text: 'fixed' } }
      },
      close() { closes += 1 },
    },
  }
  const debuggerHandle = await startAppDebugger(fixed)
  const { token: fixedToken } = await tokenOf(debuggerHandle.origin)
  assert.equal(await ask(debuggerHandle.origin, fixedToken), 'fixed')
  await debuggerHandle.close()
  await debuggerHandle.close()
  assert.equal(closes, 1)

  // A target may also expose `close` directly instead of on `app`.
  let directCloses = 0
  const direct = {
    session: 'direct-session',
    close() { directCloses += 1 },
    app: {
      async *stream() {
        yield { type: 'run.finish', result: { text: 'direct' } }
      },
    },
  }
  const directHandle = await startAppDebugger(direct)
  await directHandle.close()
  assert.equal(directCloses, 1)
})
