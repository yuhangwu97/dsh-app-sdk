/**
 * MCP server mode for the SDK gateway: expose SDK tools (and optional agent runs)
 * to MCP clients over hand-rolled JSON-RPC 2.0 with an HTTP handler and an
 * optional stdio transport. No @modelcontextprotocol/server dependency.
 *
 * Protocol surface: initialize, notifications/initialized, ping, tools/list,
 * tools/call. Tool input schemas are derived from the SDK's compiled tool
 * parameter map. Authorization and approval gates fail closed; a write tool that
 * still requires approval is returned as an MCP tool error (`isError: true`) and
 * never executed through a raw bypass. Verify protocol revision details against
 * the MCP specification version your client targets.
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createInterface } from 'node:readline'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { Context } from '../contracts/principal.js'

export interface McpAgentTool {
  name: string
  description?: string
  /** Agent input schema is fixed: { input: string }; extra arguments are rejected. */
  run(input: string, context: { principal: Principal; signal: AbortSignal }): Promise<string | { text: string }> | string | { text: string }
}

export interface McpServerOptions {
  name?: string
  version?: string
  /** SDK tools to expose; tool schemas derive from their compiled parameter maps. */
  tools: readonly BusinessTool[]
  /** Optional agent runs exposed as tools with `{ input: string }`. */
  agents?: readonly McpAgentTool[]
  tenant?: string
  /** Host authentication for HTTP; return null/throw for 401. Without it HTTP/stdio use a local principal. */
  authenticate?: (req: IncomingMessage) => Principal | null | Promise<Principal | null>
  /** Optional host authorization gate for tools/call; false/throw returns an MCP tool error DENIED. */
  authorize?: (principal: Principal, tool: string, args: Record<string, unknown>) => boolean | Promise<boolean>
  /** Optional extra approval gate for requiresApproval tools; false/throw returns an MCP tool error DENIED. */
  approve?: (principal: Principal, tool: string, args: Record<string, unknown>, context: { signal: AbortSignal }) => boolean | Promise<boolean>
  maxBodyBytes?: number
  maxArgsBytes?: number
  maxOutputBytes?: number
  timeoutMs?: number
  path?: string
}

export interface McpToolDescriptor {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface McpListenResult {
  server: Server
  port: number
  url: string
  close(): Promise<void>
}

export interface McpServer {
  readonly name: string
  readonly version: string
  readonly tools: readonly McpToolDescriptor[]
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>
  serveStdio(input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream): Promise<void>
  listen(port?: number, host?: string): Promise<McpListenResult>
}

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2024-11-05'] as const
const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0]
const DEFAULT_PATH = '/mcp'
const DEFAULT_MAX_BODY = 64 * 1024
const DEFAULT_MAX_ARGS = 32 * 1024
const DEFAULT_MAX_OUTPUT = 1024 * 1024
const DEFAULT_TIMEOUT = 60_000
const MAX_TOOLS = 100
const MAX_AGENTS = 20
const NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function codeOf(error: unknown): string {
  return error instanceof AppError ? error.code : 'TOOL_FAILED'
}

function rpcError(id: unknown, code: number, message: string, sdkCode?: string): Record<string, unknown> {
  const safeId = typeof id === 'string' || typeof id === 'number' ? id : null
  return {
    jsonrpc: '2.0',
    id: safeId,
    error: { code, message, ...(sdkCode !== undefined && { data: { code: sdkCode } }) },
  }
}

function toolResult(text: string, isError = false): Record<string, unknown> {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) {
      req.resume()
      throw new AppError('BODY_TOO_LARGE')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function nodeToJsonSchema(node: unknown): Record<string, unknown> {
  if (!isPlainObject(node)) throw new AppError('INVALID_INPUT', 'tool schema')
  if (typeof node.type !== 'string') throw new AppError('INVALID_INPUT', 'tool schema')
  const type: string = node.type
  const description = typeof node.description === 'string' ? { description: node.description } : {}
  if (type === 'object') {
    if (!isPlainObject(node.properties)) throw new AppError('INVALID_INPUT', 'tool schema')
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const [name, child] of Object.entries(node.properties)) {
      properties[name] = nodeToJsonSchema(child)
      if (isPlainObject(child) && child.required === true) required.push(name)
    }
    return {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
      ...description,
    }
  }
  if (type === 'array') {
    if (!isPlainObject(node.items)) throw new AppError('INVALID_INPUT', 'tool schema')
    return { type: 'array', items: nodeToJsonSchema(node.items), ...description }
  }
  if (!['string', 'integer', 'number', 'boolean'].includes(type)) throw new AppError('INVALID_INPUT', 'tool schema')
  return {
    type,
    ...description,
    ...(Array.isArray(node.enum) ? { enum: [...node.enum] } : {}),
    ...(node.const !== undefined ? { const: node.const } : {}),
  }
}

function parametersToJsonSchema(parameters: unknown): Record<string, unknown> {
  if (!isPlainObject(parameters)) throw new AppError('INVALID_INPUT', 'tool schema')
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [name, node] of Object.entries(parameters)) {
    properties[name] = nodeToJsonSchema(node)
    if (isPlainObject(node) && node.required === true) required.push(name)
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false }
}

function validateName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) throw new AppError('INVALID_INPUT', label)
  return value
}

function validateString(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    throw new AppError('INVALID_INPUT', label)
  return value
}

function validateArgs(value: unknown, maxArgsBytes: number): Record<string, unknown> {
  if (value === undefined) return {}
  if (!isPlainObject(value)) throw new AppError('INVALID_INPUT', 'arguments')
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    throw new AppError('INVALID_INPUT', 'arguments')
  }
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxArgsBytes)
    throw new AppError('INVALID_INPUT', 'arguments')
  return JSON.parse(text) as Record<string, unknown>
}

export function createMcpServer(options: McpServerOptions): McpServer {
  if (!isPlainObject(options)) throw new AppError('INVALID_INPUT', 'Invalid MCP server options')
  const allowed = new Set([
    'name', 'version', 'tools', 'agents', 'tenant', 'authenticate', 'authorize', 'approve',
    'maxBodyBytes', 'maxArgsBytes', 'maxOutputBytes', 'timeoutMs', 'path',
  ])
  if (Object.keys(options).some((key) => !allowed.has(key))) throw new AppError('INVALID_INPUT', 'Invalid MCP server options')
  const name = options.name === undefined ? 'dsh-app-sdk' : validateString(options.name, 128, 'name')
  const version = options.version === undefined ? '1.0.0' : validateString(options.version, 64, 'version')
  if (!Array.isArray(options.tools)) throw new AppError('INVALID_INPUT', 'Invalid MCP tools')
  if (options.tools.length > MAX_TOOLS) throw new AppError('INVALID_INPUT', 'Invalid MCP tools')
  if (options.agents !== undefined && (!Array.isArray(options.agents) || options.agents.length > MAX_AGENTS))
    throw new AppError('INVALID_INPUT', 'Invalid MCP agents')
  if (options.authenticate !== undefined && typeof options.authenticate !== 'function') throw new AppError('INVALID_INPUT', 'Invalid MCP authenticate')
  if (options.authorize !== undefined && typeof options.authorize !== 'function') throw new AppError('INVALID_INPUT', 'Invalid MCP authorize')
  if (options.approve !== undefined && typeof options.approve !== 'function') throw new AppError('INVALID_INPUT', 'Invalid MCP approve')
  if (options.tenant !== undefined) validateString(options.tenant, 256, 'tenant')
  const maxBodyBytes = options.maxBodyBytes === undefined ? DEFAULT_MAX_BODY : options.maxBodyBytes
  const maxArgsBytes = options.maxArgsBytes === undefined ? DEFAULT_MAX_ARGS : options.maxArgsBytes
  const maxOutputBytes = options.maxOutputBytes === undefined ? DEFAULT_MAX_OUTPUT : options.maxOutputBytes
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT : options.timeoutMs
  for (const [value, min, max, label] of [
    [maxBodyBytes, 1024, 1024 * 1024, 'maxBodyBytes'],
    [maxArgsBytes, 128, 1024 * 1024, 'maxArgsBytes'],
    [maxOutputBytes, 256, 4 * 1024 * 1024, 'maxOutputBytes'],
    [timeoutMs, 100, 300_000, 'timeoutMs'],
  ] as const) {
    if (!Number.isInteger(value) || value < min || value > max) throw new AppError('INVALID_INPUT', label)
  }
  const path = options.path ?? DEFAULT_PATH
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 256 || /[\s\u0000-\u001f\u007f]/.test(path))
    throw new AppError('INVALID_INPUT', 'path')

  const toolMap = new Map<string, BusinessTool>()
  for (const raw of options.tools) {
    if (!isPlainObject(raw) || typeof raw.invoke !== 'function') throw new AppError('INVALID_INPUT', 'Invalid MCP tools')
    const toolName = validateName(raw.name, 'tool')
    if (toolMap.has(toolName)) throw new AppError('INVALID_INPUT', 'Duplicate MCP tool')
    validateString(raw.description, 2048, 'tool')
    toolMap.set(toolName, raw as unknown as BusinessTool)
  }
  const agentMap = new Map<string, McpAgentTool>()
  for (const raw of options.agents ?? []) {
    if (!isPlainObject(raw) || typeof raw.run !== 'function') throw new AppError('INVALID_INPUT', 'Invalid MCP agents')
    const agentName = validateName(raw.name, 'agent')
    if (toolMap.has(agentName) || agentMap.has(agentName)) throw new AppError('INVALID_INPUT', 'Duplicate MCP tool')
    if (raw.description !== undefined) validateString(raw.description, 2048, 'agent')
    agentMap.set(agentName, raw as unknown as McpAgentTool)
  }
  if (toolMap.size + agentMap.size === 0) throw new AppError('INVALID_INPUT', 'MCP tools or agents are required')

  const descriptors: McpToolDescriptor[] = []
  for (const tool of toolMap.values()) {
    descriptors.push({ name: tool.name, description: tool.description, inputSchema: parametersToJsonSchema(tool.parameters) })
  }
  for (const agent of agentMap.values()) {
    descriptors.push({
      name: agent.name,
      description: agent.description ?? ('Run agent ' + agent.name),
      inputSchema: {
        type: 'object',
        properties: { input: { type: 'string', description: 'Input text for the agent run' } },
        required: ['input'],
        additionalProperties: false,
      },
    })
  }

  const defaultPrincipal = (): Principal => identity({ tenant: options.tenant ?? 'local', user: 'local' })
  const agentSchemas = new Set(agentMap.keys())

  async function checkAuth(req: IncomingMessage): Promise<{ principal?: Principal; status?: number; code?: string }> {
    if (!options.authenticate) {
      const principal = defaultPrincipal()
      if (options.tenant !== undefined && principal.tenant !== options.tenant) return { status: 403, code: 'DENIED' }
      return { principal }
    }
    let candidate: Principal | null
    try {
      candidate = await options.authenticate(req)
    } catch {
      candidate = null
    }
    if (!candidate) return { status: 401, code: 'UNAUTHORIZED' }
    let principal: Principal
    try {
      principal = identity(candidate)
    } catch {
      return { status: 401, code: 'UNAUTHORIZED' }
    }
    if (options.tenant !== undefined && principal.tenant !== options.tenant) return { status: 403, code: 'DENIED' }
    return { principal }
  }

  async function callAgent(agent: McpAgentTool, principal: Principal, args: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    if (Object.keys(args).some((key) => key !== 'input')) return toolResult('INVALID_INPUT', true)
    const input = args.input
    if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input, 'utf8') > maxArgsBytes)
      return toolResult('INVALID_INPUT', true)
    let allowed = true
    if (options.authorize) {
      try {
        allowed = (await options.authorize(principal, agent.name, { input })) === true
      } catch {
        allowed = false
      }
    }
    if (!allowed) return toolResult('DENIED', true)
    try {
      const result = await agent.run(input, { principal, signal })
      const text = typeof result === 'string' ? result : result.text
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxOutputBytes)
        return toolResult('INVALID_OUTPUT', true)
      return toolResult(text)
    } catch (error) {
      return toolResult(codeOf(error), true)
    }
  }

  async function callTool(tool: BusinessTool, principal: Principal, args: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    let allowed = true
    if (options.authorize) {
      try {
        allowed = (await options.authorize(principal, tool.name, args)) === true
      } catch {
        allowed = false
      }
    }
    if (!allowed) return toolResult('DENIED', true)
    if (tool.requiresApproval === true && options.approve) {
      let approved = false
      try {
        approved = (await options.approve(principal, tool.name, args, { signal })) === true
      } catch {
        approved = false
      }
      if (!approved) return toolResult('DENIED', true)
    }
    const context: Context = { principal, signal }
    try {
      const output = await tool.invoke(args, context)
      if (typeof output !== 'string') return toolResult('INVALID_OUTPUT', true)
      if (Buffer.byteLength(output, 'utf8') > maxOutputBytes) return toolResult('INVALID_OUTPUT', true)
      return toolResult(output)
    } catch (error) {
      return toolResult(codeOf(error), true)
    }
  }

  async function processMessage(body: unknown, principal: Principal): Promise<{ status: number; body?: unknown }> {
    if (!isPlainObject(body) || Array.isArray(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !body.method.trim() || body.method.length > 128)
      return { status: 400, body: rpcError(isPlainObject(body) ? body.id : null, -32600, 'Invalid Request') }
    const id = body.id
    const isNotification = id === undefined
    if (!isNotification && typeof id !== 'string' && typeof id !== 'number')
      return { status: 400, body: rpcError(null, -32600, 'Invalid Request') }
    const method = body.method
    const params = body.params
    if (params !== undefined && !isPlainObject(params)) return { status: 200, body: rpcError(id, -32602, 'Invalid params') }
    if (isNotification) {
      // JSON-RPC notifications never receive a response; accept MCP lifecycle notifications.
      if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method === 'notifications/progress') return { status: 202 }
      return { status: 202 }
    }
    if (method === 'initialize') {
      const requested = isPlainObject(params) && typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined
      const protocolVersion = requested !== undefined && (PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : LATEST_PROTOCOL
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name, version },
          },
        },
      }
    }
    if (method === 'ping') return { status: 200, body: { jsonrpc: '2.0', id, result: {} } }
    if (method === 'tools/list') return { status: 200, body: { jsonrpc: '2.0', id, result: { tools: descriptors } } }
    if (method === 'tools/call') {
      if (!isPlainObject(params)) return { status: 200, body: rpcError(id, -32602, 'Invalid params') }
      if (Object.keys(params).some((key) => key !== 'name' && key !== 'arguments'))
        return { status: 200, body: rpcError(id, -32602, 'Invalid params') }
      if (typeof params.name !== 'string' || !params.name.trim()) return { status: 200, body: rpcError(id, -32602, 'Invalid params') }
      const toolName = params.name
      let args: Record<string, unknown>
      try {
        args = validateArgs(params.arguments, maxArgsBytes)
      } catch {
        return { status: 200, body: { jsonrpc: '2.0', id, result: toolResult('INVALID_INPUT', true) } }
      }
      const agent = agentMap.get(toolName)
      const tool = toolMap.get(toolName)
      if (!agent && !tool) return { status: 200, body: rpcError(id, -32602, 'Unknown tool', 'NOT_FOUND') }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const result = agent
          ? await callAgent(agent, principal, args, controller.signal)
          : await callTool(tool!, principal, args, controller.signal)
        return { status: 200, body: { jsonrpc: '2.0', id, result } }
      } finally {
        clearTimeout(timer)
      }
    }
    if (method === 'resources/list' || method === 'resources/read' || method === 'prompts/list' || method === 'prompts/get')
      return { status: 200, body: rpcError(id, -32601, 'Method not found') }
    return { status: 200, body: rpcError(id, -32601, 'Method not found') }
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname !== path) {
        json(res, 404, { error: 'NOT_FOUND' })
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST', 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }))
        return
      }
      const contentType = String(req.headers['content-type'] ?? '')
      if (!/^application\/json\b/i.test(contentType)) {
        res.writeHead(415, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(rpcError(null, -32000, 'UNSUPPORTED_MEDIA_TYPE', 'UNSUPPORTED_MEDIA_TYPE')))
        return
      }
      const auth = await checkAuth(req)
      if (auth.status !== undefined) {
        json(res, auth.status, rpcError(null, -32000, auth.code ?? 'UNAUTHORIZED', auth.code))
        return
      }
      let body: unknown
      try {
        const buffer = await readBody(req, maxBodyBytes)
        body = JSON.parse(buffer.toString('utf8'))
      } catch (error) {
        if (error instanceof AppError && error.code === 'BODY_TOO_LARGE') {
          json(res, 413, rpcError(null, -32000, 'BODY_TOO_LARGE', 'BODY_TOO_LARGE'))
          return
        }
        json(res, 400, rpcError(null, -32700, 'Parse error'))
        return
      }
      const outcome = await processMessage(body, auth.principal!)
      if (outcome.status === 202 || outcome.body === undefined) {
        res.writeHead(outcome.status)
        res.end()
        return
      }
      json(res, outcome.status, outcome.body)
    } catch (error) {
      if (error instanceof AppError && error.code === 'BODY_TOO_LARGE') {
        json(res, 413, rpcError(null, -32000, 'BODY_TOO_LARGE', 'BODY_TOO_LARGE'))
        return
      }
      json(res, 400, rpcError(null, -32600, 'Invalid Request'))
    }
  }

  async function serveStdio(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
    const principal = defaultPrincipal()
    const rl = createInterface({ input })
    try {
      for await (const rawLine of rl) {
        const line = rawLine.trim()
        if (!line) continue
        let body: unknown
        try {
          body = JSON.parse(line)
        } catch {
          output.write(JSON.stringify(rpcError(null, -32700, 'Parse error')) + '\n')
          continue
        }
        const outcome = await processMessage(body, principal).catch(() => ({ status: 400, body: rpcError(null, -32600, 'Invalid Request') }))
        if (outcome.body !== undefined) output.write(JSON.stringify(outcome.body) + '\n')
      }
    } finally {
      rl.close()
    }
  }

  return {
    name,
    version,
    tools: descriptors,
    handler,
    serveStdio,
    listen(port = 0, host = '127.0.0.1'): Promise<McpListenResult> {
      return new Promise((resolvePromise, reject) => {
        const server = createServer((req, res) => { void handler(req, res) })
        server.once('error', reject)
        server.listen(port, host, () => {
          const address = server.address()
          if (!address || typeof address === 'string') {
            server.close()
            reject(new AppError('RUNTIME_FAILED', 'MCP listen'))
            return
          }
          resolvePromise({
            server,
            port: address.port,
            url: 'http://' + host + ':' + address.port + path,
            close: async () => {
              server.closeAllConnections?.()
              await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
            },
          })
        })
      })
    },
  }
}
