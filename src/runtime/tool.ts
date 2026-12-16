import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'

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
