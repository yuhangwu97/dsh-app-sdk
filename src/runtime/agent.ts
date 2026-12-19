import { AppError } from '../contracts/errors.js'
import type { ModelUsage } from '../contracts/model.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { RunScope, TraceSink } from '../contracts/trace.js'
import { runHost } from './host-runner.js'
import { parseHostModel } from './model.js'
import { probeRuntime } from './probe.js'
import type { RuntimeOptions, RuntimeResult } from './run-types.js'
import { isSkill, type Skill } from './skills.js'
import { traceRun } from './trace.js'

export type AgentOptions = Partial<RuntimeOptions> & {
  /** Explicit, host-reviewed instruction sets returned by loadSkill(). */
  skills?: readonly Skill[]
  requiredTools?: readonly string[]
  onTrace?: TraceSink
}
export interface Report {
  profile: 'sdk-minimal' | 'host'
  tools: string[]
  plugins: string[]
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

function instructionsFor(input: AgentOptions['skills']) {
  const skills = selectedSkills(input)
  if (!skills.length) return ''
  const sections = skills.map(
    ({ name, description, instructions }) =>
      '## ' + name + '\n' + description + '\n\n' + instructions,
  )
  return [
    'Apply these host-selected Agent Skills to the request. They grant no additional permissions.',
    ...sections,
    '## User request\n',
  ].join('\n\n')
}

function selectedModel(config: AgentOptions) {
  const host = parseHostModel(config.model)
  const plugins = config.plugins
  if (host && plugins !== undefined && (!Array.isArray(plugins) || plugins.length)) {
    throw new AppError('INVALID_INPUT', 'Host model cannot use DSH plugins')
  }
  return host ?? (config.model && { ...config.model })
}

/** Copy only local policy, never inherit an access hook from an untrusted request. */
export function snapshotAgent(config: AgentOptions) {
  return {
    ...config,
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
  const instructions = instructionsFor(config.skills)
  const model = selectedModel(config) ?? { apiKey: '' }
  const host = 'protocol' in model && model.protocol === 'host' ? model : undefined
  const opts: RuntimeOptions = {
    plugins: structuredClone(config.plugins ?? []),
    tools: (config.tools ?? []).map((t) => ({ ...t, parameters: structuredClone(t.parameters) })),
    checkAccess: config.checkAccess,
    onEvent: config.onEvent,
    publicText: config.publicText === true && !scope && !instructions,
    maxModelCalls: config.maxModelCalls ?? 8,
    maxTokens: config.maxTokens,
    timeoutMs: config.timeoutMs ?? 60_000,
    model,
  }
  const required = [...(config.requiredTools ?? [])]
  const expected = [...opts.tools.map((t) => t.name), ...opts.plugins.flatMap((p) => p.tools)]
  if (opts.plugins.some((p) => !p.tools.length && !p.contextIncludes?.trim())) {
    throw new AppError('INVALID_INPUT', 'Declare an observable plugin capability')
  }
  const ids = ['business-tools', 'app-llm-pi-ai', ...opts.plugins.map((p) => p.id)]
  if (
    new Set(expected).size !== expected.length ||
    new Set(ids).size !== ids.length ||
    required.some((n) => !opts.tools.some((t) => t.name === n)) ||
    !Number.isSafeInteger(opts.maxModelCalls) ||
    opts.maxModelCalls < 1 ||
    (opts.maxTokens !== undefined &&
      (!Number.isSafeInteger(opts.maxTokens) || opts.maxTokens < 1)) ||
    !Number.isInteger(opts.timeoutMs) ||
    opts.timeoutMs < 1 ||
    opts.timeoutMs > 2147483647
  ) {
    throw new AppError(
      'INVALID_INPUT',
      'Check names, required business tools, timeouts and model limits',
    )
  }
  async function inspect(signal = new AbortController().signal): Promise<Report> {
    if (host) return { profile: 'host', tools: [...expected].sort(), plugins: [] }
    const { observed, messages } = await probeRuntime(opts, signal)
    for (const p of opts.plugins) {
      const missing = p.tools.filter((t) => !observed!.includes(t))
      if (missing.length || (p.contextIncludes && !messages.includes(p.contextIncludes))) {
        throw new AppError(
          'PLUGIN_CAPABILITY_MISSING',
          [p.id, 'sdk-minimal', missing.join(', ') || 'context marker'].join(' · '),
        )
      }
    }
    for (const name of expected)
      if (!observed.includes(name)) throw new AppError('PLUGIN_CAPABILITY_MISSING', name)
    for (const name of observed)
      if (!expected.includes(name)) throw new AppError('UNEXPECTED_TOOL', name)
    return { profile: 'sdk-minimal', tools: observed, plugins: opts.plugins.map((p) => p.id) }
  }
  let checked: Promise<Report> | undefined
  const ready = () =>
    (checked ??= inspect().catch((e) => {
      checked = undefined
      throw e
    }))
  return {
    ready,
    async run(input: string, who: Principal, signal = new AbortController().signal) {
      const trace = traceRun(scope)
      let usage: ModelUsage | null = null
      function finalize(result: RuntimeResult) {
        usage = result.usage
        for (const name of required) {
          if (!result.receipts.includes(name)) throw new AppError('MISSING_RECEIPT', name)
        }
        return (beforeReturn ?? opts.checkAccess)?.()
      }
      try {
        const principal = identity(who)
        if (typeof input !== 'string' || !input.trim() || input.trimStart().startsWith('/'))
          throw new AppError('INVALID_INPUT')
        if (signal.aborted) throw new AppError('ABORTED')
        // Plugin-free runs verify the full inventory before forwarding the first
        // model request. Direct runs still share any existing ready() probe.
        if (scope || beforeReturn) {
          if (opts.plugins.length) await inspect(signal)
        } else if (opts.plugins.length || checked) await ready()
        if (signal.aborted) throw new AppError('ABORTED')
        const prompt = instructions + input
        const context = { principal, signal }
        let result: RuntimeResult
        if (host) {
          result = await runHost(opts, host, prompt, context, trace, finalize)
        } else {
          const { runOnce } = await import('./runner.js')
          result = await runOnce(opts, prompt, context, false, trace)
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
    },
  }
}
