import { z } from 'zod'

export type Principal = Readonly<{ tenant: string; user: string }>
export type Context = {
  principal: Principal
  signal: AbortSignal
  checkAccess?: () => Promise<void>
}
export type Code =
  | 'INVALID_INPUT'
  | 'INVALID_OUTPUT'
  | 'DENIED'
  | 'TOOL_FAILED'
  | 'PLUGIN_CAPABILITY_MISSING'
  | 'PLUGIN_CONFLICT'
  | 'INSTALL_FAILED'
  | 'UNEXPECTED_TOOL'
  | 'NOT_CONFIGURED'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_LIMIT'
  | 'TENANT_BUSY'
  | 'QUOTA_EXCEEDED'
  | 'MEMORY_CONFLICT'
  | 'REVISION_CONFLICT'
  | 'DELEGATION_LIMIT'
  | 'RUNTIME_FAILED'
  | 'MISSING_RECEIPT'
  | 'INSUFFICIENT_EVIDENCE'
  | 'ABORTED'

export class AppError extends Error {
  constructor(
    public readonly code: Code,
    detail?: string,
  ) {
    super(detail ? code + ' · ' + detail : code)
    this.name = 'AppError'
  }
}

export function identity(value: Principal): Principal {
  if (
    !value ||
    typeof value.tenant !== 'string' ||
    !value.tenant.trim() ||
    typeof value.user !== 'string' ||
    !value.user.trim()
  )
    throw new AppError('DENIED')
  return Object.freeze({ tenant: value.tenant, user: value.user })
}

export interface BusinessTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  invoke(args: unknown, context: Context): Promise<string>
}

type MaybePromise<T> = T | Promise<T>
export function tool<I extends z.ZodObject, O extends z.ZodType>(spec: {
  name: string
  description: string
  input: I
  output: O
  authorize: (principal: Principal, data: z.output<I>) => MaybePromise<boolean>
  execute: (data: z.output<I>, context: Context) => MaybePromise<z.input<O>>
}): BusinessTool {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(spec.name))
    throw new AppError('INVALID_INPUT', 'tool name')
  const schema = z.toJSONSchema(spec.input, { io: 'input' })
  const parameters: Record<string, unknown> = Object.create(null)
  for (const [name, prop] of Object.entries(schema.properties ?? {})) {
    if (
      !prop ||
      typeof prop !== 'object' ||
      !['string', 'integer', 'number', 'boolean'].includes(String(prop.type))
    ) {
      throw new AppError('INVALID_INPUT', 'Only scalar tool parameters are supported: ' + name)
    }
    // The DSH tool schema is a subset of JSON Schema. Keep validation in the host.
    parameters[name] = {
      type: prop.type,
      required: schema.required?.includes(name) ?? false,
      ...(prop.description ? { description: prop.description } : {}),
      ...(prop.type === 'string' && prop.enum ? { enum: prop.enum } : {}),
    }
  }
  return {
    name: spec.name,
    description: spec.description,
    parameters,
    async invoke(args, context) {
      context.signal.throwIfAborted()
      const parsed = spec.input.strict().safeParse(args)
      if (!parsed.success) throw new AppError('INVALID_INPUT', spec.name)
      const principal = identity(context.principal)
      if ((await spec.authorize(principal, parsed.data as z.output<I>)) !== true)
        throw new AppError('DENIED', spec.name)
      await context.checkAccess?.()
      context.signal.throwIfAborted()
      const result = spec.output.safeParse(
        await spec.execute(parsed.data as z.output<I>, { ...context, principal }),
      )
      context.signal.throwIfAborted()
      if (!result.success) throw new AppError('INVALID_OUTPUT', spec.name)
      const json = JSON.stringify(result.data)
      if (!json || Buffer.byteLength(json) > 64000) throw new AppError('INVALID_OUTPUT', spec.name)
      return json
    },
  }
}

export interface Passage {
  id: string
  revision: string
  text: string
}
export interface Knowledge {
  /** Optional direct reload by source ID. Enforce the same permissions as search. */
  reload?(ids: readonly string[], who: Principal): Promise<Passage[]>
  search(query: string, who: Principal, limit?: number): Promise<Passage[]>
}

export function textKnowledge(
  docs: readonly (Passage & { tenant: string; readers?: readonly string[] })[],
): Knowledge {
  return {
    async search(query, who, limit = 5) {
      const { tenant, user } = identity(who)
      const terms = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))]
      if (!terms.length || !Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AppError('INVALID_INPUT')
      return docs
        .filter((d) => d.tenant === tenant && (!d.readers || d.readers.includes(user)))
        .map((d) => ({ d, score: terms.filter((t) => d.text.toLowerCase().includes(t)).length }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ d: { id, revision, text } }) => ({ id, revision, text }))
    },
  }
}

type Step<T, R> = (value: T, ctx: Context) => MaybePromise<R>
type TaskMap<T> = Record<string, Step<T, unknown>>
type Outputs<S extends TaskMap<never>> = { [K in keyof S]: Awaited<ReturnType<S[K]>> }

export interface Workflow<I, O> {
  step<N>(next: Step<O, N>): Workflow<I, N>
  /** Run exactly one branch with the previous step's output. */
  branch<T, F>(test: Step<O, boolean>, onTrue: Step<O, T>, onFalse: Step<O, F>): Workflow<I, T | F>
  /** Independent named reads share the input. Default concurrency is four per run. */
  parallel<S extends TaskMap<O>>(
    tasks: S,
    options?: { concurrency?: number },
  ): Workflow<I, Outputs<S>>
  run(input: I, who: Principal, signal?: AbortSignal): Promise<O>
}

function parallelStep<T, S extends TaskMap<T>>(tasks: S, concurrency: number): Step<T, Outputs<S>> {
  const entries = Object.entries(tasks)
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new AppError('INVALID_INPUT', 'concurrency must be a positive integer')
  if (!entries.length || entries.some(([, task]) => typeof task !== 'function'))
    throw new AppError('INVALID_INPUT', 'provide at least one named function')

  return async (value, ctx) => {
    const stop = new AbortController()
    const signal = AbortSignal.any([ctx.signal, stop.signal])
    const results: unknown[] = []
    let cursor = 0
    async function worker() {
      while (!signal.aborted && cursor < entries.length) {
        const index = cursor++
        const [, task] = entries[index]
        try {
          results[index] = await task(value, { principal: ctx.principal, signal })
        } catch (error) {
          stop.abort(error)
        }
      }
    }
    // Join active tasks so their cleanup finishes before run() settles.
    await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker))
    signal.throwIfAborted()
    return Object.fromEntries(entries.map(([key], i) => [key, results[i]])) as Outputs<S>
  }
}

/** A plain function can be a step. Failure stops the sequence. */
export function workflow<I>(): Workflow<I, I> {
  function chain<O>(previous: (value: I, ctx: Context) => Promise<O>): Workflow<I, O> {
    function step<N>(next: Step<O, N>): Workflow<I, N> {
      return chain<N>(async (input, ctx) => {
        const value = await previous(input, ctx)
        ctx.signal.throwIfAborted()
        return next(value, ctx)
      })
    }
    return {
      step,
      branch<T, F>(test: Step<O, boolean>, onTrue: Step<O, T>, onFalse: Step<O, F>) {
        return step<T | F>(async (value, ctx) => {
          const choice = await test(value, ctx)
          ctx.signal.throwIfAborted()
          if (typeof choice !== 'boolean')
            throw new AppError('INVALID_OUTPUT', 'expected boolean condition')
          return choice ? onTrue(value, ctx) : onFalse(value, ctx)
        })
      },
      parallel<S extends TaskMap<O>>(tasks: S, { concurrency = 4 } = {}) {
        return step(parallelStep<O, S>(tasks, concurrency))
      },
      async run(input: I, who: Principal, signal = new AbortController().signal) {
        signal.throwIfAborted()
        const result = await previous(input, { principal: identity(who), signal })
        signal.throwIfAborted()
        return result
      },
    }
  }
  return chain<I>(async (input) => input)
}
