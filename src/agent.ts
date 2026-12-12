import { AppError, identity, type Principal } from './core.js'
import { runOnce, type RuntimeOptions } from './runtime.js'

export type AgentOptions = Partial<RuntimeOptions> & { requiredTools?: readonly string[] }
export interface Report {
  profile: 'sdk-minimal'
  tools: string[]
  plugins: string[]
}

export function createAgent(config: AgentOptions = {}) {
  const opts: RuntimeOptions = {
    plugins: structuredClone(config.plugins ?? []),
    tools: (config.tools ?? []).map((t) => ({ ...t, parameters: structuredClone(t.parameters) })),
    checkAccess: config.checkAccess,
    maxModelCalls: config.maxModelCalls ?? 8,
    maxTokens: config.maxTokens,
    timeoutMs: config.timeoutMs ?? 60_000,
    model: { ...(config.model ?? { apiKey: '' }) },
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
    (opts.maxTokens !== undefined && (!Number.isSafeInteger(opts.maxTokens) || opts.maxTokens < 1)) ||
    !Number.isInteger(opts.timeoutMs) ||
    opts.timeoutMs < 1 ||
    opts.timeoutMs > 2147483647
  ) {
    throw new AppError(
      'INVALID_INPUT',
      'Check names, required business tools, timeouts and model limits',
    )
  }
  async function inspect(): Promise<Report> {
    let observed: string[] | undefined
    let messages = ''
    const script: import('./testing.js').Script = (request) => {
      observed = (request.tools ?? []).map((t) => t.name).sort()
      messages = JSON.stringify(request.messages)
      return 'ok'
    }
    await runOnce(
      { ...opts, model: { script } },
      'Check capability inventory.',
      {
        principal: { tenant: 'probe', user: 'probe' },
        signal: new AbortController().signal,
      },
      true,
    )
    if (!observed) throw new AppError('RUNTIME_FAILED', 'No model request observed')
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
      const principal = identity(who)
      if (!input.trim() || input.trimStart().startsWith('/')) throw new AppError('INVALID_INPUT')
      if (signal.aborted) throw new AppError('ABORTED')
      await ready()
      if (signal.aborted) throw new AppError('ABORTED')
      const result = await runOnce(opts, input, { principal, signal })
      for (const name of required) {
        if (!result.receipts.includes(name)) throw new AppError('MISSING_RECEIPT', name)
      }
      return result
    },
  }
}
