import { z } from 'zod'
import type { Client } from '@modelcontextprotocol/client'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { mcpTool, type McpClient } from './mcp.js'

/**
 * MCP extensions configured in dsh.extensions.json.
 *
 * A JSON file cannot carry code, so every tool is gated by the declarative
 * allow policy below (tenants default to ["local"], optional users further
 * narrow it). Production hosts that need per-argument grants or custom
 * authorization should call mcpTool() directly with programmatic tools.
 *
 * Connections are opened at load time only to discover and validate the
 * configured remote tools; each tool invocation reconnects, calls, and closes.
 * That keeps no child process or socket alive after load or after a call.
 * `result` defaults to "text" because most MCP servers return one text block;
 * set "structured" for servers that return structuredContent (required to
 * match the configured output schema).
 */

const idPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
const localNamePattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const remoteNamePattern = /^[a-zA-Z0-9_.-]{1,128}$/
const envKeyPattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/
const headerValuePattern = /^[\t\x20-\x7e\x80-\xff]*$/
const maxArgs = 128
const maxTools = 64
const maxEnv = 64
const maxHeaders = 64
const mcpProbeTimeoutMs = 15_000
const mcpMaxToolPages = 100
const mcpMaxRemoteTools = 512

function nonblank(max: number) {
  return z.string().max(max).refine(value => value.trim().length > 0, 'nonblank string required')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)
}

function allowedUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && isLoopback(url.hostname)
}

const envSchema = z
  .record(z.string(), z.string().max(4096))
  .refine(
    value =>
      Object.keys(value).length <= maxEnv &&
      Object.entries(value).every(
        ([name, item]) => envKeyPattern.test(name) && !item.includes('\u0000'),
      ),
    'invalid environment',
  )

const headersSchema = z
  .record(z.string(), z.string().max(8192))
  .refine(
    value =>
      Object.keys(value).length <= maxHeaders &&
      Object.entries(value).every(
        ([name, item]) => headerNamePattern.test(name) && headerValuePattern.test(item),
      ),
    'invalid headers',
  )

const transportShape = {
  command: nonblank(1024).optional(),
  args: z.array(z.string().max(4096)).max(maxArgs).optional(),
  cwd: nonblank(4096).optional(),
  env: envSchema.optional(),
  url: z.string().max(4096).optional(),
  headers: headersSchema.optional(),
}

function validateTransport(
  value: {
    command?: string
    args?: string[]
    cwd?: string
    env?: Record<string, string>
    url?: string
    headers?: Record<string, string>
  },
  ctx: z.RefinementCtx,
): void {
  const stdio = value.command !== undefined
  const http = value.url !== undefined
  if (stdio === http) {
    ctx.addIssue({
      code: 'custom',
      message: 'Provide exactly one of command or url',
      path: ['command'],
    })
    return
  }
  if (http) {
    if (!allowedUrl(value.url!))
      ctx.addIssue({
        code: 'custom',
        message: 'MCP url must be HTTPS or loopback HTTP without credentials',
        path: ['url'],
      })
    for (const field of ['args', 'cwd', 'env'] as const)
      if (value[field] !== undefined)
        ctx.addIssue({
          code: 'custom',
          message: `${field} is only valid with command`,
          path: [field],
        })
  } else if (value.headers !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'headers is only valid with url', path: ['headers'] })
  }
}

/** Transport portion shared by a full MCP extension entry and `add mcp`. */
export const mcpTransportSchema = z.strictObject(transportShape).superRefine(validateTransport)

const mcpToolEntrySchema = z.strictObject({
  /** Local DSH tool name. The remote name never comes from the model. */
  name: z.string().regex(localNamePattern),
  remoteName: z.string().regex(remoteNamePattern),
  description: nonblank(2048).optional(),
  /** Default "text"; "structured" requires the server to return structuredContent. */
  result: z.enum(['structured', 'json', 'text']).default('text'),
  timeoutMs: z.number().int().min(1).max(2_147_483_647).optional(),
})

const allowSchema = z
  .strictObject({
    tenants: z.array(nonblank(128)).min(1).max(128).default(['local']),
    users: z.array(nonblank(128)).min(1).max(256).optional(),
  })
  .default({ tenants: ['local'] })

/** One strict, JSON-serializable MCP extension entry for dsh.extensions.json. */
export const mcpExtensionSchema = z
  .strictObject({
    id: z.string().regex(idPattern),
    ...transportShape,
    tools: z.array(mcpToolEntrySchema).min(1).max(maxTools),
    allow: allowSchema,
  })
  .superRefine((value, ctx) => {
    validateTransport(value, ctx)
    const names = new Set<string>()
    const remotes = new Set<string>()
    for (const [index, tool] of value.tools.entries()) {
      if (names.has(tool.name))
        ctx.addIssue({
          code: 'custom',
          message: 'Duplicate local tool name',
          path: ['tools', index, 'name'],
        })
      names.add(tool.name)
      if (remotes.has(tool.remoteName))
        ctx.addIssue({
          code: 'custom',
          message: 'Duplicate remote tool name',
          path: ['tools', index, 'remoteName'],
        })
      remotes.add(tool.remoteName)
    }
  })

export type McpExtensionConfig = z.infer<typeof mcpExtensionSchema>

/** A parsed transport, used by the loader and by `add mcp` discovery. */
export type McpTransportConfig = z.infer<typeof mcpTransportSchema>

/** One tool as reported by the remote MCP server's tools/list. */
export interface McpRemoteTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  outputSchema?: Record<string, unknown>
}

/** Connection details accepted by probeMcpTools; validated by callers. */
export interface McpTransportInput {
  command?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

function closeQuietly(client: Client, transport: { close(): Promise<void> }): Promise<void> {
  return Promise.allSettled([client.close(), transport.close()]).then(() => undefined)
}

/**
 * Load the MCP transport layer on first use. Importing the SDK root or running a
 * non-MCP agent must not pull @modelcontextprotocol/client into the process.
 */
async function mcpModules() {
  try {
    const [clientModule, stdioModule] = await Promise.all([
      import('@modelcontextprotocol/client'),
      import('@modelcontextprotocol/client/stdio'),
    ])
    return {
      Client: clientModule.Client,
      StreamableHTTPClientTransport: clientModule.StreamableHTTPClientTransport,
      StdioClientTransport: stdioModule.StdioClientTransport,
    }
  } catch {
    throw new AppError('NOT_CONFIGURED', 'MCP client unavailable')
  }
}

async function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) throw new AppError('ABORTED')
  let stop: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(new AppError('ABORTED'))
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([promise, stopped])
  } finally {
    if (stop) signal.removeEventListener('abort', stop)
  }
}

async function withClient<T>(
  input: McpTransportInput,
  run: (client: Client, signal?: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new AppError('ABORTED')
  const { Client, StreamableHTTPClientTransport, StdioClientTransport } = await mcpModules()
  if (signal?.aborted) throw new AppError('ABORTED')
  const client = new Client({ name: 'dsh-app-sdk', version: '1.0.0' })
  const transport =
    input.command !== undefined
      ? new StdioClientTransport({
          command: input.command,
          args: input.args,
          cwd: input.cwd,
          env: input.env,
          // Server stderr can contain operator or credential details; never forward it.
          stderr: 'ignore',
          maxBufferSize: 4 * 1024 * 1024,
        })
      : new StreamableHTTPClientTransport(new URL(input.url!), {
          requestInit: {
            ...(input.headers === undefined ? {} : { headers: input.headers }),
            ...(signal === undefined ? {} : { signal }),
          },
        })
  try {
    await abortable(
      client.connect(transport, {
        timeout: mcpProbeTimeoutMs,
        ...(signal === undefined ? {} : { signal }),
      }),
      signal,
    )
  } catch (error) {
    await closeQuietly(client, transport)
    if (error instanceof AppError && error.code === 'ABORTED') throw error
    if (signal?.aborted) throw new AppError('ABORTED')
    throw new AppError('NOT_CONFIGURED', 'MCP server unavailable')
  }
  try {
    if (signal?.aborted) throw new AppError('ABORTED')
    return await run(client, signal)
  } catch (error) {
    if (signal?.aborted) throw new AppError('ABORTED')
    throw error
  } finally {
    await closeQuietly(client, transport)
  }
}

async function listRemoteTools(client: Client, signal?: AbortSignal): Promise<McpRemoteTool[]> {
  const tools: McpRemoteTool[] = []
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < mcpMaxToolPages; page++) {
    let result
    try {
      result = await client.listTools(cursor === undefined ? undefined : { cursor }, {
        timeout: mcpProbeTimeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
    } catch {
      if (signal?.aborted) throw new AppError('ABORTED')
      throw new AppError('NOT_CONFIGURED', 'MCP server did not list tools')
    }
    const rows: unknown = result?.tools
    if (!Array.isArray(rows) || rows.length > mcpMaxRemoteTools - tools.length)
      throw new AppError('INVALID_INPUT', 'MCP tool list is invalid')
    for (const row of rows) {
      if (!isRecord(row)) throw new AppError('INVALID_INPUT', 'MCP tool list is invalid')
      const name = row.name
      if (
        typeof name !== 'string' ||
        name.length === 0 ||
        name.length > 128 ||
        name.trim() !== name ||
        seen.has(name)
      )
        throw new AppError('INVALID_INPUT', 'MCP tool list is invalid')
      seen.add(name)
      const description =
        typeof row.description === 'string' && row.description.trim() !== ''
          ? row.description.trim().slice(0, 2048)
          : undefined
      tools.push({
        name,
        description,
        inputSchema: isRecord(row.inputSchema) ? row.inputSchema : undefined,
        outputSchema: isRecord(row.outputSchema) ? row.outputSchema : undefined,
      })
    }
    const next = result?.nextCursor
    if (typeof next !== 'string' || next === '') return tools
    if (cursors.has(next))
      throw new AppError('INVALID_INPUT', 'MCP tool list did not advance')
    cursors.add(next)
    cursor = next
  }
  throw new AppError('INVALID_INPUT', 'MCP tool list is too large')
}

/**
 * Connect once, list every tool page, and close. Used by loadMcpExtensionTools
 * for allowlist validation and by `dsh-app add mcp` for discovery.
 * Transport errors never escape with server details.
 */
export async function probeMcpTools(
  transport: McpTransportInput,
  signal?: AbortSignal,
): Promise<McpRemoteTool[]> {
  const parsed = mcpTransportSchema.safeParse({
    command: transport.command,
    args: transport.args,
    cwd: transport.cwd,
    env: transport.env,
    url: transport.url,
    headers: transport.headers,
  })
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid MCP transport')
  return withClient(parsed.data, (client, runSignal) => listRemoteTools(client, runSignal), signal)
}

function inputFor(remote: McpRemoteTool): z.ZodObject {
  const raw = remote.inputSchema
  // A tool without parameters accepts an empty object; unknown keys are rejected.
  if (raw === undefined || Object.keys(raw).length === 0) return z.object({}).strict()
  if (raw.type !== 'object') throw new AppError('INVALID_INPUT', 'MCP tool input must be an object')
  let schema: z.ZodType
  try {
    schema = z.fromJSONSchema(raw as Parameters<typeof z.fromJSONSchema>[0])
  } catch {
    throw new AppError('INVALID_INPUT', 'Unsupported MCP tool input schema')
  }
  if (!(schema instanceof z.ZodObject))
    throw new AppError('INVALID_INPUT', 'MCP tool input must be an object')
  return schema.strict()
}

/** One tool invocation reconnects, calls, and closes; no connection outlives a call. */
function perCallClient(transport: McpTransportInput): McpClient {
  return {
    async callTool(request, options) {
      return withClient(
        transport,
        async (client) => {
          try {
            return await client.callTool(request, {
              signal: options.signal,
              timeout: options.timeout,
            })
          } catch {
            if (options.signal?.aborted) throw new AppError('ABORTED')
            throw new AppError('TOOL_FAILED')
          }
        },
        options.signal,
      )
    },
  }
}

function authorizeFor(allow: McpExtensionConfig['allow']) {
  const tenants = new Set(allow.tenants)
  const users = allow.users === undefined ? undefined : new Set(allow.users)
  return (who: Principal): boolean =>
    typeof who?.tenant === 'string' &&
    typeof who?.user === 'string' &&
    tenants.has(who.tenant) &&
    (users === undefined || users.has(who.user))
}

/**
 * Validate, connect, probe, and turn configured MCP entries into DSH business
 * tools. Any invalid entry, unavailable server, mismatched allowlist, or
 * unsupported schema fails the whole load before any tool is returned.
 */
export async function loadMcpExtensionTools(
  entries: readonly McpExtensionConfig[],
): Promise<BusinessTool[]> {
  try {
    return await load(entries)
  } catch (error) {
    // Keep a generic, allowlisted code even if an underlying caller threw a
    // foreign error; transport details must not leak through the loader.
    throw new AppError(
      error instanceof AppError && ['INVALID_INPUT', 'NOT_CONFIGURED', 'PLUGIN_CAPABILITY_MISSING', 'TOOL_FAILED'].includes(error.code)
        ? error.code
        : 'INVALID_INPUT',
    )
  }
}

async function load(entries: readonly McpExtensionConfig[]): Promise<BusinessTool[]> {
  if (!Array.isArray(entries)) throw new AppError('INVALID_INPUT', 'Invalid MCP configuration')
  const parsed: McpExtensionConfig[] = []
  for (const entry of entries) {
    const result = mcpExtensionSchema.safeParse(entry)
    if (!result.success) throw new AppError('INVALID_INPUT', 'Invalid MCP configuration')
    parsed.push(result.data)
  }

  const ids = new Set<string>()
  const names = new Set<string>()
  for (const entry of parsed) {
    if (ids.has(entry.id)) throw new AppError('INVALID_INPUT', 'Duplicate MCP extension id')
    ids.add(entry.id)
    for (const tool of entry.tools) {
      if (names.has(tool.name)) throw new AppError('INVALID_INPUT', 'Duplicate MCP tool name')
      names.add(tool.name)
    }
  }

  const tools: BusinessTool[] = []
  for (const entry of parsed) {
    const remote = await probeMcpTools(entry)
    const byName = new Map(remote.map(tool => [tool.name, tool]))
    const authorize = authorizeFor(entry.allow)
    const client = perCallClient(entry)
    for (const spec of entry.tools) {
      const found = byName.get(spec.remoteName)
      if (found === undefined)
        throw new AppError('PLUGIN_CAPABILITY_MISSING', 'MCP tool is not available: ' + spec.name)
      const description = spec.description ?? found.description ?? 'MCP tool ' + spec.remoteName
      // mcpTool builds the final schema validation and fail-closed dispatch. A
      // malformed derived schema raises INVALID_INPUT before anything is exposed.
      tools.push(
        mcpTool({
          client,
          name: spec.name,
          remoteName: spec.remoteName,
          description,
          input: inputFor(found),
          output: z.unknown(),
          authorize,
          result: spec.result,
          ...(spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }),
        }),
      )
    }
  }
  return tools
}

// Exported for add mcp and tests so naming and description rules stay shared.
export const mcpNaming = {
  idPattern,
  localNamePattern,
  remoteNamePattern,
}
