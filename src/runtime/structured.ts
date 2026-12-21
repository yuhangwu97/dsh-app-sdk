import { z } from 'zod'
import { AppError } from '../contracts/errors.js'

/** Only a host can choose a schema. Never interpolate the raw prompt into schema instructions. */
export function outputFormat(output: z.ZodType) {
  try {
    const schema = JSON.stringify(z.toJSONSchema(output, { io: 'input' }))
    if (schema.length <= 65_536) return schema
  } catch {
    // Unsupported schemas must fail before any tool can be dispatched.
  }
  throw new AppError('INVALID_INPUT', 'output')
}

export async function parseOutput<T extends z.ZodType>(output: T, text: string): Promise<z.output<T>> {
  try {
    // One local formatting repair. Never retry a request that may have invoked a tool.
    const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i.exec(text)
    const parsed = await output.safeParseAsync(JSON.parse(fenced?.[1] ?? text))
    if (parsed.success) return parsed.data
  } catch {
    // Neither model output nor schema diagnostics may escape via errors.
  }
  throw new AppError('INVALID_OUTPUT')
}
