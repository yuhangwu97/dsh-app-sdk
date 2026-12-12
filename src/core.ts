import { z } from 'zod'

export type Principal = Readonly<{ tenant: string; user: string }>
export type Context = { principal: Principal; signal: AbortSignal }
export type Code =
  | 'INVALID_INPUT'
  | 'INVALID_OUTPUT'
  | 'DENIED'
  | 'TOOL_FAILED'
  | 'PLUGIN_CAPABILITY_MISSING'
  | 'UNEXPECTED_TOOL'
  | 'NOT_CONFIGURED'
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
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(spec.name)) throw new AppError('INVALID_INPUT', 'tool name')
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

export interface Workflow<I, O> {
  step<N>(next: (value: O, ctx: Context) => MaybePromise<N>): Workflow<I, N>
  run(input: I, who: Principal, signal?: AbortSignal): Promise<O>
}

/** A plain function can be a step. Failure stops the sequence. */
export function workflow<I>(): Workflow<I, I> {
  function chain<O>(previous: (value: I, ctx: Context) => Promise<O>): Workflow<I, O> {
    return {
      step<N>(next: (value: O, ctx: Context) => MaybePromise<N>) {
        return chain<N>(async (input, ctx) => {
          const value = await previous(input, ctx)
          ctx.signal.throwIfAborted()
          return next(value, ctx)
        })
      },
      run(input: I, who: Principal, signal = new AbortController().signal) {
        return previous(input, { principal: identity(who), signal })
      },
    }
  }
  return chain<I>(async (input) => input)
}
