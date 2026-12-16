import type { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { tool } from './tool.js'

type Request = { name: string; arguments: Record<string, unknown> }
type Options = { signal: AbortSignal; timeout: number }

/** Only the method used by this adapter. The host owns connection and shutdown. */
export interface McpClient {
  callTool(request: Request, options: Options): Promise<unknown>
}

export interface McpV1Client {
  callTool(request: Request, schema: undefined, options: Options): Promise<unknown>
}

type Connection =
  | { client: McpClient; clientVersion?: 2 }
  | { client: McpV1Client; clientVersion: 1 }

export type McpToolOptions<I extends z.ZodObject, O extends z.ZodType> = Connection & {
  /** Local DSH tool name. The remote tool name never comes from the model. */
  name: string
  remoteName: string
  description: string
  input: I
  output: O
  /** A side-effect-free grant check, repeated before releasing the result. */
  authorize: (who: Principal, args: Readonly<z.output<I>>) => boolean | Promise<boolean>
  /** Default: structuredContent only. Text modes require one text block and no structuredContent. */
  result?: 'structured' | 'json' | 'text'
  timeoutMs?: number
}

const maxBytes = 64_000

function invalid(): never {
  throw new AppError('INVALID_OUTPUT')
}

function select(raw: unknown, mode: 'structured' | 'json' | 'text'): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid()
  const reply = raw as Record<string, unknown>
  if (reply.isError === true) throw new AppError('TOOL_FAILED')
  if (reply.isError !== undefined && reply.isError !== false) invalid()
  try {
    if (Buffer.byteLength(JSON.stringify(reply)) > maxBytes) invalid()
  } catch {
    invalid()
  }
  if (mode === 'structured') {
    // An MCP server can include a text rendering for older clients. Never concatenate it.
    if (!Object.hasOwn(reply, 'structuredContent') || reply.structuredContent === undefined)
      invalid()
    return reply.structuredContent
  }
  const { content } = reply
  if (reply.structuredContent !== undefined || !Array.isArray(content) || content.length !== 1)
    invalid()
  const [block] = content
  if (block?.type !== 'text' || typeof block.text !== 'string') invalid()
  if (mode === 'text') return block.text
  try {
    return JSON.parse(block.text)
  } catch {
    invalid()
  }
}

// Decide once. Retrying a different signature could repeat a write.
function bind(connection: Connection) {
  if (connection.clientVersion === 1) {
    const call = connection.client.callTool.bind(connection.client)
    return (request: Request, options: Options) => call(request, undefined, options)
  }
  return connection.client.callTool.bind(connection.client)
}

/** Turn one explicitly approved remote tool into a host-authorized DSH business tool. */
export function mcpTool<I extends z.ZodObject, O extends z.ZodType>(
  spec: McpToolOptions<I, O>,
): BusinessTool {
  const {
    name,
    remoteName,
    description,
    input,
    output,
    authorize,
    result = 'structured',
    timeoutMs = 10_000,
  } = spec
  if (
    typeof name !== 'string' ||
    typeof input?.strict !== 'function' ||
    typeof output?.safeParse !== 'function' ||
    typeof spec.client?.callTool !== 'function' ||
    (spec.clientVersion !== undefined && ![1, 2].includes(spec.clientVersion)) ||
    typeof remoteName !== 'string' ||
    !/^[a-zA-Z0-9_.-]{1,128}$/.test(remoteName) ||
    typeof description !== 'string' ||
    !description.trim() ||
    typeof authorize !== 'function' ||
    !['structured', 'text', 'json'].includes(result) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  )
    throw new AppError('INVALID_INPUT', 'Invalid MCP tool policy')

  const call = bind(spec)
  const business = tool<I, O>({
    name,
    description,
    input,
    output,
    async authorize(who, args) {
      // Keep the authorized arguments immutable across asynchronous access checks.
      for (const value of Object.values(args)) {
        if (typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value))
          throw new AppError('INVALID_INPUT')
      }
      if (Buffer.byteLength(JSON.stringify(args)) > maxBytes) throw new AppError('INVALID_INPUT')
      return authorize(who, Object.freeze(args))
    },
    async execute(args, { principal, signal, checkAccess }) {
      const request = { name: remoteName, arguments: { ...args } }
      const options = { signal, timeout: timeoutMs }
      let raw: unknown
      try {
        raw = await call(request, options)
      } catch {
        // Protocol and transport errors may contain server details or credentials.
        throw new AppError('TOOL_FAILED')
      }
      signal.throwIfAborted()
      if ((await authorize(principal, args)) !== true) throw new AppError('DENIED')
      await checkAccess?.()
      signal.throwIfAborted()
      // tool() parses this with the host's output schema before returning any text.
      return select(raw, result) as z.input<O>
    },
  })
  return {
    ...business,
    async invoke(args, context) {
      if (context.signal.aborted) throw new AppError('ABORTED')
      const controller = new AbortController()
      const signal = controller.signal
      // Bound the entire invocation even if a client ignores the MCP request signal.
      const abort = () => controller.abort()
      context.signal.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(abort, timeoutMs)
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new AppError('ABORTED')), { once: true })
      })
      try {
        return await Promise.race([business.invoke(args, { ...context, signal }), stopped])
      } catch (error) {
        if (signal.aborted) throw new AppError('ABORTED')
        throw new AppError(error instanceof AppError ? error.code : 'TOOL_FAILED')
      } finally {
        clearTimeout(timer)
        context.signal.removeEventListener('abort', abort)
      }
    },
  }
}
