// Warm DSH plugin tool harness: one persistent DeepSeekHarness subprocess (and
// its loopback scripted-model endpoint) serves repeated plugin tool calls.
// Calls are serialized through a FIFO queue; a failed or aborted run tears the
// child down and the next call starts a fresh one.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '../contracts/errors.js'
import type { ModelRequest, Script } from '../contracts/model.js'
import type { Plugin } from '../contracts/plugin.js'
import {
  dshNotConfigured,
  isMissingDshDependency,
  loadDshSdkClient,
  loadDshTools,
  type DshHarness,
  type DshTools,
} from './dsh-adapter/index.js'
import { frames } from './script-frames.js'
import {
  PLUGIN_CALL_MODEL_LIMIT,
  PLUGIN_OUTPUT_LIMIT,
  PLUGIN_TIMEOUT_DEFAULT,
  PLUGIN_TIMEOUT_MAX,
  executedPluginTools,
  pluginScript,
  pluginToolName,
  preparePluginSelection,
  snapshotToolArgs,
  writePluginPatch,
  type PluginCallOptions,
  type PluginScriptState,
  type PluginToolInfo,
} from './plugin-worker-core.js'

export type { PluginCallOptions, PluginToolInfo } from './plugin-worker-core.js'

export interface PluginWorkerOptions {
  /** Declared plugins; cloned once at creation so later caller mutation is ignored. */
  plugins: readonly Plugin[]
  /** Default per-operation timeout in milliseconds (1..2_147_483_647; default 30_000). */
  timeoutMs?: number
  /** Aborting this signal closes the worker and aborts in-flight calls. */
  signal?: AbortSignal
}

export interface PluginWorker {
  /** Inspect the selected plugins' registered tool inventory (one scripted probe). */
  tools(options?: PluginCallOptions): Promise<PluginToolInfo[]>
  /** Invoke one declared plugin tool through the warm harness. */
  invoke(
    tool: string,
    args: Record<string, unknown>,
    options?: PluginCallOptions,
  ): Promise<{ tool: string; text: string }>
  /** Tear down the warm harness, endpoint and temporary root. Idempotent. */
  close(): Promise<void>
}

interface HarnessState {
  root: string
  server: Server
  runtime: DshHarness
  modelToken: string
  url: string
}

interface RunState {
  script?: Script
  turn: number
  state: PluginScriptState
  done: AbortController
  failure?: AppError
  modelCalls: number
  maxModelCalls: number
  modelToken: string
}

async function readJson(req: IncomingMessage, max: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new AppError('INVALID_INPUT')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

function validateTimeout(timeoutMs: number) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > PLUGIN_TIMEOUT_MAX)
    throw new AppError('INVALID_INPUT')
  return timeoutMs
}

/**
 * Create a warm plugin worker. The DSH subprocess starts lazily on the first
 * `tools()`/`invoke()` and stays alive across calls until `close()`. Calls are
 * serialized; concurrent callers wait in FIFO order. A failed, aborted or
 * timed-out run tears the harness down, and the next call starts a fresh one.
 */
export function createPluginWorker(options: PluginWorkerOptions): PluginWorker {
  if (!options || typeof options !== 'object') throw new AppError('INVALID_INPUT')
  const defaultTimeout = validateTimeout(options.timeoutMs ?? PLUGIN_TIMEOUT_DEFAULT)
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw new AppError('INVALID_INPUT')
  if (options.signal?.aborted) throw new AppError('ABORTED')
  const { plugins, expected } = preparePluginSelection(options.plugins)

  const lifecycle = new AbortController()
  let closed = false
  let harness: HarnessState | undefined
  let starting: Promise<HarnessState> | undefined
  let shutdown: Promise<void> | undefined
  let tearing: Promise<void> | undefined
  let current: RunState | undefined
  let chain: Promise<void> = Promise.resolve()

  const onAbort = () => {
    void close()
  }

  function teardown(): Promise<void> {
    if (tearing) return tearing
    const state = harness
    if (!state) return Promise.resolve()
    harness = undefined
    tearing = (async () => {
      try {
        // Reap the child first; a failed close must not leave the server or root.
        await state.runtime.close()
      } catch {
        // Fall through to endpoint and filesystem cleanup.
      }
      try {
        state.server.closeAllConnections()
        await new Promise<void>((resolve) => state.server.close(() => resolve()))
      } catch {
        // Server already closed.
      }
      try {
        await rm(state.root, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup of the private root.
      }
    })().finally(() => {
      tearing = undefined
    })
    return tearing
  }

  async function serveModel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ctx = current
    try {
      if (req.method !== 'POST' || req.url !== '/v1/messages')
        return void res.writeHead(404).end()
      if (!ctx || ctx.done.signal.aborted || ctx.failure) return void res.writeHead(404).end()
      if (req.headers['x-api-key'] !== ctx.modelToken) return void res.writeHead(403).end()
      // The tool receipt travels in the model request; allow enough room to
      // reject an oversized receipt with INVALID_OUTPUT below.
      const payload: ModelRequest = await readJson(req, 8 * 1024 * 1024)
      if (ctx.done.signal.aborted || ctx.failure) return void res.writeHead(400).end()
      ctx.modelCalls += 1
      if (ctx.modelCalls > ctx.maxModelCalls) throw new AppError('MODEL_LIMIT')
      const turn = ctx.turn
      ctx.turn += 1
      if (!ctx.script) throw new AppError('RUNTIME_FAILED')
      const reply = ctx.script(payload, turn)
      if (ctx.done.signal.aborted || ctx.failure) return void res.writeHead(400).end()
      res
        .writeHead(200, { 'content-type': 'text/event-stream' })
        .end(frames(reply, turn))
    } catch (error) {
      if (ctx) {
        ctx.failure ??= error instanceof AppError ? error : new AppError('RUNTIME_FAILED')
        ctx.done.abort()
      }
      if (!res.headersSent) res.writeHead(400).end()
      else res.destroy()
    }
  }

  async function ensureHarness(signal?: AbortSignal): Promise<HarnessState> {
    if (harness) return harness
    if (starting) return starting
    if (tearing) await tearing
    if (closed || lifecycle.signal.aborted || signal?.aborted) throw new AppError('ABORTED')
    const task = (async () => {
      let root: string | undefined
      let server: Server | undefined
      try {
        if (closed || lifecycle.signal.aborted || signal?.aborted) throw new AppError('ABORTED')
        root = await mkdtemp(join(tmpdir(), 'dsh-plugin-worker-'))
        const modelToken = randomUUID()
        server = createServer((req, res) => {
          void serveModel(req, res)
        })
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw new AppError('RUNTIME_FAILED')
        const url = 'http://127.0.0.1:' + addr.port
        const patch = await writePluginPatch(root, plugins)
        if (closed || lifecycle.signal.aborted || signal?.aborted) throw new AppError('ABORTED')
        const { DeepSeekHarness } = await loadDshSdkClient()
        if (closed || lifecycle.signal.aborted || signal?.aborted) throw new AppError('ABORTED')
        const runtime = new DeepSeekHarness({
          profile: 'sdk-minimal',
          patches: [patch],
          cwd: root,
          processCwd: root,
          dshHome: join(root, 'dsh'),
          provider: 'deepseek-official',
          model: 'deepseek-v4-flash',
          env: {
            HOME: root,
            PATH: process.env.PATH,
            TMPDIR: root,
            DSH_PRIMARY_RUNTIME: '',
            // Read the pinned native binding directly in workers with a noexec temporary mount.
            ...(process.env.NARB_DISABLE_NATIVE_CACHE === '1' && {
              NARB_DISABLE_NATIVE_CACHE: '1',
            }),
            DEEPSEEK_API_KEY: modelToken,
            DEEPSEEK_BASE_URL: url,
          },
          initializeTimeoutMs: 20_000,
          // Per-call deadlines are enforced by the worker; the wire request itself
          // must not time out earlier than a caller-selected timeout.
          requestTimeoutMs: PLUGIN_TIMEOUT_MAX,
        })
        const state: HarnessState = { root, server, runtime, modelToken, url }
        harness = state
        return state
      } catch (error) {
        if (server) {
          try {
            server.closeAllConnections()
            await new Promise<void>((resolve) => server!.close(() => resolve()))
          } catch {
            // Server already closed.
          }
        }
        if (root) await rm(root, { recursive: true, force: true }).catch(() => {})
        if (closed || lifecycle.signal.aborted || signal?.aborted) throw new AppError('ABORTED')
        if (isMissingDshDependency(error)) throw dshNotConfigured()
        throw error instanceof AppError ? error : new AppError('RUNTIME_FAILED')
      }
    })()
    starting = task
    try {
      return await task
    } finally {
      if (starting === task) starting = undefined
    }
  }

  async function runOnHarness(
    call: { tool: string; args: Record<string, unknown> } | undefined,
    timeoutMs: number,
    caller: AbortSignal | undefined,
    dshTools: DshTools,
  ): Promise<{ tools: PluginToolInfo[]; text?: string }> {
    const state: PluginScriptState = {}
    const script = pluginScript(plugins, expected, call, dshTools, state)
    const ctx: RunState = {
      script,
      turn: 0,
      state,
      done: new AbortController(),
      modelCalls: 0,
      maxModelCalls: call ? PLUGIN_CALL_MODEL_LIMIT : 1,
      modelToken: '',
    }
    const deadline = AbortSignal.timeout(timeoutMs)
    const signal = AbortSignal.any(
      caller
        ? [lifecycle.signal, ctx.done.signal, deadline, caller]
        : [lifecycle.signal, ctx.done.signal, deadline],
    )
    if (signal.aborted) throw new AppError('ABORTED')
    let failed = false
    try {
      const active = await ensureHarness(signal)
      ctx.modelToken = active.modelToken
      current = ctx
      let rejectAbort: (error: AppError) => void = () => {}
      const aborted = new Promise<never>((_, reject) => {
        rejectAbort = reject
      })
      const onAbort = () => {
        rejectAbort(ctx.failure ?? new AppError('ABORTED'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        if (signal.aborted) throw ctx.failure ?? new AppError('ABORTED')
        const result = await Promise.race([
          active.runtime.run('Invoke selected plugin capability.'),
          aborted,
        ])
        if (ctx.failure) throw ctx.failure
        if (signal.aborted) throw new AppError('ABORTED')
        if (
          result.events.some(
            (event) => event.type === 'tool/result' && event.data.message.isError,
          )
        )
          throw new AppError('TOOL_FAILED')
        if (result.finishReason !== 'completed' || !result.finalResponse.trim())
          throw new AppError('RUNTIME_FAILED')
        if (state.tools === undefined) throw new AppError('RUNTIME_FAILED')
        if (call) {
          const executed = executedPluginTools(result)
          if (executed.length !== 1 || executed[0] !== call.tool)
            throw new AppError('MISSING_RECEIPT')
          if (state.text === undefined) throw new AppError('MISSING_RECEIPT')
          if (Buffer.byteLength(state.text) > PLUGIN_OUTPUT_LIMIT)
            throw new AppError('INVALID_OUTPUT', 'Plugin tool output exceeds 4 MiB')
        }
        return { tools: state.tools, ...(call ? { text: state.text } : {}) }
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    } catch (error) {
      failed = true
      if (ctx.failure) throw ctx.failure
      if (ctx.done.signal.aborted || signal.aborted) throw new AppError('ABORTED')
      if (isMissingDshDependency(error)) throw dshNotConfigured()
      throw error instanceof AppError ? error : new AppError('RUNTIME_FAILED')
    } finally {
      current = undefined
      // A failed, aborted or timed-out run leaves the child in an unknown state:
      // close it so the next call starts a fresh harness. Teardown continues in
      // the background so an abort rejects promptly; the next call waits for it.
      if (failed || ctx.failure || signal.aborted) void teardown()
    }
  }

  async function dispatch(
    call: { tool: string; args: Record<string, unknown> } | undefined,
    options: PluginCallOptions | undefined,
  ): Promise<{ tools: PluginToolInfo[]; text?: string }> {
    const timeoutMs = validateTimeout(options?.timeoutMs ?? defaultTimeout)
    if (options?.signal !== undefined && !(options.signal instanceof AbortSignal))
      throw new AppError('INVALID_INPUT')
    if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
      throw new AppError('ABORTED')
    const dshTools = loadDshTools()
    if (!call) {
      if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
        throw new AppError('ABORTED')
      return enqueue(() => {
        if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
          return Promise.reject(new AppError('ABORTED'))
        return runOnHarness(undefined, timeoutMs, options?.signal, dshTools)
      })
    }
    if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
      throw new AppError('ABORTED')
    return enqueue(() => {
      if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
        return Promise.reject(new AppError('ABORTED'))
      return runOnHarness(call, timeoutMs, options?.signal, dshTools)
    })
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(() => {
      if (closed || lifecycle.signal.aborted) throw new AppError('ABORTED')
      return task()
    })
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function tools(options: PluginCallOptions = {}): Promise<PluginToolInfo[]> {
    const result = await dispatch(undefined, options)
    const owner = new Map<string, string>()
    for (const plugin of plugins) for (const name of plugin.tools) owner.set(name, plugin.id)
    return result.tools.map((tool) => ({
      ...tool,
      plugin: owner.get(tool.name) ?? 'dsh-plugin',
    }))
  }

  async function invoke(
    tool: string,
    args: Record<string, unknown>,
    options: PluginCallOptions = {},
  ): Promise<{ tool: string; text: string }> {
    const name = pluginToolName(tool)
    validateTimeout(options?.timeoutMs ?? defaultTimeout)
    if (options?.signal !== undefined && !(options.signal instanceof AbortSignal))
      throw new AppError('INVALID_INPUT')
    if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
      throw new AppError('ABORTED')
    const dshTools = loadDshTools()
    const snapshot = snapshotToolArgs(args, dshTools)
    if (!expected.has(name)) throw new AppError('DENIED', 'Tool not declared by selected plugins')
    const result = await enqueue(() => {
      if (closed || lifecycle.signal.aborted || options?.signal?.aborted)
        return Promise.reject(new AppError('ABORTED'))
      return runOnHarness({ tool: name, args: snapshot }, validateTimeout(options?.timeoutMs ?? defaultTimeout), options?.signal, dshTools)
    })
    if (result.text === undefined) throw new AppError('MISSING_RECEIPT')
    return { tool: name, text: result.text }
  }

  function close(): Promise<void> {
    if (shutdown) return shutdown
    closed = true
    lifecycle.abort(new AppError('ABORTED'))
    options.signal?.removeEventListener('abort', onAbort)
    shutdown = (async () => {
      try {
        await chain
      } catch {
        // Every queued operation settles with its own error.
      }
      if (tearing) await tearing
      await teardown()
    })()
    return shutdown
  }

  options.signal?.addEventListener('abort', onAbort, { once: true })

  return { tools, invoke, close }
}
