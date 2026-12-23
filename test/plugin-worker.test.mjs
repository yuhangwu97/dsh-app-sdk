import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPluginWorker } from '../dist/runtime/plugin-worker.js'
import { callPluginTool } from '../dist/tooling/plugins/call.js'
import { calculator, clock } from '../examples/plugins.mjs'

const execute = promisify(execFile)
const expression = 'evaluate_expression'

const elapsed = async (fn) => {
  const started = performance.now()
  const result = await fn()
  return { result, ms: performance.now() - started }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-plugin-worker-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const record = join(dir, 'record.txt')
  const marker = join(dir, 'crash.marker')
  const source = join(dir, 'plugin.mjs')
  await writeFile(
    source,
    `
    import { defineTool } from ${JSON.stringify(import.meta.resolve('@deepseek-ai/dsh-tools'))}
    import { appendFile } from 'node:fs/promises'
    import { existsSync, writeFileSync } from 'node:fs'
    const record = ${JSON.stringify(record)}
    const marker = ${JSON.stringify(marker)}
    export const name = 'worker-fixture'
    export const inject = ['tools']
    export function apply(ctx) {
      const register = (name, description, execute) =>
        ctx.effect(() => ctx.tools.register(defineTool({
          name,
          description,
          parameters: { value: { type: 'string', required: true } },
          output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
          execute,
        })))
      register('slow_tool', 'Slow tool', async ({ value }) => {
        await appendFile(record, 'start ' + value + '\\n')
        await new Promise((resolve) => setTimeout(resolve, 150))
        await appendFile(record, 'end ' + value + '\\n')
        return 'slow ' + value
      })
      register('quick_tool', 'Quick tool', async ({ value }) => 'quick ' + value)
      register('wait_tool', 'Wait tool', async ({ value }) => {
        await appendFile(record, 'wait ' + value + '\\n')
        await new Promise((resolve) => setTimeout(resolve, 1200))
        return 'waited ' + value
      })
      register('crash_tool', 'Crash once', async ({ value }) => {
        if (!existsSync(marker)) {
          writeFileSync(marker, '1')
          process.exit(1)
        }
        return 'recovered ' + value
      })
      register('huge_tool', 'Huge output', async () => 'x'.repeat(4 * 1024 * 1024 + 10))
      register('small_tool', 'Small output', async ({ value }) => 'small ' + value)
    }
  `,
  )
  return {
    plugins: [
      {
        id: 'worker-fixture',
        entry: pathToFileURL(source).href,
        tools: ['slow_tool', 'quick_tool', 'wait_tool', 'crash_tool', 'huge_tool', 'small_tool'],
      },
    ],
    record,
    marker,
  }
}

test('warm worker serves repeated sequential invocations with receipts and lower warm latency', async (t) => {
  const worker = createPluginWorker({ plugins: [calculator, clock] })
  t.after(() => worker.close())

  const cold = await elapsed(() => worker.invoke(expression, { expression: '17*23' }))
  assert.deepEqual(cold.result, { tool: expression, text: '17*23 = 391' })
  const warm = await elapsed(() => worker.invoke(expression, { expression: '7-3' }))
  assert.deepEqual(warm.result, { tool: expression, text: '7-3 = 4' })
  const warmAgain = await elapsed(() => worker.invoke(expression, { expression: '2^10' }))
  assert.deepEqual(warmAgain.result, { tool: expression, text: '2^10 = 1024' })

  const tools = await worker.tools()
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [...calculator.tools].sort(),
  )
  for (const tool of tools) {
    assert.equal(tool.plugin, 'calculator')
    assert.ok(tool.description)
    assert.equal(tool.inputSchema.type, 'object')
  }

  const baseline = await elapsed(() => callPluginTool([calculator], expression, { expression: '9+1' }))
  assert.deepEqual(baseline.result, { tool: expression, text: '9+1 = 10' })
  console.log(
    `[plugin-worker] baseline callPluginTool=${Math.round(baseline.ms)}ms cold=${Math.round(cold.ms)}ms warm=${Math.round(warm.ms)}ms warm2=${Math.round(warmAgain.ms)}ms`,
  )
  // The first invocation pays harness startup; later calls reuse the child.
  assert.ok(warm.ms < cold.ms, `warm ${Math.round(warm.ms)}ms must beat cold ${Math.round(cold.ms)}ms`)
  assert.ok(warm.ms < 750, `warm call ${Math.round(warm.ms)}ms should stay well below a cold start`)
  assert.ok(warmAgain.ms < 750)
})

test('concurrent invocations queue in FIFO order on one warm harness', async (t) => {
  const { plugins, record } = await fixture(t)
  const worker = createPluginWorker({ plugins })
  t.after(() => worker.close())

  const [first, second] = await Promise.all([
    worker.invoke('slow_tool', { value: 'a' }),
    worker.invoke('slow_tool', { value: 'b' }),
  ])
  assert.deepEqual(first, { tool: 'slow_tool', text: 'slow a' })
  assert.deepEqual(second, { tool: 'slow_tool', text: 'slow b' })
  assert.equal(
    await readFile(record, 'utf8'),
    'start a\nend a\nstart b\nend b\n',
    'the slow tool must never execute concurrently on one harness',
  )
})

test('declared tools, matching inventories, and context markers fail closed', async (t) => {
  const worker = createPluginWorker({ plugins: [calculator] })
  t.after(() => worker.close())
  await assert.rejects(worker.invoke('bash', {}), { code: 'DENIED' })

  const partial = createPluginWorker({ plugins: [{ ...calculator, tools: [expression] }] })
  t.after(() => partial.close())
  await assert.rejects(partial.tools(), { code: 'UNEXPECTED_TOOL' })

  const missing = createPluginWorker({
    plugins: [{ ...calculator, tools: [...calculator.tools, 'missing'] }],
  })
  t.after(() => missing.close())
  await assert.rejects(missing.tools(), { code: 'PLUGIN_CAPABILITY_MISSING' })

  const marker = createPluginWorker({ plugins: [{ ...clock, contextIncludes: 'missing-marker' }] })
  t.after(() => marker.close())
  await assert.rejects(marker.tools(), { code: 'PLUGIN_CAPABILITY_MISSING' })

  assert.throws(() => createPluginWorker({ plugins: [calculator, calculator] }), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => createPluginWorker({ plugins: [calculator], timeoutMs: 0 }), {
    code: 'INVALID_INPUT',
  })
})

test('malformed and oversized arguments fail before any plugin entry is loaded', async () => {
  const bad = { id: 'missing-entry', entry: 'file:///not-loaded.mjs', tools: [expression] }
  const worker = createPluginWorker({ plugins: [bad] })
  await assert.rejects(worker.invoke('bash', {}), { code: 'DENIED' })
  const cyclic = {}
  cyclic.self = cyclic
  for (const args of [
    null,
    [],
    { x: 42n },
    { x: NaN },
    { x: new Date() },
    { x: undefined },
    { expression: '数'.repeat(22000) },
    cyclic,
  ]) {
    await assert.rejects(worker.invoke(expression, args), { code: 'INVALID_INPUT' })
  }
  for (const timeoutMs of [0, 1.5, Infinity, 2 ** 31])
    await assert.rejects(worker.invoke(expression, { expression: '1+1' }, { timeoutMs }), {
      code: 'INVALID_INPUT',
    })
  await assert.rejects(worker.invoke(expression, { expression: '1+1' }, { signal: AbortSignal.abort() }), {
    code: 'ABORTED',
  })
  // A declared tool with an unreachable entry starts the patch and fails closed.
  await assert.rejects(worker.invoke(expression, { expression: '1+1' }), {
    code: 'PLUGIN_CAPABILITY_MISSING',
  })
  await worker.close()
})

test('schema-invalid arguments reject INVALID_INPUT and the next call starts a fresh harness', async (t) => {
  const worker = createPluginWorker({ plugins: [calculator] })
  t.after(() => worker.close())
  await assert.rejects(worker.invoke(expression, { expression: 5 }), { code: 'INVALID_INPUT' })
  assert.deepEqual(await worker.invoke(expression, { expression: '1+1' }), {
    tool: expression,
    text: '1+1 = 2',
  })
})

test('oversized tool output is rejected and the worker recovers on the next call', async (t) => {
  const { plugins } = await fixture(t)
  const worker = createPluginWorker({ plugins })
  t.after(() => worker.close())
  await assert.rejects(worker.invoke('huge_tool', { value: 'x' }), { code: 'INVALID_OUTPUT' })
  assert.deepEqual(await worker.invoke('small_tool', { value: 'ok' }), {
    tool: 'small_tool',
    text: 'small ok',
  })
})

test('aborted and timed-out calls reject ABORTED, tear down the child, and recover', async (t) => {
  const { plugins, record } = await fixture(t)
  const worker = createPluginWorker({ plugins })
  t.after(() => worker.close())

  // A queued call that is aborted before its turn never runs.
  const controller = new AbortController()
  const first = worker.invoke('slow_tool', { value: 'first' })
  const second = worker.invoke('quick_tool', { value: 'queued' }, { signal: controller.signal })
  controller.abort()
  await assert.rejects(second, { code: 'ABORTED' })
  assert.deepEqual(await first, { tool: 'slow_tool', text: 'slow first' })
  assert.equal(await readFile(record, 'utf8'), 'start first\nend first\n')

  // An in-flight external abort stops waiting and kills the harness.
  const abort = new AbortController()
  const pending = worker.invoke('wait_tool', { value: 'abort' }, { signal: abort.signal })
  const rejection = assert.rejects(pending, { code: 'ABORTED' })
  await new Promise((resolve) => setTimeout(resolve, 150))
  const abortedAt = performance.now()
  abort.abort()
  await rejection
  assert.ok(performance.now() - abortedAt < 700, 'abort must not wait for the 1.2s tool')
  // The aborted harness was torn down; the next call starts a fresh one.
  assert.deepEqual(await worker.invoke('quick_tool', { value: 'after-abort' }), {
    tool: 'quick_tool',
    text: 'quick after-abort',
  })

  // The per-call timeout maps to ABORTED and recovers the same way.
  await assert.rejects(worker.invoke('wait_tool', { value: 'timeout' }, { timeoutMs: 100 }), {
    code: 'ABORTED',
  })
  assert.deepEqual(await worker.invoke('small_tool', { value: 'after-timeout' }), {
    tool: 'small_tool',
    text: 'small after-timeout',
  })
})

test('close is idempotent, aborts in-flight work, and prevents later calls', async (t) => {
  const { plugins } = await fixture(t)
  const worker = createPluginWorker({ plugins })
  t.after(() => worker.close())
  assert.deepEqual(await worker.invoke('quick_tool', { value: 'warm' }), {
    tool: 'quick_tool',
    text: 'quick warm',
  })
  const pending = worker.invoke('wait_tool', { value: 'closing' })
  const rejection = assert.rejects(pending, { code: 'ABORTED' })
  await new Promise((resolve) => setTimeout(resolve, 150))
  await worker.close()
  await rejection
  await worker.close()
  await assert.rejects(worker.invoke('quick_tool', { value: 'closed' }), { code: 'ABORTED' })
  await assert.rejects(worker.tools(), { code: 'ABORTED' })
})

test('a crashed harness fails once and the next call starts a fresh harness', async (t) => {
  const { plugins, marker } = await fixture(t)
  const worker = createPluginWorker({ plugins })
  t.after(() => worker.close())
  await assert.rejects(worker.invoke('crash_tool', { value: 'boom' }), { code: 'RUNTIME_FAILED' })
  assert.equal(await readFile(marker, 'utf8'), '1')
  assert.deepEqual(await worker.invoke('crash_tool', { value: 'again' }), {
    tool: 'crash_tool',
    text: 'recovered again',
  })
})

test('a worker-level abort signal closes the worker', async (t) => {
  const { plugins } = await fixture(t)
  assert.throws(() => createPluginWorker({ plugins, signal: AbortSignal.abort() }), {
    code: 'ABORTED',
  })
  const controller = new AbortController()
  const worker = createPluginWorker({ plugins, signal: controller.signal })
  t.after(() => worker.close())
  assert.deepEqual(await worker.invoke('quick_tool', { value: 'before' }), {
    tool: 'quick_tool',
    text: 'quick before',
  })
  controller.abort()
  await assert.rejects(worker.invoke('quick_tool', { value: 'after' }), { code: 'ABORTED' })
  await worker.close()
})

test('closing a warm worker reaps the child process and lets Node exit', async () => {
  const workerUrl = pathToFileURL(resolve('dist/runtime/plugin-worker.js')).href
  const pluginsUrl = pathToFileURL(resolve('examples/plugins.mjs')).href
  const script = `
    const { createPluginWorker } = await import(${JSON.stringify(workerUrl)})
    const { calculator } = await import(${JSON.stringify(pluginsUrl)})
    const worker = createPluginWorker({ plugins: [calculator] })
    const result = await worker.invoke('evaluate_expression', { expression: '17*23' })
    await worker.close()
    console.log(JSON.stringify(result))
  `
  const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', script], {
    cwd: resolve('.'),
    timeout: 30000,
  })
  assert.deepEqual(JSON.parse(stdout.trim()), { tool: expression, text: '17*23 = 391' })
})
