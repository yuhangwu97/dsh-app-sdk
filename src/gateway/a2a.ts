/**
 * Agent2Agent (A2A) protocol surface for the SDK gateway: Agent Card, JSON-RPC 2.0
 * task lifecycle, SSE task/artifact streaming and structural push-notification config.
 *
 * This is an A2A-shaped structural implementation (Agent Card, message/send,
 * message/stream, tasks/get, tasks/cancel, push config) using node:http and the
 * SDK's AppError/Principal contracts. It has no DSH or network dependency and runs
 * an injectable runner, an SDK agent, or a HostModel-backed agent. Verify field
 * names and streaming semantics against the A2A specification revision you target.
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'

export type A2ATaskState =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'rejected'

export interface A2APart {
  kind: 'text'
  text: string
}

export interface A2AMessage {
  kind: 'message'
  role: 'user' | 'agent'
  parts: A2APart[]
  messageId?: string
  taskId?: string
  contextId?: string
}

export interface A2AArtifact {
  artifactId: string
  name?: string
  parts: A2APart[]
}

export interface A2ATaskStatus {
  state: A2ATaskState
  timestamp: string
  /** Fixed code/message; never raw tool args, secrets or stack traces. */
  message?: string
}

export interface A2ATask {
  kind: 'task'
  id: string
  contextId: string
  status: A2ATaskStatus
  artifacts: A2AArtifact[]
  history: A2AMessage[]
}

export interface A2AStatusUpdateEvent {
  kind: 'status-update'
  taskId: string
  contextId: string
  status: A2ATaskStatus
  final: boolean
}

export interface A2AArtifactUpdateEvent {
  kind: 'artifact-update'
  taskId: string
  contextId: string
  artifact: A2AArtifact
  append?: boolean
  lastChunk?: boolean
}

export type A2AStreamEvent = A2AStatusUpdateEvent | A2AArtifactUpdateEvent

export interface A2APushNotificationConfig {
  url: string
  /** Bearer token for the push receiver; never returned, audited or included in errors. */
  token?: string
  authentication?: { schemes: string[] }
}

export interface A2ASkill {
  id: string
  name: string
  description: string
  tags?: string[]
  examples?: string[]
  inputModes?: string[]
  outputModes?: string[]
}

export interface A2AAgentCard {
  name: string
  description: string
  url: string
  version: string
  capabilities: { streaming: boolean; pushNotifications: boolean }
  defaultInputModes: string[]
  defaultOutputModes: string[]
  skills: A2ASkill[]
  securitySchemes?: { bearer: { type: 'http'; scheme: 'bearer'; bearerFormat?: string } }
  security?: { bearer: string[] }[]
  provider?: { organization: string; url: string }
  documentationUrl?: string
}

export interface A2ARunContext {
  principal: Principal
  taskId: string
  contextId: string
  signal: AbortSignal
  /** For message/stream only: emit task status/artifact events. No-op for message/send. */
  emit(event: A2AStreamEvent): Promise<void>
}

export type A2ARunResult = string | { text?: string; artifacts?: readonly A2AArtifact[] }

export interface A2AAgent {
  run(input: string, who?: Principal, signal?: AbortSignal): Promise<{ text: string }>
}

export interface A2AServerOptions {
  name: string
  description: string
  version?: string
  /** Public RPC URL in the Agent Card; derived from listen() when omitted. */
  url?: string
  provider?: { organization: string; url: string }
  documentationUrl?: string
  skills?: readonly A2ASkill[]
  defaultInputModes?: readonly string[]
  defaultOutputModes?: readonly string[]
  streaming?: boolean
  pushNotifications?: boolean
  /** Host authentication; return null/throw for 401. Without it requests run as local/anonymous. */
  authenticate?: (req: IncomingMessage) => Principal | null | Promise<Principal | null>
  /** Optional host authorization for a JSON-RPC method; false/throw returns 403 DENIED. */
  authorize?: (principal: Principal, method: string, params: unknown) => boolean | Promise<boolean>
  /** If set, only principals with this tenant are allowed. */
  tenant?: string
  /** Injectable runner; receives the text input and task context. */
  run?: (input: string, context: A2ARunContext) => Promise<A2ARunResult> | A2ARunResult
  /** SDK agent (for example createAgent(...)); used with agent.run(input, who, signal). */
  agent?: A2AAgent
  maxBodyBytes?: number
  maxInputBytes?: number
  maxOutputBytes?: number
  timeoutMs?: number
  maxTasks?: number
  maxStreamEvents?: number
  /** Injectable fetch for structural push-notification delivery; no real network required. */
  pushFetch?: typeof fetch
  cardPath?: string
  rpcPath?: string
}

export interface A2AListenResult {
  server: Server
  port: number
  url: string
  close(): Promise<void>
}

export interface A2AServer {
  readonly card: A2AAgentCard
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>
  listen(port?: number, host?: string): Promise<A2AListenResult>
}

interface TaskRecord {
  task: A2ATask
  owner: Principal
  pushConfig?: A2APushNotificationConfig
  controller: AbortController
  cancelRequested: boolean
  running: boolean
}

const DEFAULT_CARD_PATH = '/.well-known/agent-card.json'
const DEFAULT_RPC_PATH = '/a2a'
const DEFAULT_MAX_BODY = 64 * 1024
const DEFAULT_MAX_INPUT = 64 * 1024
const DEFAULT_MAX_OUTPUT = 1024 * 1024
const DEFAULT_TIMEOUT = 60_000
const DEFAULT_MAX_TASKS = 500
const DEFAULT_MAX_STREAM_EVENTS = 200
const MAX_PARTS = 32
const MAX_ARTIFACTS = 8
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const PART_TEXT_MAX = 64 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nowIso(): string {
  return new Date().toISOString()
}

function codeOf(error: unknown): string {
  return error instanceof AppError ? error.code : 'RUNTIME_FAILED'
}

function validateId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value))
    throw new AppError('INVALID_INPUT', label)
  return value
}

function validateString(value: unknown, max: number, label: string, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || /[\u0000-\u001f\u007f]/.test(value))
    throw new AppError('INVALID_INPUT', label)
  return value
}

function validateStringList(value: unknown, maxItems: number, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > maxItems) throw new AppError('INVALID_INPUT', label)
  const result: string[] = []
  for (const item of value) {
    const text = validateString(item, 256, label)
    if (!result.includes(text)) result.push(text)
  }
  return result
}

function validatePart(value: unknown): A2APart {
  if (!isPlainObject(value)) throw new AppError('INVALID_INPUT', 'part')
  const kind = value.kind ?? value.type
  if (kind !== 'text' || typeof value.text !== 'string' || value.text.length > PART_TEXT_MAX || value.text.includes('\u0000'))
    throw new AppError('INVALID_INPUT', 'part')
  return { kind: 'text', text: value.text }
}

function validateParts(value: unknown): { parts: A2APart[]; text: string } {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PARTS)
    throw new AppError('INVALID_INPUT', 'parts')
  const parts = value.map(validatePart)
  return { parts, text: parts.map((part) => part.text).join('') }
}

function validateArtifact(value: unknown, maxOutputBytes: number): A2AArtifact {
  if (!isPlainObject(value)) throw new AppError('INVALID_OUTPUT', 'artifact')
  const artifactId = validateId(value.artifactId, 'artifact')
  const name = value.name === undefined ? undefined : validateString(value.name, 128, 'artifact')
  const { parts, text } = validateParts(value.parts)
  if (Buffer.byteLength(text, 'utf8') > maxOutputBytes) throw new AppError('INVALID_OUTPUT', 'artifact')
  return { artifactId, ...(name !== undefined && { name }), parts }
}

function validatePushConfig(value: unknown): A2APushNotificationConfig {
  if (!isPlainObject(value)) throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
  if (Object.keys(value).some((key) => !['url', 'token', 'authentication'].includes(key)))
    throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
  if (typeof value.url !== 'string' || !value.url.trim() || value.url.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value.url))
    throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
  let url: URL
  try {
    url = new URL(value.url)
  } catch {
    throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.hash)
    throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
  let token: string | undefined
  if (value.token !== undefined) {
    if (typeof value.token !== 'string' || !value.token.trim() || value.token.length > 4096 || /[\r\n\u0000\u0001-\u001f\u007f]/.test(value.token))
      throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
    token = value.token
  }
  let authentication: { schemes: string[] } | undefined
  if (value.authentication !== undefined) {
    if (!isPlainObject(value.authentication) || !Array.isArray(value.authentication.schemes) || value.authentication.schemes.length < 1 || value.authentication.schemes.length > 8 ||
        value.authentication.schemes.some((scheme) => typeof scheme !== 'string' || !scheme.trim() || scheme.length > 64 || /[\u0000-\u001f\u007f]/.test(scheme)))
      throw new AppError('INVALID_INPUT', 'pushNotificationConfig')
    authentication = { schemes: [...value.authentication.schemes] }
  }
  return { url: url.href, ...(token !== undefined && { token }), ...(authentication !== undefined && { authentication }) }
}

function validateSkills(value: unknown): A2ASkill[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16) throw new AppError('INVALID_INPUT', 'skills')
  const skills: A2ASkill[] = []
  const ids = new Set<string>()
  for (const raw of value) {
    if (!isPlainObject(raw)) throw new AppError('INVALID_INPUT', 'skills')
    const id = validateString(raw.id, 128, 'skills')
    if (ids.has(id)) throw new AppError('INVALID_INPUT', 'skills')
    ids.add(id)
    skills.push({
      id,
      name: validateString(raw.name, 128, 'skills'),
      description: validateString(raw.description, 1024, 'skills'),
      ...(raw.tags !== undefined && { tags: validateStringList(raw.tags, 16, 'skills') }),
      ...(raw.examples !== undefined && { examples: validateStringList(raw.examples, 16, 'skills') }),
      ...(raw.inputModes !== undefined && { inputModes: validateStringList(raw.inputModes, 8, 'skills') }),
      ...(raw.outputModes !== undefined && { outputModes: validateStringList(raw.outputModes, 8, 'skills') }),
    })
  }
  return skills
}

function cardSecuritySchemes(hasAuth: boolean): Pick<A2AAgentCard, 'securitySchemes' | 'security'> {
  if (!hasAuth) return {}
  return {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    security: [{ bearer: [] }],
  }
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

function rpcError(id: unknown, code: number, message: string, sdkCode?: string): Record<string, unknown> {
  const safeId = typeof id === 'string' || typeof id === 'number' ? id : null
  return {
    jsonrpc: '2.0',
    id: safeId,
    error: { code, message, ...(sdkCode !== undefined && { data: { code: sdkCode } }) },
  }
}

function sdkError(id: unknown, code: string): Record<string, unknown> {
  return rpcError(id, -32000, code, code)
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

function validateMessageParams(value: unknown, maxInputBytes: number): {
  text: string
  contextId?: string
  taskId?: string
  pushConfig?: A2APushNotificationConfig
} {
  if (!isPlainObject(value)) throw new AppError('INVALID_INPUT', 'params')
  if (Object.keys(value).some((key) => !['message', 'configuration', 'metadata'].includes(key)))
    throw new AppError('INVALID_INPUT', 'params')
  const message = value.message
  if (!isPlainObject(message)) throw new AppError('INVALID_INPUT', 'message')
  if (message.role !== undefined && message.role !== 'user') throw new AppError('INVALID_INPUT', 'message')
  if (message.parts === undefined) throw new AppError('INVALID_INPUT', 'message')
  const { text } = validateParts(message.parts)
  if (!text.trim() || Buffer.byteLength(text, 'utf8') > maxInputBytes) throw new AppError('INVALID_INPUT', 'message')
  let contextId: string | undefined
  if (message.contextId !== undefined) contextId = validateId(message.contextId, 'contextId')
  let taskId: string | undefined
  if (message.taskId !== undefined) taskId = validateId(message.taskId, 'taskId')
  let pushConfig: A2APushNotificationConfig | undefined
  if (value.configuration !== undefined) {
    if (!isPlainObject(value.configuration)) throw new AppError('INVALID_INPUT', 'configuration')
    if (Object.keys(value.configuration).some((key) => !['acceptedOutputModes', 'historyLength', 'pushNotificationConfig'].includes(key)))
      throw new AppError('INVALID_INPUT', 'configuration')
    if (value.configuration.pushNotificationConfig !== undefined)
      pushConfig = validatePushConfig(value.configuration.pushNotificationConfig)
  }
  return { text, ...(contextId !== undefined && { contextId }), ...(taskId !== undefined && { taskId }), ...(pushConfig !== undefined && { pushConfig }) }
}

function validateTaskId(value: unknown): string {
  if (!isPlainObject(value) || Object.keys(value).some((key) => key !== 'id' && key !== 'historyLength'))
    throw new AppError('INVALID_INPUT', 'params')
  return validateId(value.id, 'id')
}

export function createA2AServer(options: A2AServerOptions): A2AServer {
  if (!isPlainObject(options)) throw new AppError('INVALID_INPUT', 'Invalid A2A options')
  const allowed = new Set([
    'name', 'description', 'version', 'url', 'provider', 'documentationUrl', 'skills', 'defaultInputModes',
    'defaultOutputModes', 'streaming', 'pushNotifications', 'authenticate', 'authorize', 'tenant', 'run', 'agent',
    'maxBodyBytes', 'maxInputBytes', 'maxOutputBytes', 'timeoutMs', 'maxTasks', 'maxStreamEvents', 'pushFetch',
    'cardPath', 'rpcPath',
  ])
  if (Object.keys(options).some((key) => !allowed.has(key))) throw new AppError('INVALID_INPUT', 'Invalid A2A options')
  const name = validateString(options.name, 128, 'name')
  const description = validateString(options.description, 1024, 'description')
  const version = options.version === undefined ? '1.0.0' : validateString(options.version, 64, 'version')
  if (options.run !== undefined && typeof options.run !== 'function') throw new AppError('INVALID_INPUT', 'Invalid A2A runner')
  if (options.agent !== undefined && (!isPlainObject(options.agent) || typeof options.agent.run !== 'function'))
    throw new AppError('INVALID_INPUT', 'Invalid A2A agent')
  if (options.run === undefined && options.agent === undefined) throw new AppError('NOT_CONFIGURED', 'A2A runner')
  if (options.authenticate !== undefined && typeof options.authenticate !== 'function') throw new AppError('INVALID_INPUT', 'Invalid A2A authenticate')
  if (options.authorize !== undefined && typeof options.authorize !== 'function') throw new AppError('INVALID_INPUT', 'Invalid A2A authorize')
  if (options.pushFetch !== undefined && typeof options.pushFetch !== 'function') throw new AppError('INVALID_INPUT', 'Invalid A2A pushFetch')
  if (options.tenant !== undefined) validateString(options.tenant, 256, 'tenant')
  const maxBodyBytes = options.maxBodyBytes === undefined ? DEFAULT_MAX_BODY : options.maxBodyBytes
  const maxInputBytes = options.maxInputBytes === undefined ? DEFAULT_MAX_INPUT : options.maxInputBytes
  const maxOutputBytes = options.maxOutputBytes === undefined ? DEFAULT_MAX_OUTPUT : options.maxOutputBytes
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT : options.timeoutMs
  const maxTasks = options.maxTasks === undefined ? DEFAULT_MAX_TASKS : options.maxTasks
  const maxStreamEvents = options.maxStreamEvents === undefined ? DEFAULT_MAX_STREAM_EVENTS : options.maxStreamEvents
  for (const [value, min, max, label] of [
    [maxBodyBytes, 1024, 1024 * 1024, 'maxBodyBytes'],
    [maxInputBytes, 128, 1024 * 1024, 'maxInputBytes'],
    [maxOutputBytes, 256, 4 * 1024 * 1024, 'maxOutputBytes'],
    [timeoutMs, 100, 300_000, 'timeoutMs'],
    [maxTasks, 1, 10_000, 'maxTasks'],
    [maxStreamEvents, 1, 10_000, 'maxStreamEvents'],
  ] as const) {
    if (!Number.isInteger(value) || value < min || value > max) throw new AppError('INVALID_INPUT', label)
  }
  const cardPath = options.cardPath ?? DEFAULT_CARD_PATH
  const rpcPath = options.rpcPath ?? DEFAULT_RPC_PATH
  for (const [path, label] of [[cardPath, 'cardPath'], [rpcPath, 'rpcPath']] as const) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.length > 256 || /[\s\u0000-\u001f\u007f]/.test(path))
      throw new AppError('INVALID_INPUT', label)
  }
  const skills = options.skills === undefined
    ? [{ id: 'default', name, description, tags: ['sdk-agent'] }]
    : validateSkills(options.skills)
  if (skills.length === 0) throw new AppError('INVALID_INPUT', 'skills')
  const defaultInputModes = options.defaultInputModes === undefined ? ['text/plain'] : validateStringList(options.defaultInputModes, 8, 'defaultInputModes')
  const defaultOutputModes = options.defaultOutputModes === undefined ? ['text/plain'] : validateStringList(options.defaultOutputModes, 8, 'defaultOutputModes')
  if (!defaultInputModes.length || !defaultOutputModes.length) throw new AppError('INVALID_INPUT', 'input/output modes')
  const provider = options.provider === undefined
    ? undefined
    : (() => {
        if (!isPlainObject(options.provider) || typeof options.provider.organization !== 'string' || !options.provider.organization.trim() ||
            typeof options.provider.url !== 'string' || !options.provider.url.trim())
          throw new AppError('INVALID_INPUT', 'provider')
        return { organization: options.provider.organization.slice(0, 256), url: options.provider.url.slice(0, 1024) }
      })()
  if (options.documentationUrl !== undefined && typeof options.documentationUrl !== 'string') throw new AppError('INVALID_INPUT', 'documentationUrl')
  if (options.url !== undefined && (typeof options.url !== 'string' || !options.url.trim())) throw new AppError('INVALID_INPUT', 'url')
  let baseUrl: string | null = null
  function card(): A2AAgentCard {
    const rpcUrl = options.url ?? (baseUrl === null ? 'http://127.0.0.1' + rpcPath : baseUrl + rpcPath)
    return {
      name,
      description,
      url: rpcUrl,
      version,
      capabilities: { streaming: options.streaming !== false, pushNotifications: options.pushNotifications !== false },
      defaultInputModes: [...defaultInputModes],
      defaultOutputModes: [...defaultOutputModes],
      skills: skills.map((skill) => ({ ...skill, ...(skill.tags && { tags: [...skill.tags] }), ...(skill.examples && { examples: [...skill.examples] }), ...(skill.inputModes && { inputModes: [...skill.inputModes] }), ...(skill.outputModes && { outputModes: [...skill.outputModes] }) })),
      ...cardSecuritySchemes(options.authenticate !== undefined),
      ...(provider && { provider }),
      ...(options.documentationUrl !== undefined && { documentationUrl: options.documentationUrl }),
    }
  }
  const tasks = new Map<string, TaskRecord>()

  function snapshot(record: TaskRecord, historyLength?: number): A2ATask {
    const task: A2ATask = {
      kind: 'task',
      id: record.task.id,
      contextId: record.task.contextId,
      status: { ...record.task.status },
      artifacts: record.task.artifacts.map((artifact) => ({ ...artifact, parts: artifact.parts.map((part) => ({ ...part })) })),
      history: record.task.history.map((message) => ({
        ...message,
        parts: message.parts.map((part) => ({ ...part })),
      })),
    }
    if (historyLength !== undefined) task.history = historyLength <= 0 ? [] : task.history.slice(-historyLength)
    return task
  }

  function prune(): void {
    while (tasks.size >= maxTasks) {
      let victim: [string, TaskRecord] | undefined
      for (const entry of tasks) {
        if (!entry[1].running && entry[1].task.status.state !== 'working') { victim = entry; break }
      }
      if (!victim) throw new AppError('TENANT_BUSY', 'A2A task limit')
      tasks.delete(victim[0])
    }
  }

  function taskAccess(record: TaskRecord, principal: Principal): void {
    if (record.owner.tenant !== principal.tenant || record.owner.user !== principal.user)
      throw new AppError('DENIED', 'task')
  }

  function findTask(id: unknown, principal: Principal): TaskRecord {
    const taskId = validateId(id, 'id')
    const record = tasks.get(taskId)
    if (!record) throw new AppError('NOT_FOUND', 'task')
    taskAccess(record, principal)
    return record
  }

  function normalizeResult(result: A2ARunResult, maxOutputBytes: number): { text: string; artifacts: A2AArtifact[]; state?: A2ATaskState; message?: string } {
    if (typeof result === 'string') {
      if (Buffer.byteLength(result, 'utf8') > maxOutputBytes) throw new AppError('INVALID_OUTPUT', 'output')
      return { text: result, artifacts: [{ artifactId: 'artifact-1', name: 'response', parts: [{ kind: 'text', text: result }] }] }
    }
    if (!isPlainObject(result)) throw new AppError('INVALID_OUTPUT', 'output')
    const raw = result as Record<string, unknown>
    let text = ''
    if (raw.text !== undefined) {
      if (typeof raw.text !== 'string' || Buffer.byteLength(raw.text, 'utf8') > maxOutputBytes)
        throw new AppError('INVALID_OUTPUT', 'output')
      text = raw.text
    }
    const artifacts: A2AArtifact[] = []
    if (raw.artifacts !== undefined) {
      if (!Array.isArray(raw.artifacts) || raw.artifacts.length > MAX_ARTIFACTS)
        throw new AppError('INVALID_OUTPUT', 'output')
      let total = 0
      for (const item of raw.artifacts) {
        const artifact = validateArtifact(item, maxOutputBytes)
        total += artifact.parts.reduce((sum, part) => sum + Buffer.byteLength(part.text, 'utf8'), 0)
        if (total > maxOutputBytes) throw new AppError('INVALID_OUTPUT', 'output')
        artifacts.push(artifact)
      }
    }
    if (!artifacts.length && text) artifacts.push({ artifactId: 'artifact-1', name: 'response', parts: [{ kind: 'text', text }] })
    let state: A2ATaskState | undefined
    if (raw.state === 'input-required' || raw.state === 'rejected') state = raw.state
    let message: string | undefined
    if (raw.message !== undefined && typeof raw.message === 'string' && raw.message.trim())
      message = raw.message.trim().slice(0, 256)
    return { text, artifacts, ...(state !== undefined && { state }), ...(message !== undefined && { message }) }
  }

  async function deliverPush(record: TaskRecord): Promise<void> {
    const config = record.pushConfig
    if (!config || !options.pushFetch) return
    const task = snapshot(record)
    try {
      await options.pushFetch(config.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.token !== undefined && { authorization: 'Bearer ' + config.token }),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'tasks/pushNotification',
          params: { taskId: task.id, contextId: task.contextId, status: task.status, artifacts: task.artifacts },
        }),
      })
    } catch {
      /* push delivery is best-effort and never changes the task result */
    }
  }

  function runner(input: string, context: A2ARunContext): Promise<A2ARunResult> | A2ARunResult {
    if (options.run) return options.run(input, context)
    return options.agent!.run(input, context.principal, context.signal).then((result) => ({ text: result.text }))
  }

  async function executeTask(record: TaskRecord, principal: Principal, emit?: (event: A2AStreamEvent) => Promise<void>): Promise<A2ATask> {
    const task = record.task
    record.running = true
    task.status = { state: 'working', timestamp: nowIso() }
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), timeoutMs)
    const signal = AbortSignal.any([record.controller.signal, timeout.signal])
    let eventCount = 0
    const safeEmit = async (event: A2AStreamEvent): Promise<void> => {
      if (!emit) return
      if (eventCount >= maxStreamEvents) return
      eventCount += 1
      if (event.kind === 'status-update')
        await emit({ kind: 'status-update', taskId: task.id, contextId: task.contextId, status: { ...event.status }, final: event.final === true })
      else if (event.kind === 'artifact-update') {
        const artifact = validateArtifact(event.artifact, maxOutputBytes)
        await emit({ kind: 'artifact-update', taskId: task.id, contextId: task.contextId, artifact, ...(event.append === true && { append: true }), ...(event.lastChunk === true && { lastChunk: true }) })
      }
    }
    try {
      const result = await runner(task.history[0].parts.map((part) => part.text).join(''), {
        principal,
        taskId: task.id,
        contextId: task.contextId,
        signal,
        emit: safeEmit,
      })
      if (record.cancelRequested || record.controller.signal.aborted) {
        if (task.status.state !== 'canceled') {
          task.status = { state: 'canceled', timestamp: nowIso(), message: 'Canceled' }
        }
        return snapshot(record)
      }
      const normalized = normalizeResult(result, maxOutputBytes)
      if (normalized.state !== undefined) {
        task.status = { state: normalized.state, timestamp: nowIso(), ...(normalized.message !== undefined && { message: normalized.message }) }
        if (normalized.state === 'input-required' && normalized.message !== undefined) {
          task.history.push({ kind: 'message', role: 'agent', parts: [{ kind: 'text', text: normalized.message }], messageId: randomUUID(), taskId: task.id, contextId: task.contextId })
        }
      } else {
        task.status = { state: 'completed', timestamp: nowIso() }
        task.artifacts = normalized.artifacts
        task.history.push({ kind: 'message', role: 'agent', parts: [{ kind: 'text', text: normalized.text }], messageId: randomUUID(), taskId: task.id, contextId: task.contextId })
      }
      return snapshot(record)
    } catch (error) {
      if (record.cancelRequested || task.status.state === 'canceled') {
        task.status = { state: 'canceled', timestamp: nowIso(), message: 'Canceled' }
      } else if (timeout.signal.aborted) {
        task.status = { state: 'failed', timestamp: nowIso(), message: 'ABORTED' }
      } else {
        task.status = { state: 'failed', timestamp: nowIso(), message: codeOf(error) }
      }
      return snapshot(record)
    } finally {
      clearTimeout(timer)
      record.running = false
      record.task.status = task.status
      record.task.artifacts = task.artifacts
      record.task.history = task.history
    }
  }

  async function finalizePush(record: TaskRecord): Promise<void> {
    if (record.pushConfig) await deliverPush(record)
  }

  function createTask(principal: Principal, text: string, contextId?: string, pushConfig?: A2APushNotificationConfig): TaskRecord {
    prune()
    const id = randomUUID()
    const cid = contextId ?? randomUUID()
    const message: A2AMessage = {
      kind: 'message',
      role: 'user',
      parts: [{ kind: 'text', text }],
      messageId: randomUUID(),
      taskId: id,
      contextId: cid,
    }
    const record: TaskRecord = {
      task: {
        kind: 'task',
        id,
        contextId: cid,
        status: { state: 'submitted', timestamp: nowIso() },
        artifacts: [],
        history: [message],
      },
      owner: { ...principal },
      ...(pushConfig && { pushConfig }),
      controller: new AbortController(),
      cancelRequested: false,
      running: false,
    }
    tasks.set(id, record)
    return record
  }

  async function dispatch(
    method: string,
    params: unknown,
    principal: Principal,
    res: ServerResponse,
    requestId: unknown,
    isStream: boolean,
  ): Promise<void> {
    if (method === 'message/send') {
      const parsed = validateMessageParams(params, maxInputBytes)
      const contextId = parsed.contextId ?? (parsed.taskId !== undefined ? (() => {
        const existing = tasks.get(parsed.taskId!)
        if (!existing) throw new AppError('NOT_FOUND', 'task')
        taskAccess(existing, principal)
        return existing.task.contextId
      })() : undefined)
      const record = createTask(principal, parsed.text, contextId, parsed.pushConfig)
      const task = await executeTask(record, principal)
      await finalizePush(record)
      json(res, 200, { jsonrpc: '2.0', id: requestId, result: task })
      return
    }
    if (method === 'message/stream') {
      const parsed = validateMessageParams(params, maxInputBytes)
      const contextId = parsed.contextId ?? (parsed.taskId !== undefined ? (() => {
        const existing = tasks.get(parsed.taskId!)
        if (!existing) throw new AppError('NOT_FOUND', 'task')
        taskAccess(existing, principal)
        return existing.task.contextId
      })() : undefined)
      const record = createTask(principal, parsed.text, contextId, parsed.pushConfig)
      if (res.writableEnded) return
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      const sendEvent = (event: A2AStreamEvent): void => {
        if (res.writableEnded) return
        res.write('event: ' + event.kind + '\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: requestId, result: event }) + '\n\n')
      }
      sendEvent({ kind: 'status-update', taskId: record.task.id, contextId: record.task.contextId, status: { ...record.task.status }, final: false })
      sendEvent({ kind: 'status-update', taskId: record.task.id, contextId: record.task.contextId, status: { state: 'working', timestamp: nowIso() }, final: false })
      const onClose = () => { if (!record.running) return; record.cancelRequested = true; record.controller.abort() }
      res.on('close', onClose)
      try {
        await executeTask(record, principal, async (event) => { sendEvent(event) })
      } finally {
        res.off('close', onClose)
      }
      if (record.cancelRequested && record.task.status.state !== 'canceled')
        record.task.status = { state: 'canceled', timestamp: nowIso(), message: 'Canceled' }
      if (record.task.status.state === 'completed' || record.task.status.state === 'input-required') {
        for (const artifact of record.task.artifacts)
          sendEvent({ kind: 'artifact-update', taskId: record.task.id, contextId: record.task.contextId, artifact, lastChunk: true })
      }
      sendEvent({ kind: 'status-update', taskId: record.task.id, contextId: record.task.contextId, status: { ...record.task.status }, final: true })
      await finalizePush(record)
      if (!res.writableEnded) res.end()
      return
    }
    if (method === 'tasks/get') {
      if (!isPlainObject(params) || Object.keys(params).some((key) => key !== 'id' && key !== 'historyLength'))
        throw new AppError('INVALID_INPUT', 'params')
      const record = findTask(params.id, principal)
      let historyLength: number | undefined
      if (params.historyLength !== undefined) {
        if (!Number.isInteger(params.historyLength) || (params.historyLength as number) < 0 || (params.historyLength as number) > 100)
          throw new AppError('INVALID_INPUT', 'historyLength')
        historyLength = params.historyLength as number
      }
      json(res, 200, { jsonrpc: '2.0', id: requestId, result: snapshot(record, historyLength) })
      return
    }
    if (method === 'tasks/cancel') {
      if (!isPlainObject(params) || Object.keys(params).some((key) => key !== 'id')) throw new AppError('INVALID_INPUT', 'params')
      const record = findTask(params.id, principal)
      if (record.task.status.state === 'completed' || record.task.status.state === 'failed' || record.task.status.state === 'rejected')
        throw new AppError('INVALID_INPUT', 'task')
      if (record.task.status.state === 'canceled') {
        json(res, 200, { jsonrpc: '2.0', id: requestId, result: snapshot(record) })
        return
      }
      record.cancelRequested = true
      record.controller.abort()
      record.task.status = { state: 'canceled', timestamp: nowIso(), message: 'Canceled' }
      json(res, 200, { jsonrpc: '2.0', id: requestId, result: snapshot(record) })
      return
    }
    if (method === 'tasks/pushNotificationConfig/set') {
      if (!isPlainObject(params) || Object.keys(params).some((key) => key !== 'taskId' && key !== 'pushNotificationConfig'))
        throw new AppError('INVALID_INPUT', 'params')
      const record = findTask(params.taskId, principal)
      if (record.task.status.state === 'completed' || record.task.status.state === 'failed' || record.task.status.state === 'canceled' || record.task.status.state === 'rejected')
        throw new AppError('INVALID_INPUT', 'task')
      const config = validatePushConfig(params.pushNotificationConfig)
      record.pushConfig = config
      json(res, 200, { jsonrpc: '2.0', id: requestId, result: { taskId: record.task.id, pushNotificationConfig: { url: config.url, ...(config.authentication && { authentication: config.authentication }) } } })
      return
    }
    if (method === 'tasks/pushNotificationConfig/get') {
      if (!isPlainObject(params) || Object.keys(params).some((key) => key !== 'taskId')) throw new AppError('INVALID_INPUT', 'params')
      const record = findTask(params.taskId, principal)
      json(res, 200, {
        jsonrpc: '2.0',
        id: requestId,
        result: record.pushConfig
          ? { taskId: record.task.id, pushNotificationConfig: { url: record.pushConfig.url, ...(record.pushConfig.authentication && { authentication: record.pushConfig.authentication }) } }
          : { taskId: record.task.id, pushNotificationConfig: null },
      })
      return
    }
    if (isStream && res.writableEnded) return
    throw new AppError('NOT_FOUND', 'method')
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === cardPath) {
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET', 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }))
          return
        }
        json(res, 200, card())
        return
      }
      if (url.pathname !== rpcPath) {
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
        res.end(JSON.stringify(sdkError(null, 'UNSUPPORTED_MEDIA_TYPE')))
        return
      }
      let principal: Principal
      if (options.authenticate) {
        let candidate: Principal | null
        try {
          candidate = await options.authenticate(req)
        } catch {
          candidate = null
        }
        if (!candidate) {
          json(res, 401, sdkError(null, 'UNAUTHORIZED'))
          return
        }
        try {
          principal = identity(candidate)
        } catch {
          json(res, 401, sdkError(null, 'UNAUTHORIZED'))
          return
        }
      } else {
        principal = identity({ tenant: options.tenant ?? 'local', user: 'local' })
      }
      if (options.tenant !== undefined && principal.tenant !== options.tenant) {
        json(res, 403, sdkError(null, 'DENIED'))
        return
      }
      let body: unknown
      try {
        const buffer = await readBody(req, maxBodyBytes)
        body = JSON.parse(buffer.toString('utf8'))
      } catch (error) {
        if (error instanceof AppError && error.code === 'BODY_TOO_LARGE') {
          json(res, 413, sdkError(null, 'BODY_TOO_LARGE'))
          return
        }
        json(res, 400, rpcError(null, -32700, 'Parse error'))
        return
      }
      if (!isPlainObject(body) || Array.isArray(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !body.method.trim() || body.method.length > 128) {
        json(res, 400, rpcError(isPlainObject(body) ? body.id : null, -32600, 'Invalid Request'))
        return
      }
      const requestId = body.id
      if (typeof requestId !== 'string' && typeof requestId !== 'number') {
        json(res, 400, rpcError(null, -32600, 'Invalid Request'))
        return
      }
      const method = body.method
      const params = body.params ?? {}
      if (params !== undefined && !isPlainObject(params)) {
        json(res, 200, rpcError(requestId, -32602, 'Invalid params'))
        return
      }
      const allowedMethods = new Set([
        'message/send', 'message/stream', 'tasks/get', 'tasks/cancel',
        'tasks/pushNotificationConfig/set', 'tasks/pushNotificationConfig/get',
      ])
      if (!allowedMethods.has(method)) {
        json(res, 200, rpcError(requestId, -32601, 'Method not found'))
        return
      }
      if (options.authorize) {
        let allowedMethod = false
        try {
          allowedMethod = (await options.authorize(principal, method, params)) === true
        } catch {
          allowedMethod = false
        }
        if (!allowedMethod) {
          json(res, 403, sdkError(requestId, 'DENIED'))
          return
        }
      }
      await dispatch(method, params, principal, res, requestId, method === 'message/stream')
    } catch (error) {
      if (error instanceof AppError) {
        if (error.code === 'INVALID_INPUT') {
          json(res, 200, rpcError(null, -32602, 'Invalid params', error.code))
          return
        }
        json(res, 200, sdkError(null, error.code))
        return
      }
      json(res, 500, sdkError(null, 'RUNTIME_FAILED'))
    }
  }

  return {
    get card() {
      return card()
    },
    handler,
    listen(port = 0, host = '127.0.0.1'): Promise<A2AListenResult> {
      return new Promise((resolvePromise, reject) => {
        const server = createServer((req, res) => { void handler(req, res) })
        server.once('error', reject)
        server.listen(port, host, () => {
          const address = server.address()
          if (!address || typeof address === 'string') {
            server.close()
            reject(new AppError('RUNTIME_FAILED', 'A2A listen'))
            return
          }
          if (options.url === undefined) baseUrl = 'http://' + host + ':' + address.port
          resolvePromise({
            server,
            port: address.port,
            url: options.url ?? (baseUrl + rpcPath),
            close: async () => {
              for (const record of tasks.values()) {
                if (record.running) {
                  record.cancelRequested = true
                  record.controller.abort()
                }
              }
              server.closeAllConnections?.()
              await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
            },
          })
        })
      })
    },
  }
}
