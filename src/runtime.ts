import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError, type BusinessTool, type Context } from './core.js'
import { frames, type Script } from './testing.js'

export interface Plugin {
  id: string
  /** Use import.meta.resolve() in the consuming application. Single-entry plugins only. */
  entry: string
  tools: readonly string[]
  contextIncludes?: string
  config?: Record<string, unknown>
}
export interface RuntimeOptions {
  tools: readonly BusinessTool[]
  plugins: readonly Plugin[]
  timeoutMs: number
  model: { apiKey: string; name?: string } | { script: Script }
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

async function patchFile(root: string, opts: RuntimeOptions) {
  const path = join(root, 'service.patch.yml')
  const tools = opts.tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }))
  const insert = []
  if (tools.length)
    insert.push({
      id: 'business-tools',
      name: fileURLToPath(new URL('./bridge.js', import.meta.url)),
      config: { tools },
    })
  for (const p of opts.plugins) {
    try {
      const name = fileURLToPath(p.entry)
      await access(name)
      insert.push({ id: p.id, name, config: p.config ?? {} })
    } catch {
      throw new AppError('PLUGIN_CAPABILITY_MISSING', p.id + ' · check entry URL and package version')
    }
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

export async function runOnce(opts: RuntimeOptions, prompt: string, context: Context, probe = false) {
  const { model } = opts
  const script = 'script' in model ? model.script : undefined
  if (!script && (!('apiKey' in model) || !model.apiKey?.trim())) throw new AppError('NOT_CONFIGURED')
  const token = randomUUID()
  const done = new AbortController()
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(opts.timeoutMs), done.signal])
  const receipts: string[] = []
  let failure: AppError | undefined
  let step = 0
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || signal.aborted) return res.writeHead(404).end()
    try {
      if (script && req.url?.startsWith('/v1/messages')) {
        const reply = script(await readJson(req, 4_000_000), step)
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(frames(reply, step++))
        return
      }
      if (req.url !== '/invoke' || req.headers.authorization !== 'Bearer ' + token || probe) {
        return res.writeHead(403).end()
      }
      const { name, args } = await readJson(req, 64_000)
      const tool = opts.tools.find((t) => t.name === name)
      if (!tool || failure) throw new AppError('DENIED')
      const text = await tool.invoke(args, { ...context, signal })
      signal.throwIfAborted()
      receipts.push(tool.name)
      res.writeHead(200, { 'content-type': 'application/json' }).end(text)
    } catch (error) {
      failure ??= error instanceof AppError ? error : new AppError('TOOL_FAILED')
      res.writeHead(400).end()
    }
  })
  let runtime: DeepSeekHarness | undefined
  const root = await mkdtemp(join(tmpdir(), 'dsh-app-'))
  try {
    const patch = await patchFile(root, opts)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new AppError('RUNTIME_FAILED')
    const url = 'http://127.0.0.1:' + addr.port
    runtime = new DeepSeekHarness({
      profile: 'sdk-minimal',
      patches: [patch],
      cwd: root,
      processCwd: root,
      dshHome: join(root, 'dsh'),
      provider: 'deepseek-official',
      model: 'name' in model ? model.name : 'deepseek-v4-flash',
      env: {
        HOME: root,
        PATH: process.env.PATH,
        TMPDIR: root,
        DSH_PRIMARY_RUNTIME: '',
        APP_TOKEN: token,
        APP_BRIDGE: url,
        ...('script' in model
          ? { DEEPSEEK_API_KEY: 'local-only', DEEPSEEK_BASE_URL: url }
          : { DEEPSEEK_API_KEY: model.apiKey }),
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
      return { text: result.finalResponse, receipts, runtimeStatus: result.finishReason }
    } finally {
      signal.removeEventListener('abort', abort)
    }
  } catch (error) {
    if (signal.aborted) throw new AppError('ABORTED')
    throw failure ?? (error instanceof AppError ? error : new AppError('RUNTIME_FAILED'))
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
