import type { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile, access, mkdir, symlink, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { AppError } from '../contracts/errors.js'
import type { Context } from '../contracts/principal.js'
import type { RunStatus } from '../contracts/trace.js'
import { dshNotConfigured, isMissingDshDependency } from './dsh-dependencies.js'
import { eventWriter, publicTextStream } from './events.js'
import { bindQuestions } from './questions.js'
import { frames } from './script-frames.js'
import { modelTarget, openAiAdapter } from './model.js'
import type { RuntimeOptions, RuntimeResult } from './run-types.js'
import type { traceRun } from './trace.js'
import { summarizeUsage } from './usage.js'

export type { RuntimeOptions } from './run-types.js'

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

async function patchFile(
  root: string,
  opts: RuntimeOptions,
  url: string,
  target?: ReturnType<typeof modelTarget>,
  interactive = false,
) {
  const path = join(root, 'service.patch.yml')
  const tools = opts.tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }))
  const insert = []
  if (target?.openAI) {
    insert.push(
      openAiAdapter(target.name, url, {
        contextWindow: target.contextWindow,
        maxTokens: target.maxTokens,
      }),
    )
  }
  if (interactive) {
    // sdk-minimal omits both the service and the tool. Resolve only the versions
    // distributed by this Harness, independent of the caller's cwd and plugins.
    const client = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-sdk-client/package.json')
    const harness = createRequire(createRequire(client).resolve('@deepseek-ai/dsh/package.json'))
    const tool = harness.resolve('@deepseek-ai/dsh-tool-ask-user')
    insert.push(
      { id: 'user-questions', name: createRequire(tool).resolve('@deepseek-ai/dsh-user-questions') },
      { id: 'tool-ask-user', name: tool },
    )
  }
  if (tools.length)
    insert.push({
      id: 'business-tools',
      name: fileURLToPath(new URL('./bridge.js', import.meta.url)),
      config: { tools },
    })
  const bundles: Record<string, string> = Object.create(null)
  const profile = join(root, 'dsh', 'profiles', 'sdk-minimal')
  for (const p of opts.plugins) {
    try {
      const name = fileURLToPath(p.entry)
      await access(name)
      if (p.bundle) {
        const pkg = p.bundle.package
        if (
          !/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(pkg) ||
          Object.hasOwn(bundles, pkg) ||
          pkg === '@deepseek-ai/dsh-sdk-minimal' ||
          p.config
        )
          throw Error()
        const link = join(profile, 'node_modules', pkg)
        await mkdir(dirname(link), { recursive: true })
        await symlink(name, link, 'junction')
        const { resolveBundleDir } = await import('@deepseek-ai/dsh-app-boot')
        const client = createRequire(import.meta.url).resolve(
          '@deepseek-ai/dsh-sdk-client/package.json',
        )
        const anchor = createRequire(client).resolve('@deepseek-ai/dsh/package.json')
        const actual = resolveBundleDir('dsh', pkg, anchor, profile)
        if ((await realpath(actual)) !== (await realpath(name))) {
          // DSH checks its own installation first. A different copy may
          // exist there. Mount only an unambiguous self-insert by absolute
          // path in that case, or fail rather than executing the other copy.
          const { resolveSource } = await import('./plugin-source.js')
          const resolved = await resolveSource(name, { id: p.id, version: p.bundle.version })
          insert.push({
            id: p.id,
            name: fileURLToPath(resolved.plugin.entry),
            config: resolved.plugin.config ?? {},
          })
          continue
        }
        bundles[pkg] = p.bundle.version
      } else insert.push({ id: p.id, name, config: p.config ?? {} })
    } catch (error) {
      if (isMissingDshDependency(error)) throw error
      throw new AppError(
        'PLUGIN_CAPABILITY_MISSING',
        p.id + ' · check entry URL and package version',
      )
    }
  }
  // Let DSH resolve its own entry names, multi-file overlays and service graph.
  // User-selected bundles load below the host's final restrictions.
  if (Object.keys(bundles).length) {
    await writeFile(
      join(profile, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-sdk-minimal',
        private: true,
        dependencies: bundles,
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal', ...Object.keys(bundles)] } },
      }),
      { mode: 0o600 },
    )
  }
  const patch: unknown[] = [
    'persistent-bash',
    'persistent-pwsh',
    'tool-fs',
    'tool-working-directory',
  ].map((id) => ({ id, disabled: true }))
  if (insert.length) patch.push({ insert })
  await writeFile(path, JSON.stringify(patch), { mode: 0o600 })
  return path
}

/** Validate the actual request, including the first turn of a scoped run. */
export function checkToolInventory(
  allowed: ReadonlySet<string>,
  names: readonly string[],
  requireAll: boolean,
) {
  const seen = new Set<string>()
  for (const name of names) {
    if (!allowed.has(name) || seen.has(name)) throw new AppError('UNEXPECTED_TOOL')
    seen.add(name)
  }
  if (requireAll) {
    for (const name of allowed)
      if (!seen.has(name)) throw new AppError('PLUGIN_CAPABILITY_MISSING', name)
  }
}

export async function runOnce(
  opts: RuntimeOptions,
  prompt: string,
  context: Context,
  probe = false,
  trace?: ReturnType<typeof traceRun>,
): Promise<RuntimeResult> {
  const { model } = opts
  if ('protocol' in model && model.protocol === 'host') {
    throw new AppError('INVALID_INPUT', 'Use the host runtime for a host model')
  }
  const script = 'script' in model ? model.script : undefined
  const target = modelTarget(model)
  if (!script && !target?.openAI && (!('apiKey' in model) || !model.apiKey?.trim()))
    throw new AppError('NOT_CONFIGURED')
  const modelToken = randomUUID()
  let modelCalls = 0
  const token = randomUUID()
  const done = new AbortController()
  const deadline = AbortSignal.timeout(opts.timeoutMs)
  const signal = AbortSignal.any([context.signal, deadline, done.signal])
  const emit = !probe && opts.onEvent ? eventWriter(opts.onEvent, signal) : undefined
  const questions = probe ? undefined : bindQuestions(signal, opts.checkAccess)
  const canPreview = !questions?.onUserQuestion && emit && opts.publicText === true && !opts.plugins.length && !opts.tools.length
  let preview = ''
  async function deliver(text: string) {
    signal.throwIfAborted()
    if (preview.length + text.length > 4 * 1024 * 1024) throw new AppError('INVALID_OUTPUT')
    await opts.checkAccess?.()
    await emit!({ type: 'text.delta', text })
    preview += text
  }
  const allowedTools = new Set([
    ...opts.tools.map((t) => t.name),
    ...opts.plugins.flatMap((p) => p.tools),
  ])
  if (questions?.onUserQuestion) {
    if (allowedTools.has('ask_user_question') || opts.plugins.some(p => ['tool-ask-user', 'user-questions'].includes(p.id)))
      throw new AppError('INVALID_INPUT', 'Reserved question tool')
    allowedTools.add('ask_user_question')
  }
  const receipts: string[] = []
  let failure: AppError | undefined
  let step = 0
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || signal.aborted || failure) return res.writeHead(404).end()
    let finish: ((status: RunStatus) => void) | undefined
    try {
      if (req.url === (target?.path ?? '/v1/messages')) {
        const allowed = target?.openAI
          ? req.headers.authorization === 'Bearer ' + modelToken
          : req.headers['x-api-key'] === modelToken
        if (!allowed) return res.writeHead(403).end()
        const payload = await readJson(req, 4_000_000)
        if (!probe) {
          await opts.checkAccess?.()
          const names: string[] = []
          for (const tool of payload.tools ?? [])
            names.push(target?.openAI ? tool?.function?.name : tool?.name)
          checkToolInventory(allowedTools, names, modelCalls === 0 && !opts.plugins.length)
        }
        signal.throwIfAborted()
        // A retry cannot retract a prefix that has already reached the caller.
        if (preview) throw new AppError('INVALID_OUTPUT')
        if (++modelCalls > opts.maxModelCalls) throw new AppError('MODEL_LIMIT')
        if (target && !('script' in model)) {
          if (payload.model !== target.name) throw new AppError('DENIED')
          const headers: Record<string, string> = {
            'content-type': 'application/json',
            accept: 'text/event-stream',
          }
          if (target.openAI) {
            if (model.apiKey) headers.authorization = 'Bearer ' + model.apiKey
          } else {
            headers['x-api-key'] = model.apiKey!
            headers['anthropic-version'] = '2023-06-01'
            const beta = req.headers['anthropic-beta']
            if (typeof beta === 'string') headers['anthropic-beta'] = beta
          }
          if (opts.maxTokens) payload.max_tokens = opts.maxTokens
          finish = trace?.begin()
          const upstream = await fetch(target.url, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            redirect: 'error',
            signal,
          }).catch(() => {
            throw new AppError('MODEL_UNAVAILABLE')
          })
          if (!upstream.ok || !upstream.body) {
            await upstream.body?.cancel()
            throw new AppError('MODEL_UNAVAILABLE', 'HTTP ' + upstream.status)
          }
          const contentType = upstream.headers.get('content-type') ?? 'text/event-stream'
          res.writeHead(200, { 'content-type': contentType })
          const body = Readable.fromWeb(upstream.body as WebReadableStream)
          if (canPreview && contentType.split(';')[0].trim().toLowerCase() === 'text/event-stream') {
            await pipeline(body, publicTextStream(target.openAI, deliver), res, { signal })
          } else await pipeline(body, res, { signal })
          finish?.('succeeded')
          return
        }
        if (!script) throw new AppError('NOT_CONFIGURED')
        finish = trace?.begin()
        const reply = script(payload, step)
        if (canPreview && typeof reply === 'string' && reply) await deliver(reply)
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(frames(reply, step++))
        finish?.('succeeded')
        return
      }
      if (req.url !== '/invoke' || req.headers.authorization !== 'Bearer ' + token || probe) {
        return res.writeHead(403).end()
      }
      const { name, args } = await readJson(req, 64_000)
      const tool = opts.tools.find((t) => t.name === name)
      if (!tool || failure) throw new AppError('DENIED')
      await opts.checkAccess?.()
      signal.throwIfAborted()
      if (emit) {
        await emit({ type: 'tool.start', name: tool.name })
        await opts.checkAccess?.()
        signal.throwIfAborted()
      }
      finish = trace?.begin(tool.name)
      const text = await tool.invoke(args, {
        ...context, signal, checkAccess: opts.checkAccess, ...(questions && { ask: questions.ask }),
      })
      signal.throwIfAborted()
      await opts.checkAccess?.()
      signal.throwIfAborted()
      await emit?.({ type: 'tool.result', name: tool.name })
      finish?.('succeeded')
      receipts.push(tool.name)
      res.writeHead(200, { 'content-type': 'application/json' }).end(text)
    } catch (error) {
      finish?.(signal.aborted ? 'cancelled' : 'failed')
      failure ??= error instanceof AppError ? error : new AppError('TOOL_FAILED')
      // Stop other in-flight bridge callbacks before they can dispatch more work.
      done.abort()
      if (!res.headersSent) res.writeHead(400).end()
      else res.destroy()
    }
  })
  let runtime: DeepSeekHarness | undefined
  const root = await mkdtemp(join(tmpdir(), 'dsh-app-'))
  try {
    signal.throwIfAborted()
    const { DeepSeekHarness } = await import('@deepseek-ai/dsh-sdk-client')
    signal.throwIfAborted()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new AppError('RUNTIME_FAILED')
    const url = 'http://127.0.0.1:' + addr.port
    const patch = await patchFile(root, opts, url, target, Boolean(questions?.onUserQuestion))
    runtime = new DeepSeekHarness({
      profile: 'sdk-minimal',
      ...(questions?.onUserQuestion && { onUserQuestion: questions.onUserQuestion }),
      patches: [patch],
      cwd: root,
      processCwd: root,
      dshHome: join(root, 'dsh'),
      provider: target?.openAI ? 'app-gateway' : 'deepseek-official',
      model: target?.name ?? 'deepseek-v4-flash',
      maxTokens: opts.maxTokens,
      env: {
        HOME: root,
        PATH: process.env.PATH,
        TMPDIR: root,
        DSH_PRIMARY_RUNTIME: '',
        // Read the pinned native binding directly in workers with a noexec temporary mount.
        ...(process.env.NARB_DISABLE_NATIVE_CACHE === '1' && { NARB_DISABLE_NATIVE_CACHE: '1' }),
        APP_TOKEN: token,
        APP_BRIDGE: url,
        DEEPSEEK_API_KEY: modelToken,
        DEEPSEEK_BASE_URL: url,
        APP_MODEL_TOKEN: modelToken,
      },
      initializeTimeoutMs: Math.min(20_000, opts.timeoutMs),
      requestTimeoutMs: opts.timeoutMs,
    })
    signal.throwIfAborted()
    const abort = () => {
      void runtime?.close().catch(() => {})
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const result = await runtime.run(prompt)
      signal.throwIfAborted()
      if (failure) throw failure
      if (result.events.some((e) => e.type === 'tool/result' && e.data.message.isError))
        throw new AppError('TOOL_FAILED')
      if (result.finishReason !== 'completed' || !result.finalResponse.trim())
        throw new AppError('RUNTIME_FAILED')
      if (preview && preview !== result.finalResponse) throw new AppError('INVALID_OUTPUT')
      // Publish correlated tool names, never the arguments, prompts or raw return values.
      const calls = new Map<string, string>()
      const executedTools: string[] = []
      for (const event of result.events) {
        if (event.type === 'assistant/message') {
          for (const block of event.data.message.content) {
            if (block.type === 'tool-call') calls.set(block.id, block.name)
          }
        } else if (event.type === 'tool/result') {
          const name = calls.get(event.data.message.toolCallId)
          if (name) executedTools.push(name)
        }
      }
      return {
        text: result.finalResponse,
        receipts,
        executedTools,
        runtimeStatus: 'completed',
        modelCalls,
        usage: summarizeUsage(result.events, modelCalls),
      }
    } finally {
      signal.removeEventListener('abort', abort)
    }
  } catch (error) {
    if (context.signal.aborted || deadline.aborted) throw new AppError('ABORTED')
    if (failure) throw failure
    if (isMissingDshDependency(error)) throw dshNotConfigured()
    throw error instanceof AppError ? error : new AppError('RUNTIME_FAILED')
  } finally {
    done.abort()
    server.close()
    server.closeAllConnections()
    try {
      await runtime?.close()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}
