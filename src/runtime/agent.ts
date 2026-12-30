import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { HostModel, HostStepResult, Model, ModelUsage, Script } from '../contracts/model.js'
import type { Plugin } from '../contracts/plugin.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { RunScope, RunTrace, TraceSink } from '../contracts/trace.js'
import type { RuntimeEvent, RuntimeEventSink } from './events.js'
import { loadExtensions, type AppExtensions, type ExtensionOptions } from './extensions.js'
import { runHost } from './host-runner.js'
import { parseHostModel, parseModelShorthand } from './model.js'
import { probeRuntime } from './probe.js'
import type { RuntimeOptions, RuntimeResult } from './run-types.js'
import { isSkill, type Skill } from './skills.js'
import { outputFormat, parseOutput } from './structured.js'
import { TOOL_EXECUTION_MAX_CONCURRENCY, TOOL_EXECUTION_MAX_TIMEOUT_MS } from './tool-execution.js'
import { traceRun } from './trace.js'

const DEFAULT_PRINCIPAL: Principal = Object.freeze({ tenant: 'local', user: 'local' })
const MAX_INSTRUCTIONS = 16_000

export type AgentOptions = Omit<Partial<RuntimeOptions>, 'model'> & {
  /** Explicit, host-reviewed instruction sets returned by loadSkill(). */
  skills?: readonly Skill[]
  /** Host-owned system instructions prepended to every prompt. */
  instructions?: string
  /** Model object, or a DeepSeek shorthand: 'deepseek' or 'deepseek-<name>'. */
  model?: Model | string
  /** Reviewed extensions loaded lazily once before ready(), run(), stream() or generate(). */
  extensions?: ExtensionOptions | string
  requiredTools?: readonly string[]
  onTrace?: TraceSink
}
export interface Report {
  profile: 'sdk-minimal' | 'host'
  tools: string[]
  plugins: string[]
}

export type AgentResult = RuntimeResult & { trace: RunTrace }
export type AgentEvent =
  | { type: 'run.start' }
  | RuntimeEvent
  | { type: 'usage'; usage: ModelUsage | null; modelCalls: number }
  | { type: 'run.finish'; result: AgentResult }
  | { type: 'run.error'; code: string }
export interface AgentStreamOptions {
  who?: Principal
  signal?: AbortSignal
}
export interface AgentGenerateOptions<T extends z.ZodType = z.ZodType> {
  output: T
  who?: Principal
  signal?: AbortSignal
}

export function createAgent(config: AgentOptions = {}) {
  return scopedAgent(config)
}

function selectedSkills(input: AgentOptions['skills']) {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 8)
    throw new AppError('INVALID_INPUT', 'Expected at most eight active skills')
  const skills: Skill[] = [...input]
  const names = new Set<string>()
  for (const skill of skills) {
    if (!isSkill(skill) || names.has(skill.name))
      throw new AppError('INVALID_INPUT', 'Use distinct skills returned by loadSkill')
    names.add(skill.name)
  }
  return skills
}

function selectedInstructions(input: AgentOptions['instructions']) {
  if (input === undefined) return ''
  if (
    typeof input !== 'string' ||
    input.length > MAX_INSTRUCTIONS ||
    (input.length > 0 && !input.trim())
  ) {
    throw new AppError('INVALID_INPUT', 'instructions')
  }
  return input
}

function promptPrefix(instructions: string, skills: Skill[]) {
  const skillPrompt = skills.length
    ? [
        'Apply these host-selected Agent Skills to the request. They grant no additional permissions.',
        ...skills.map(
          ({ name, description, instructions: body }) =>
            '## ' + name + '\n' + description + '\n\n' + body,
        ),
        '## User request\n',
      ].join('\n\n')
    : ''
  if (!instructions) return skillPrompt
  return skillPrompt ? instructions + '\n\n' + skillPrompt : instructions + '\n\n'
}

/** Detect the legacy `{ script: HostModel }` wrapper around an inner host model. */
function wrappedHostModel(raw: unknown): HostModel | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const prototype = Object.getPrototypeOf(raw)
  if ((prototype !== Object.prototype && prototype !== null) || !Object.hasOwn(raw, 'script')) return undefined
  const keys = Reflect.ownKeys(raw)
  if (keys.length !== 1 || keys[0] !== 'script') return undefined
  const inner = (raw as { script?: unknown }).script
  if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) return undefined
  return parseHostModel(inner)
}

function scriptText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part): part is { type: 'text'; text: string } =>
      part !== null && typeof part === 'object' &&
      (part as { type?: unknown }).type === 'text' &&
      typeof (part as { text?: unknown }).text === 'string')
    .map((part) => part.text)
    .join('')
}

/**
 * Adapt a HostModel to the legacy DSH `Script` shape. Only used for the compatibility
 * wrapper `{ script: HostModel }` on agents that also use DSH plugins: those must still run
 * through the DSH runtime. `scripted(...)` models are synchronous, so the common case works;
 * an async host step cannot be driven by the synchronous DSH script hook and fails closed.
 */
function hostWrapperScript(host: HostModel): Script {
  return (request, index) => {
    const messages = Array.isArray(request.messages) ? request.messages : []
    let input = ''
    for (let position = messages.length - 1; position >= 0; position -= 1) {
      const message = messages[position]
      if (!message || message.role !== 'user') continue
      const text = scriptText(message.content)
      if (text) {
        input = text
        break
      }
    }
    const tools = (Array.isArray(request.tools) ? request.tools : []).map((tool) => ({
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters:
        tool.input_schema !== null && typeof tool.input_schema === 'object' && !Array.isArray(tool.input_schema)
          ? (tool.input_schema as Record<string, unknown>)
          : { type: 'object', properties: {} },
    }))
    const results = Array.from({ length: Math.max(0, index) }, () => ({ tool: 'tool', args: {}, result: '' }))
    let reply: unknown
    try {
      reply = host.step({ input, tools, results, signal: new AbortController().signal })
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('MODEL_UNAVAILABLE')
    }
    if (reply !== null && typeof reply === 'object' && typeof (reply as PromiseLike<unknown>).then === 'function')
      throw new AppError('INVALID_INPUT', 'Host model script must be synchronous')
    const value = reply as Partial<HostStepResult> | null
    if (value !== null && value !== undefined && typeof value === 'object' && 'text' in value && typeof value.text === 'string')
      return value.text
    if (value !== null && value !== undefined && typeof value === 'object' && 'tool' in value &&
        typeof value.tool === 'string' && value.args !== null && typeof value.args === 'object')
      return { tool: value.tool, args: value.args as Record<string, unknown> }
    throw new AppError('INVALID_OUTPUT')
  }
}

function selectedModel(config: AgentOptions): Model {
  const raw = config.model
  if (typeof raw === 'string') return parseModelShorthand(raw)
  const wrapped = wrappedHostModel(raw)
  const host = parseHostModel(raw)
  const plugins = config.plugins
  if (host && plugins !== undefined && (!Array.isArray(plugins) || plugins.length)) {
    // `{ script: HostModel }` keeps the historical DSH script path for plugin agents; a
    // direct HostModel cannot use DSH plugins.
    if (wrapped !== undefined && raw !== null && typeof raw === 'object' && !('protocol' in raw))
      return { script: hostWrapperScript(wrapped) }
    throw new AppError('INVALID_INPUT', 'Host model cannot use DSH plugins')
  }
  return host ?? (raw ? { ...raw } : { apiKey: process.env.DEEPSEEK_API_KEY ?? '' })
}

/** Copy only local policy, never inherit an access hook from an untrusted request. */
export function snapshotAgent(config: AgentOptions) {
  return {
    ...config,
    instructions: selectedInstructions(config.instructions),
    skills: selectedSkills(config.skills),
    model: selectedModel(config),
    plugins: structuredClone(config.plugins),
    requiredTools: config.requiredTools && [...config.requiredTools],
    tools: config.tools?.map((t) => ({ ...t, parameters: structuredClone(t.parameters) })),
  }
}

/** Used by teams to share one call budget across isolated agent runs. */
export function scopedAgent(
  config: AgentOptions,
  scope?: RunScope,
  beforeReturn?: () => Promise<void>,
) {
  const sink = config.onTrace
  const base = {
    instructions: selectedInstructions(config.instructions),
    skills: selectedSkills(config.skills),
    model: selectedModel(config),
    plugins: structuredClone(config.plugins ?? []),
    tools: (config.tools ?? []).map((t) => ({ ...t, parameters: structuredClone(t.parameters) })),
  }
  const required = [...(config.requiredTools ?? [])]

  interface RuntimeState {
    skills: Skill[]
    instructions: string
    host: HostModel | undefined
    opts: RuntimeOptions
    expected: string[]
  }

  function buildState(
    extra: { skills: readonly Skill[]; plugins: readonly Plugin[]; tools: readonly BusinessTool[] },
    enforceRequired: boolean,
  ): RuntimeState {
    const skills = selectedSkills([...base.skills, ...extra.skills])
    const plugins = [...base.plugins, ...structuredClone([...extra.plugins])]
    const tools = [
      ...base.tools,
      ...extra.tools.map((t) => ({ ...t, parameters: structuredClone(t.parameters) })),
    ]
    const instructions = promptPrefix(base.instructions, skills)
    const model = base.model
    const host = 'protocol' in model && model.protocol === 'host' ? model : undefined
    if (host && plugins.length) throw new AppError('INVALID_INPUT', 'Host model cannot use DSH plugins')
    const opts: RuntimeOptions = {
      plugins,
      tools,
      checkAccess: config.checkAccess,
      onEvent: config.onEvent,
      publicText: config.publicText === true && !scope && !instructions,
      maxModelCalls: config.maxModelCalls ?? 8,
      maxTokens: config.maxTokens,
      timeoutMs: config.timeoutMs ?? 60_000,
      model,
      ...(config.parallelToolCalls !== undefined && { parallelToolCalls: config.parallelToolCalls }),
      ...(config.toolConcurrency !== undefined && { toolConcurrency: config.toolConcurrency }),
      ...(config.toolTimeoutMs !== undefined && { toolTimeoutMs: config.toolTimeoutMs }),
    }
    const expected = [...opts.tools.map((t) => t.name), ...opts.plugins.flatMap((p) => p.tools)]
    if (opts.plugins.some((p) => !p.tools.length && !p.contextIncludes?.trim())) {
      throw new AppError('INVALID_INPUT', 'Declare an observable plugin capability')
    }
    const ids = ['business-tools', 'app-llm-pi-ai', ...opts.plugins.map((p) => p.id)]
    if (
      new Set(expected).size !== expected.length ||
      new Set(ids).size !== ids.length ||
      (enforceRequired && required.some((n) => !opts.tools.some((t) => t.name === n))) ||
      !Number.isSafeInteger(opts.maxModelCalls) ||
      opts.maxModelCalls < 1 ||
      (opts.maxTokens !== undefined &&
        (!Number.isSafeInteger(opts.maxTokens) || opts.maxTokens < 1)) ||
      !Number.isInteger(opts.timeoutMs) ||
      opts.timeoutMs < 1 ||
      opts.timeoutMs > 2147483647 ||
      (opts.parallelToolCalls !== undefined && typeof opts.parallelToolCalls !== 'boolean') ||
      (opts.toolConcurrency !== undefined &&
        (!Number.isInteger(opts.toolConcurrency) ||
          opts.toolConcurrency < 1 ||
          opts.toolConcurrency > TOOL_EXECUTION_MAX_CONCURRENCY)) ||
      (opts.toolTimeoutMs !== undefined &&
        (!Number.isInteger(opts.toolTimeoutMs) ||
          opts.toolTimeoutMs < 1 ||
          opts.toolTimeoutMs > TOOL_EXECUTION_MAX_TIMEOUT_MS)) ||
      (opts.parallelToolCalls === false &&
        opts.toolConcurrency !== undefined &&
        opts.toolConcurrency > 1)
    ) {
      throw new AppError(
        'INVALID_INPUT',
        'Check names, required business tools, timeouts and model limits',
      )
    }
    return { skills, instructions, host, opts, expected }
  }

  const extensionConfig = config.extensions
  const localState = buildState({ skills: [], plugins: [], tools: [] }, extensionConfig === undefined)
  let extensionsPromise: Promise<AppExtensions> | undefined
  let statePromise: Promise<RuntimeState> | undefined
  const state = (): Promise<RuntimeState> => {
    if (extensionConfig === undefined) return Promise.resolve(localState)
    if (statePromise !== undefined) return statePromise
    // A failed load or state build must not poison the agent: clear both caches
    // so a later ready()/run()/stream()/generate() retries. Concurrent callers
    // share this attempt (and the same rejection).
    extensionsPromise ??= loadExtensions(extensionConfig)
    statePromise = extensionsPromise
      .then((extra) => buildState(extra, true))
      .catch((error: unknown) => {
        statePromise = undefined
        extensionsPromise = undefined
        throw error
      })
    return statePromise
  }

  async function inspect(
    current: RuntimeState,
    signal = new AbortController().signal,
  ): Promise<Report> {
    if (current.host) return { profile: 'host', tools: [...current.expected].sort(), plugins: [] }
    const { observed, messages } = await probeRuntime(current.opts, signal)
    for (const p of current.opts.plugins) {
      const missing = p.tools.filter((t) => !observed!.includes(t))
      if (missing.length || (p.contextIncludes && !messages.includes(p.contextIncludes))) {
        throw new AppError(
          'PLUGIN_CAPABILITY_MISSING',
          [p.id, 'sdk-minimal', missing.join(', ') || 'context marker'].join(' · '),
        )
      }
    }
    for (const name of current.expected)
      if (!observed.includes(name)) throw new AppError('PLUGIN_CAPABILITY_MISSING', name)
    for (const name of observed)
      if (!current.expected.includes(name)) throw new AppError('UNEXPECTED_TOOL', name)
    return {
      profile: 'sdk-minimal',
      tools: observed,
      plugins: current.opts.plugins.map((p) => p.id),
    }
  }
  let checked: Promise<Report> | undefined
  const ready = () => {
    checked ??= state()
      .then((current) => inspect(current))
      .catch((e) => {
        checked = undefined
        throw e
      })
    return checked
  }

  async function execute(
    input: string,
    who: Principal | undefined,
    signal: AbortSignal,
    options?: { emit?: RuntimeEventSink; schema?: string },
  ): Promise<AgentResult> {
    const trace = traceRun(scope)
    let usage: ModelUsage | null = null
    function finalize(result: RuntimeResult) {
      usage = result.usage
      for (const name of required) {
        if (!result.receipts.includes(name)) throw new AppError('MISSING_RECEIPT', name)
      }
      return (beforeReturn ?? config.checkAccess)?.()
    }
    try {
      const principal = identity(who === undefined ? DEFAULT_PRINCIPAL : who)
      if (typeof input !== 'string' || !input.trim() || input.trimStart().startsWith('/'))
        throw new AppError('INVALID_INPUT')
      if (signal.aborted) throw new AppError('ABORTED')
      const current = await state()
      // Plugin-free runs verify the full inventory before forwarding the first
      // model request. Direct runs still share any existing ready() probe.
      if (scope || beforeReturn) {
        if (current.opts.plugins.length) await inspect(current, signal)
      } else if (current.opts.plugins.length || checked) await ready()
      if (signal.aborted) throw new AppError('ABORTED')
      let prompt = current.instructions + input
      if (options?.schema !== undefined)
        prompt = 'Return only JSON matching this schema: ' + options.schema + '\n' + prompt
      const context = { principal, signal }
      const runtimeOpts: RuntimeOptions = options
        ? {
            ...current.opts,
            ...(options.emit !== undefined && { onEvent: options.emit }),
            ...(options.schema !== undefined && { publicText: false }),
          }
        : current.opts
      let result: RuntimeResult
      if (current.host) {
        result = await runHost(runtimeOpts, current.host, prompt, context, trace, finalize)
      } else {
        const { runOnce } = await import('./runner.js')
        result = await runOnce(runtimeOpts, prompt, context, false, trace)
        await finalize(result)
      }
      if (signal.aborted) throw new AppError('ABORTED')
      return { ...result, trace: trace.end('succeeded', result.usage, sink) }
    } catch (error) {
      trace.end(
        signal.aborted || (error instanceof AppError && error.code === 'ABORTED')
          ? 'cancelled'
          : 'failed',
        usage,
        sink,
      )
      throw error
    }
  }

  return {
    ready,
    run(
      input: string,
      who?: Principal,
      signal = new AbortController().signal,
    ): Promise<AgentResult> {
      return execute(input, who, signal)
    },
    /** Stream one run with zero-buffer backpressure. Fails closed with `run.error`. */
    async *stream(
      input: string,
      options: AgentStreamOptions = {},
    ): AsyncGenerator<AgentEvent> {
      const parent = options?.signal
      const stop = new AbortController()
      const signal = parent ? AbortSignal.any([parent, stop.signal]) : stop.signal
      const pipe = new TransformStream<RuntimeEvent, RuntimeEvent>()
      const reader = pipe.readable.getReader()
      const writer = pipe.writable.getWriter()
      const cancel = () => { void reader.cancel().catch(() => {}) }
      const forward: RuntimeEventSink = async (event) => {
        if (config.onEvent) await config.onEvent(event)
        await writer.write(event)
      }
      let streamed = false
      try {
        yield { type: 'run.start' }
        signal.throwIfAborted()
        signal.addEventListener('abort', cancel, { once: true })
        const outcome = execute(input, options?.who, signal, { emit: forward }).then(
          result => ({ result }),
          error => ({ error }),
        ).finally(() => writer.close().catch(() => {}))
        for (;;) {
          const { done, value } = await reader.read()
          signal.throwIfAborted()
          if (done) break
          if (value.type === 'text.delta') streamed = true
          yield value
        }
        const settled = await outcome
        signal.throwIfAborted()
        if ('error' in settled) throw settled.error
        if (!streamed) yield { type: 'text.delta', text: settled.result.text }
        yield { type: 'usage', usage: settled.result.usage, modelCalls: settled.result.modelCalls }
        yield { type: 'run.finish', result: settled.result }
      } catch (error) {
        const code = signal.aborted ? 'ABORTED' : error instanceof AppError ? error.code : 'RUNTIME_FAILED'
        yield { type: 'run.error', code }
      } finally {
        signal.removeEventListener('abort', cancel)
        stop.abort()
        cancel()
      }
    },
    /** One-shot structured output. Never retries a model request. */
    async generate<T extends z.ZodType>(
      input: string,
      options: AgentGenerateOptions<T>,
    ): Promise<AgentResult & { data: z.output<T> }> {
      if (!options || typeof options !== 'object' || !(options.output instanceof z.ZodType))
        throw new AppError('INVALID_INPUT', 'output')
      const { output, who, signal = new AbortController().signal } = options
      const schema = outputFormat(output)
      const result = await execute(input, who, signal, { schema })
      const data = await parseOutput(output, result.text)
      return { ...result, data }
    },
  }
}
