// Agent/prompt/workflow definitions, prompt rendering, and an in-memory/file
// definition registry with versions, CAS revisions, rollback and deterministic
// canary selection. Definitions contain no credentials/secrets; model objects in
// definitions are limited to HostModels (API keys belong in host options).
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { AppError } from '../contracts/errors.js'
import type { Model } from '../contracts/model.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { AgentOptions } from './agent.js'

type MaybePromise<T> = T | Promise<T>
type JsonRecord = Record<string, unknown>

export const DEFINITION_MAX_FILE_BYTES = 256 * 1024
export const INSTRUCTIONS_MAX_FILE_BYTES = 64 * 1024
export const REGISTRY_MAX_FILE_BYTES = 1024 * 1024
export const PROMPT_MAX_TEMPLATE_BYTES = 32 * 1024
export const PROMPT_MAX_OUTPUT_BYTES = 64 * 1024
export const PROMPT_MAX_PARTIAL_DEPTH = 8
export const INSTRUCTIONS_MAX_CHARS = 16_000

const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/
const VARIABLE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const STEP_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/
const SAFE_RELATIVE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/
const SECRET_KEY = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id)/i
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const TENANT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainObject(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function assertPlain(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
}

function checkKeys(value: object, allowed: readonly string[], detail: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(detail)
}

function bounded(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function boundedText(value: unknown, max: number, detail: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    invalid(detail)
  return value
}

function tenantName(value: unknown, detail: string): string {
  const tenant = bounded(value, 256, detail)
  if (!TENANT_NAME.test(tenant)) invalid(detail)
  return tenant
}

function optionalBounded(value: unknown, max: number, detail: string): string | undefined {
  if (value === undefined) return undefined
  return bounded(value, max, detail)
}

function versionOf(value: unknown, detail: string): string {
  const version = value === undefined ? '1.0.0' : bounded(value, 64, detail)
  if (!VERSION.test(version)) invalid(detail)
  return version
}

function jsonOnly(value: unknown, maxBytes: number, depth = 0): void {
  if (depth > 8) invalid('Definition metadata must be bounded JSON')
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return
  if (Array.isArray(value)) {
    if (value.length > 128) invalid('Definition metadata must be bounded JSON')
    for (const entry of value) jsonOnly(entry, maxBytes, depth + 1)
    return
  }
  if (!isPlainObject(value)) invalid('Definition metadata must be bounded JSON')
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) invalid('Definitions must not contain secrets')
    jsonOnly(entry, maxBytes, depth + 1)
  }
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    invalid('Definition metadata must be bounded JSON')
  }
  if (Buffer.byteLength(text) > maxBytes) invalid('Definition metadata must be bounded JSON')
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

export interface PromptMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface PromptDefinition {
  name: string
  version: string
  description?: string
  template?: string
  messages?: PromptMessage[]
  variables?: string[]
  partials?: Record<string, string>
  metadata?: JsonRecord
}

export type PromptInput = Omit<PromptDefinition, 'version'> & { version?: string }

function parseTemplateTokens(text: string, kind: 'template' | 'partial' | 'variable', detail: string): string[] {
  const tokens: string[] = []
  let index = 0
  while (true) {
    const open = text.indexOf('{{', index)
    const close = text.indexOf('}}', index)
    if (open === -1 && close === -1) break
    if (open === -1 || close === -1 || close < open) invalid(detail)
    const raw = text.slice(open + 2, close)
    if (/[{}]/.test(raw) || /[#/!=&^]/.test(raw.trimStart())) invalid(detail)
    const token = raw.trim()
    if (!token) invalid(detail)
    const isPartial = token.startsWith('>')
    const name = isPartial ? token.slice(1).trim() : token
    if (!VARIABLE.test(name)) invalid(detail)
    tokens.push((isPartial ? '>' : '') + name)
    index = close + 2
  }
  if (text.slice(index).includes('{{') || text.slice(index).includes('}}')) invalid(detail)
  return tokens
}

function validatePromptText(text: string, kind: 'template' | 'partial', prompt: PromptDefinition): string[] {
  if (Buffer.byteLength(text) > PROMPT_MAX_TEMPLATE_BYTES) invalid('Prompt template exceeds limit')
  const tokens = parseTemplateTokens(text, kind, 'Invalid prompt template')
  for (const token of tokens) {
    if (token.startsWith('>')) {
      if (!prompt.partials || !Object.hasOwn(prompt.partials, token.slice(1)))
        invalid('Unknown prompt partial')
    } else if (prompt.variables && !prompt.variables.includes(token)) {
      invalid('Undeclared prompt variable')
    }
  }
  return tokens
}

/** Define and validate a prompt with `{{variable}}` placeholders and `{{>partial}}` includes. */
export function definePrompt(input: PromptInput): PromptDefinition {
  assertPlain(input, 'Invalid prompt definition')
  checkKeys(input, ['name', 'version', 'description', 'template', 'messages', 'variables', 'partials', 'metadata'], 'Invalid prompt definition')
  const name = bounded(input.name, 64, 'Invalid prompt name')
  if (!NAME.test(name)) invalid('Invalid prompt name')
  const version = versionOf(input.version, 'Invalid prompt version')
  const description = optionalBounded(input.description, 512, 'Invalid prompt definition')
  if ((input.template === undefined) === (input.messages === undefined))
    invalid('Prompt requires exactly one of template or messages')
  const partials: Record<string, string> = {}
  if (input.partials !== undefined) {
    assertPlain(input.partials, 'Invalid prompt partials')
    const entries = Object.entries(input.partials)
    if (entries.length > 16) invalid('Prompt has too many partials')
    for (const [partialName, value] of entries) {
      if (!VARIABLE.test(partialName)) invalid('Invalid prompt partial')
      partials[partialName] = boundedText(value, 8192, 'Invalid prompt partial')
    }
  }
  let variables: string[] | undefined
  if (input.variables !== undefined) {
    if (!Array.isArray(input.variables) || input.variables.length > 32) invalid('Invalid prompt variables')
    variables = []
    for (const variable of input.variables) {
      if (typeof variable !== 'string' || !VARIABLE.test(variable) || variables.includes(variable))
        invalid('Invalid prompt variables')
      variables.push(variable)
    }
  }
  let template: string | undefined
  let messages: PromptMessage[] | undefined
  const prompt: PromptDefinition = {
    name,
    version,
    ...(description && { description }),
    ...(variables && { variables }),
    ...(Object.keys(partials).length > 0 && { partials }),
    ...(input.metadata !== undefined && { metadata: input.metadata as JsonRecord }),
  }
  if (input.metadata !== undefined) {
    assertPlain(input.metadata, 'Invalid prompt metadata')
    jsonOnly(input.metadata, 8192)
  }
  if (input.template !== undefined) {
    template = boundedText(input.template, PROMPT_MAX_TEMPLATE_BYTES, 'Invalid prompt template')
    prompt.template = template
    validatePromptText(template, 'template', prompt)
  } else {
    if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > 32)
      invalid('Invalid prompt messages')
    messages = []
    for (const value of input.messages) {
      assertPlain(value, 'Invalid prompt message')
      checkKeys(value, ['role', 'content'], 'Invalid prompt message')
      if (value.role !== 'system' && value.role !== 'user' && value.role !== 'assistant')
        invalid('Invalid prompt message')
      const content = boundedText(value.content, PROMPT_MAX_TEMPLATE_BYTES, 'Invalid prompt message')
      messages.push({ role: value.role, content })
    }
    prompt.messages = messages
    for (const message of messages) validatePromptText(message.content, 'template', prompt)
  }
  for (const value of Object.values(partials)) validatePromptText(value, 'partial', prompt)
  return prompt
}

function scalarValue(value: unknown, detail: string): string {
  if (typeof value === 'string') {
    if (value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) invalid(detail)
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  invalid(detail)
}

function renderText(
  text: string,
  prompt: PromptDefinition,
  values: JsonRecord,
  depth: number,
  total: { bytes: number },
): string {
  if (depth > PROMPT_MAX_PARTIAL_DEPTH) invalid('Prompt partial nesting is too deep')
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, raw: string) => {
    const token = raw.trim()
    if (token.startsWith('>')) {
      const name = token.slice(1).trim()
      const partial = prompt.partials?.[name]
      if (partial === undefined) invalid('Unknown prompt partial')
      return renderText(partial, prompt, values, depth + 1, total)
    }
    if (!Object.hasOwn(values, token)) invalid('Missing prompt variable')
    const rendered = scalarValue(values[token], 'Invalid prompt variable value')
    total.bytes += Buffer.byteLength(rendered)
    if (total.bytes > PROMPT_MAX_OUTPUT_BYTES) invalid('Prompt output exceeds limit')
    return rendered
  })
}

function renderValues(prompt: PromptDefinition, values: unknown): JsonRecord {
  if (values === undefined) values = {}
  if (!isPlainObject(values)) invalid('Invalid prompt values')
  if (prompt.variables) {
    for (const key of Object.keys(values))
      if (!prompt.variables.includes(key)) invalid('Unknown prompt variable')
  }
  return values as JsonRecord
}

/** Render a prompt template/messages to a single bounded string (messages joined by blank lines). */
export function renderPrompt(promptInput: PromptDefinition, values?: JsonRecord): string {
  const prompt = definePrompt(promptInput)
  const data = renderValues(prompt, values)
  const total = { bytes: 0 }
  if (prompt.template !== undefined) {
    const text = renderText(prompt.template, prompt, data, 0, total)
    if (Buffer.byteLength(text) > PROMPT_MAX_OUTPUT_BYTES) invalid('Prompt output exceeds limit')
    return text
  }
  const messages = (prompt.messages ?? []).map((message) => ({
    role: message.role,
    content: renderText(message.content, prompt, data, 0, total),
  }))
  const text = messages.map((message) => message.content).join('\n\n')
  if (Buffer.byteLength(text) > PROMPT_MAX_OUTPUT_BYTES) invalid('Prompt output exceeds limit')
  return text
}

/** Render a prompt's messages (a template prompt becomes one system message). */
export function renderPromptMessages(promptInput: PromptDefinition, values?: JsonRecord): PromptMessage[] {
  const prompt = definePrompt(promptInput)
  const data = renderValues(prompt, values)
  const total = { bytes: 0 }
  if (prompt.template !== undefined) {
    return [{ role: 'system', content: renderText(prompt.template, prompt, data, 0, total) }]
  }
  return (prompt.messages ?? []).map((message) => ({
    role: message.role,
    content: renderText(message.content, prompt, data, 0, total),
  }))
}

// ---------------------------------------------------------------------------
// Agents / workflows
// ---------------------------------------------------------------------------

export interface AgentApprovalDescriptor {
  required?: boolean
  reviewerRoles?: string[]
  chain?: string[]
  dualControl?: boolean
}

export interface AgentDefinition {
  name: string
  version: string
  description?: string
  instructions?: string
  instructionsPath?: string
  prompt?: string | PromptDefinition
  model?: string | { protocol: 'host'; name: string; step: (request: any) => any }
  tools?: string[]
  approvals?: AgentApprovalDescriptor
  maxTokens?: number
  metadata?: JsonRecord
  tenant?: string
}

export type AgentDefinitionInput = Omit<AgentDefinition, 'version'> & { version?: string }

function validateHostModel(value: unknown, detail: string): void {
  if (!isPlainObject(value)) invalid(detail)
  checkKeys(value, ['protocol', 'name', 'step'], detail)
  if (value.protocol !== 'host') invalid(detail)
  bounded(value.name, 128, detail)
  if (typeof value.step !== 'function') invalid(detail)
}

function validateApprovals(value: unknown): AgentApprovalDescriptor {
  if (!isPlainObject(value)) invalid('Invalid agent approvals')
  checkKeys(value, ['required', 'reviewerRoles', 'chain', 'dualControl'], 'Invalid agent approvals')
  const out: AgentApprovalDescriptor = {}
  if (value.required !== undefined) {
    if (typeof value.required !== 'boolean') invalid('Invalid agent approvals')
    out.required = value.required
  }
  for (const key of ['reviewerRoles', 'chain'] as const) {
    if (value[key] === undefined) continue
    if (!Array.isArray(value[key]) || (value[key] as unknown[]).length > 8)
      invalid('Invalid agent approvals')
    const roles: string[] = []
    for (const role of value[key] as unknown[]) {
      if (typeof role !== 'string' || !NAME.test(role) || roles.includes(role))
        invalid('Invalid agent approvals')
      roles.push(role)
    }
    out[key] = roles
  }
  if (value.dualControl !== undefined) {
    if (typeof value.dualControl !== 'boolean') invalid('Invalid agent approvals')
    out.dualControl = value.dualControl
  }
  return out
}

/** Define and validate an agent definition (no secrets; host model only). */
export function defineAgent(input: AgentDefinitionInput): AgentDefinition {
  assertPlain(input, 'Invalid agent definition')
  checkKeys(input, ['name', 'version', 'description', 'instructions', 'instructionsPath', 'prompt', 'model', 'tools', 'approvals', 'maxTokens', 'metadata', 'tenant'], 'Invalid agent definition')
  const name = bounded(input.name, 64, 'Invalid agent name')
  if (!NAME.test(name)) invalid('Invalid agent name')
  const version = versionOf(input.version, 'Invalid agent version')
  const description = optionalBounded(input.description, 512, 'Invalid agent definition')
  const sources = [input.instructions, input.instructionsPath, input.prompt].filter((value) => value !== undefined)
  if (sources.length !== 1) invalid('Agent requires exactly one of instructions, instructionsPath or prompt')
  const out: AgentDefinition = { name, version }
  if (description) out.description = description
  if (input.instructions !== undefined) {
    const instructions = boundedText(input.instructions, INSTRUCTIONS_MAX_CHARS, 'Invalid agent instructions')
    out.instructions = instructions
  }
  if (input.instructionsPath !== undefined) {
    const path = bounded(input.instructionsPath, 256, 'Invalid agent instructionsPath')
    if (!SAFE_RELATIVE.test(path)) invalid('Invalid agent instructionsPath')
    out.instructionsPath = path
  }
  if (input.prompt !== undefined) {
    if (typeof input.prompt === 'string') {
      if (!NAME.test(input.prompt)) invalid('Invalid agent prompt')
      out.prompt = input.prompt
    } else {
      assertPlain(input.prompt, 'Invalid agent prompt')
      out.prompt = definePrompt(input.prompt as unknown as PromptInput)
    }
  }
  if (input.model !== undefined) {
    if (typeof input.model === 'string') {
      const model = bounded(input.model, 128, 'Invalid agent model')
      out.model = model
    } else {
      validateHostModel(input.model, 'Invalid agent model (host model only)')
      out.model = input.model as AgentDefinition['model']
    }
  }
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.length > 64) invalid('Invalid agent tools')
    const tools: string[] = []
    for (const tool of input.tools) {
      if (typeof tool !== 'string' || !TOOL_NAME.test(tool) || tools.includes(tool))
        invalid('Invalid agent tools')
      tools.push(tool)
    }
    out.tools = tools
  }
  if (input.approvals !== undefined) out.approvals = validateApprovals(input.approvals)
  if (input.maxTokens !== undefined) {
    if (!Number.isInteger(input.maxTokens) || (input.maxTokens as number) < 1 || (input.maxTokens as number) > 1_000_000)
      invalid('Invalid agent maxTokens')
    out.maxTokens = input.maxTokens as number
  }
  if (input.metadata !== undefined) {
    assertPlain(input.metadata, 'Invalid agent metadata')
    jsonOnly(input.metadata, 8192)
    out.metadata = clone(input.metadata)
  }
  if (input.tenant !== undefined) out.tenant = tenantName(input.tenant, 'Invalid agent tenant')
  return out
}

export interface WorkflowStepDefinition {
  id: string
  agent?: string
  prompt?: string
  tool?: string
  input?: JsonRecord
  output?: string
}

export interface WorkflowDefinition {
  name: string
  version: string
  description?: string
  steps: WorkflowStepDefinition[]
  metadata?: JsonRecord
}

export type WorkflowDefinitionInput = Omit<WorkflowDefinition, 'version'> & { version?: string }

/** Define a structural workflow descriptor (step references only; no execution duplication). */
export function defineWorkflow(input: WorkflowDefinitionInput): WorkflowDefinition {
  assertPlain(input, 'Invalid workflow definition')
  checkKeys(input, ['name', 'version', 'description', 'steps', 'metadata'], 'Invalid workflow definition')
  const name = bounded(input.name, 64, 'Invalid workflow name')
  if (!NAME.test(name)) invalid('Invalid workflow name')
  const version = versionOf(input.version, 'Invalid workflow version')
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 64)
    invalid('Invalid workflow steps')
  const steps: WorkflowStepDefinition[] = []
  const ids = new Set<string>()
  for (const value of input.steps) {
    assertPlain(value, 'Invalid workflow step')
    checkKeys(value, ['id', 'agent', 'prompt', 'tool', 'input', 'output'], 'Invalid workflow step')
    const id = bounded(value.id, 64, 'Invalid workflow step')
    if (!STEP_ID.test(id) || ids.has(id)) invalid('Invalid workflow step')
    ids.add(id)
    const refs = [value.agent, value.prompt, value.tool].filter((entry) => entry !== undefined)
    if (refs.length !== 1) invalid('Workflow step requires one of agent, prompt or tool')
    const step: WorkflowStepDefinition = { id }
    if (value.agent !== undefined) {
      const ref = bounded(value.agent, 64, 'Invalid workflow step')
      if (!NAME.test(ref)) invalid('Invalid workflow step')
      step.agent = ref
    }
    if (value.prompt !== undefined) {
      const ref = bounded(value.prompt, 64, 'Invalid workflow step')
      if (!NAME.test(ref)) invalid('Invalid workflow step')
      step.prompt = ref
    }
    if (value.tool !== undefined) {
      const ref = bounded(value.tool, 128, 'Invalid workflow step')
      if (!TOOL_NAME.test(ref)) invalid('Invalid workflow step')
      step.tool = ref
    }
    if (value.input !== undefined) {
      assertPlain(value.input, 'Invalid workflow step input')
      jsonOnly(value.input, 4096)
      step.input = clone(value.input)
    }
    if (value.output !== undefined) {
      step.output = bounded(value.output, 64, 'Invalid workflow step output')
    }
    steps.push(step)
  }
  const out: WorkflowDefinition = { name, version, steps }
  if (input.description !== undefined)
    out.description = bounded(input.description, 512, 'Invalid workflow definition')
  if (input.metadata !== undefined) {
    assertPlain(input.metadata, 'Invalid workflow metadata')
    jsonOnly(input.metadata, 8192)
    out.metadata = clone(input.metadata)
  }
  return out
}

/** Structural step descriptors for a workflow definition (no execution). */
export function workflowDescriptor(definition: WorkflowDefinition): {
  name: string
  version: string
  steps: WorkflowStepDefinition[]
} {
  const parsed = defineWorkflow(definition)
  return { name: parsed.name, version: parsed.version, steps: clone(parsed.steps) }
}

export interface AgentFromDefinitionOptions {
  model?: Model | string
  tools?: readonly BusinessTool[]
  tenant?: string
  instructions?: string
  prompt?: PromptDefinition
  prompts?: Record<string, PromptDefinition>
  variables?: JsonRecord
}

/**
 * Build AgentOptions for createAgent() from a validated agent definition.
 * The host supplies the model, tool objects and (for `prompt` name references or
 * `instructionsPath`) the resolved prompt/instructions; no fs, DSH or network call
 * happens here. Missing model or referenced tools fail closed.
 */
export function createAgentFromDefinition(
  definitionInput: AgentDefinition,
  options: AgentFromDefinitionOptions = {},
): AgentOptions & { name: string; version: string; tenant?: string; approvals?: AgentApprovalDescriptor; metadata?: JsonRecord } {
  const definition = defineAgent(definitionInput)
  assertPlain(options, 'Invalid agent definition options')
  checkKeys(options, ['model', 'tools', 'tenant', 'instructions', 'prompt', 'prompts', 'variables'], 'Invalid agent definition options')
  if (options.tools !== undefined && !Array.isArray(options.tools))
    invalid('Invalid agent definition options')
  const hostTools = (options.tools ?? []) as readonly BusinessTool[]
  const model = options.model ?? definition.model
  if (model === undefined) invalid('Agent definition requires a model')
  let tools: BusinessTool[] = []
  if (definition.tools !== undefined) {
    if (!Array.isArray(options.tools)) invalid('Agent definition tools are not provided')
    const map = new Map<string, BusinessTool>()
    for (const entry of hostTools) {
      if (!isPlainObject(entry) || typeof entry.name !== 'string' || typeof entry.invoke !== 'function')
        invalid('Invalid agent definition tools')
      map.set(entry.name, entry)
    }
    tools = definition.tools.map((name) => {
      const selected = map.get(name)
      if (!selected) invalid('Agent definition references an unknown tool')
      return selected
    })
  } else if (Array.isArray(options.tools)) tools = [...hostTools]
  let instructions: string | undefined
  if (options.instructions !== undefined)
    instructions = boundedText(options.instructions, INSTRUCTIONS_MAX_CHARS, 'Invalid agent instructions')
  else if (definition.instructions !== undefined) instructions = definition.instructions
  else if (definition.prompt !== undefined) {
    let prompt: PromptDefinition | undefined
    if (typeof definition.prompt === 'string') {
      if (options.prompt !== undefined && options.prompt.name === definition.prompt)
        prompt = options.prompt
      else if (options.prompts !== undefined && isPlainObject(options.prompts))
        prompt = options.prompts[definition.prompt] as PromptDefinition | undefined
      if (prompt === undefined) invalid('Agent definition prompt is not provided')
    } else prompt = definition.prompt
    instructions = renderPrompt(prompt, options.variables ?? {})
    if (instructions.length > INSTRUCTIONS_MAX_CHARS) invalid('Agent instructions exceed limit')
  } else invalid('Agent definition requires resolved instructions')
  let tenant: string | undefined
  if (definition.tenant !== undefined) {
    if (options.tenant !== definition.tenant) invalid('Agent definition tenant mismatch')
    tenant = definition.tenant
  } else if (options.tenant !== undefined) tenant = tenantName(options.tenant, 'Invalid agent definition options')
  return {
    tools,
    model,
    instructions,
    name: definition.name,
    version: definition.version,
    ...(tenant !== undefined && { tenant }),
    ...(definition.maxTokens !== undefined && { maxTokens: definition.maxTokens }),
    ...(definition.approvals !== undefined && { approvals: clone(definition.approvals) }),
    ...(definition.metadata !== undefined && { metadata: clone(definition.metadata) }),
  }
}

// ---------------------------------------------------------------------------
// YAML / JSON loaders
// ---------------------------------------------------------------------------

function safeRelativePath(value: unknown, detail: string): string {
  const path = bounded(value, 256, detail)
  if (!SAFE_RELATIVE.test(path)) invalid(detail)
  return path
}

async function readBoundedFile(file: string, maxBytes: number, detail: string): Promise<string> {
  try {
    const info = await lstat(file)
    if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) invalid(detail)
    const bytes = await readFile(file)
    if (bytes.byteLength > maxBytes) invalid(detail)
    return bytes.toString('utf8')
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid(detail)
  }
}

function parseData(text: string, detail: string): unknown {
  try {
    return parseYaml(text, { maxAliasCount: 0, stringKeys: true })
  } catch {
    invalid(detail)
  }
}

function isPromptShape(value: JsonRecord): boolean {
  return value.template !== undefined || value.messages !== undefined
}

function isWorkflowShape(value: JsonRecord): boolean {
  return value.steps !== undefined
}

/** Load one prompt, agent or workflow definition from a JSON/YAML file (≤256 KiB). */
export async function loadDefinitionFile(file: string): Promise<PromptDefinition | AgentDefinition | WorkflowDefinition> {
  if (typeof file !== 'string' || !file.trim() || file.length > 1024) invalid('Invalid definition file')
  const data = parseData(await readBoundedFile(file, DEFINITION_MAX_FILE_BYTES, 'Invalid definition file'), 'Invalid definition file')
  if (!isPlainObject(data)) invalid('Invalid definition file')
  if (isWorkflowShape(data)) return defineWorkflow(data as unknown as WorkflowDefinitionInput)
  if (isPromptShape(data)) return definePrompt(data as unknown as PromptInput)
  if (data.instructionsPath !== undefined && data.instructions === undefined) {
    const relativePath = safeRelativePath(data.instructionsPath, 'Invalid agent instructionsPath')
    const baseDir = resolve(dirname(resolve(file)))
    const target = resolve(baseDir, relativePath)
    const rel = relative(baseDir, target)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) invalid('Invalid agent instructionsPath')
    const instructions = await readBoundedFile(target, INSTRUCTIONS_MAX_FILE_BYTES, 'Invalid agent instructionsPath')
    if (instructions.length > INSTRUCTIONS_MAX_CHARS) invalid('Agent instructions exceed limit')
    const { instructionsPath: _path, ...rest } = data
    return defineAgent({ ...rest, instructions } as unknown as AgentDefinitionInput)
  }
  return defineAgent(data as unknown as AgentDefinitionInput)
}

/** Load a prompt definition from a JSON/YAML file. */
export async function loadPromptFile(file: string): Promise<PromptDefinition> {
  const definition = await loadDefinitionFile(file)
  if (isWorkflowShape(definition as unknown as JsonRecord) || !isPromptShape(definition as unknown as JsonRecord))
    invalid('Expected a prompt definition')
  return definition as PromptDefinition
}

/** Load an agent definition from a JSON/YAML file. */
export async function loadAgentFile(file: string): Promise<AgentDefinition> {
  const definition = await loadDefinitionFile(file)
  if (isWorkflowShape(definition as unknown as JsonRecord) || isPromptShape(definition as unknown as JsonRecord))
    invalid('Expected an agent definition')
  return definition as AgentDefinition
}

/** Load a workflow definition from a JSON/YAML file. */
export async function loadWorkflowFile(file: string): Promise<WorkflowDefinition> {
  const definition = await loadDefinitionFile(file)
  if (!isWorkflowShape(definition as unknown as JsonRecord) || isPromptShape(definition as unknown as JsonRecord))
    invalid('Expected a workflow definition')
  return definition as WorkflowDefinition
}

// ---------------------------------------------------------------------------
// Definition registry (memory / bounded atomic file)
// ---------------------------------------------------------------------------

export type DefinitionKind = 'agent' | 'prompt' | 'workflow'
export type AnyDefinition = AgentDefinition | PromptDefinition | WorkflowDefinition

export interface DefinitionRegistryState {
  version: 1
  entries: {
    name: string
    tenant?: string
    kind: DefinitionKind
    versions: { version: string; revision: number; createdAt: string; definition: AnyDefinition }[]
    stable: string
    canary?: { version: string; percent: number }
  }[]
}

export interface DefinitionRegistryOptions {
  file?: string
  state?: DefinitionRegistryState
  now?: () => Date
}

export interface PublishOptions {
  version?: string
  expectedRevision?: number
  stable?: boolean
  canary?: boolean
  percent?: number
  tenant?: string
}

export interface RegistryEntrySummary {
  name: string
  tenant?: string
  kind: DefinitionKind
  versions: string[]
  stable: string
  canary?: { version: string; percent: number }
}

export interface CanaryOptions {
  tenant?: string
  key?: string
}

export interface CanarySelection {
  name: string
  version: string
  definition: AnyDefinition
  canary: boolean
  stable: string
  canaryVersion?: string
}

export interface SetCanaryOptions {
  canary: string
  percent?: number
  byTenant?: (tenant: string) => boolean
  tenant?: string
}

export interface DefinitionRegistry {
  register(definition: AnyDefinition, options?: PublishOptions): Promise<RegistryEntrySummary>
  publish(definition: AnyDefinition, options?: PublishOptions): Promise<RegistryEntrySummary>
  get(name: string, version?: string, options?: { tenant?: string }): Promise<AnyDefinition>
  list(options?: { tenant?: string }): Promise<RegistryEntrySummary[]>
  rollback(name: string, version: string, options?: { tenant?: string }): Promise<RegistryEntrySummary>
  remove(name: string, options?: { tenant?: string }): Promise<boolean>
  setCanary(name: string, options: SetCanaryOptions): Promise<RegistryEntrySummary>
  canaryFor(name: string, options?: CanaryOptions): Promise<CanarySelection>
  state(): DefinitionRegistryState
}

function kindOf(definition: unknown): DefinitionKind {
  if (!isPlainObject(definition)) invalid('Invalid definition')
  if (definition.steps !== undefined) return 'workflow'
  if (definition.template !== undefined || definition.messages !== undefined) return 'prompt'
  return 'agent'
}

function parseDefinition(definition: unknown): AnyDefinition {
  const kind = kindOf(definition)
  if (kind === 'workflow') return defineWorkflow(definition as unknown as WorkflowDefinitionInput)
  if (kind === 'prompt') return definePrompt(definition as unknown as PromptInput)
  return defineAgent(definition as unknown as AgentDefinitionInput)
}

function assertJsonDefinition(definition: AnyDefinition): void {
  let text: string | undefined
  try {
    text = JSON.stringify(definition, (_key, value: unknown) => {
      if (typeof value === 'function' || typeof value === 'symbol')
        throw new Error('not json')
      return value
    })
  } catch {
    invalid('File registry definitions must be JSON-serializable')
  }
  if (text === undefined || Buffer.byteLength(text) > DEFINITION_MAX_FILE_BYTES)
    invalid('File registry definitions must be JSON-serializable')
}

function validateState(value: unknown): DefinitionRegistryState {
  if (!isPlainObject(value)) invalid('Invalid definition registry state')
  checkKeys(value, ['version', 'entries'], 'Invalid definition registry state')
  if (value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > 128)
    invalid('Invalid definition registry state')
  const entries: DefinitionRegistryState['entries'] = []
  const keys = new Set<string>()
  for (const raw of value.entries) {
    if (!isPlainObject(raw)) invalid('Invalid definition registry state')
    checkKeys(raw, ['name', 'tenant', 'kind', 'versions', 'stable', 'canary'], 'Invalid definition registry state')
    const name = bounded(raw.name, 64, 'Invalid definition registry state')
    if (!NAME.test(name)) invalid('Invalid definition registry state')
    const tenant = raw.tenant === undefined ? undefined : bounded(raw.tenant, 256, 'Invalid definition registry state')
    const key = name + '\0' + (tenant ?? '')
    if (keys.has(key)) invalid('Invalid definition registry state')
    keys.add(key)
    if (raw.kind !== 'agent' && raw.kind !== 'prompt' && raw.kind !== 'workflow')
      invalid('Invalid definition registry state')
    if (!Array.isArray(raw.versions) || raw.versions.length < 1 || raw.versions.length > 64)
      invalid('Invalid definition registry state')
    const versions: DefinitionRegistryState['entries'][number]['versions'] = []
    for (const versionRaw of raw.versions) {
      assertPlain(versionRaw, 'Invalid definition registry state')
      checkKeys(versionRaw, ['version', 'revision', 'createdAt', 'definition'], 'Invalid definition registry state')
      const version = versionOf(versionRaw.version, 'Invalid definition registry state')
      if (!Number.isInteger(versionRaw.revision) || (versionRaw.revision as number) < 1)
        invalid('Invalid definition registry state')
      if (typeof versionRaw.createdAt !== 'string' || !ISO_TIME.test(versionRaw.createdAt))
        invalid('Invalid definition registry state')
      const definition = parseDefinition(versionRaw.definition)
      if (kindOf(definition) !== raw.kind) invalid('Invalid definition registry state')
      if (versions.some((entry) => entry.version === version)) invalid('Invalid definition registry state')
      versions.push({
        version,
        revision: versionRaw.revision as number,
        createdAt: versionRaw.createdAt,
        definition,
      })
    }
    if (typeof raw.stable !== 'string' || !versions.some((entry) => entry.version === raw.stable))
      invalid('Invalid definition registry state')
    let canary: { version: string; percent: number } | undefined
    if (raw.canary !== undefined) {
      if (!isPlainObject(raw.canary)) invalid('Invalid definition registry state')
      checkKeys(raw.canary, ['version', 'percent'], 'Invalid definition registry state')
      const canaryRaw = raw.canary
      if (
        typeof canaryRaw.version !== 'string' ||
        !versions.some((entry) => entry.version === canaryRaw.version) ||
        !Number.isInteger(canaryRaw.percent) ||
        (canaryRaw.percent as number) < 0 ||
        (canaryRaw.percent as number) > 100
      )
        invalid('Invalid definition registry state')
      canary = { version: canaryRaw.version, percent: canaryRaw.percent as number }
    }
    entries.push({
      name,
      ...(tenant !== undefined && { tenant }),
      kind: raw.kind,
      versions,
      stable: raw.stable,
      ...(canary && { canary }),
    })
  }
  return { version: 1, entries }
}

function summaryOf(entry: DefinitionRegistryState['entries'][number]): RegistryEntrySummary {
  return {
    name: entry.name,
    ...(entry.tenant !== undefined && { tenant: entry.tenant }),
    kind: entry.kind,
    versions: entry.versions.map((version) => version.version),
    stable: entry.stable,
    ...(entry.canary && { canary: { ...entry.canary } }),
  }
}

function entryKey(name: string, tenant?: string): string {
  return name + '\0' + (tenant ?? '')
}

function bucketFor(name: string, tenant?: string, key?: string): number {
  const hash = createHash('sha256')
    .update('canary:' + name + ':' + (tenant ?? '') + ':' + (key ?? ''))
    .digest('hex')
  return Number.parseInt(hash.slice(0, 8), 16) % 100
}

async function readRegistryFile(file: string): Promise<DefinitionRegistryState> {
  try {
    const info = await lstat(file)
    if (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o777) !== 0o600 || info.size > REGISTRY_MAX_FILE_BYTES)
      invalid('Invalid definition registry file')
    const bytes = await readFile(file)
    if (bytes.byteLength > REGISTRY_MAX_FILE_BYTES) invalid('Invalid definition registry file')
    return validateState(parseData(bytes.toString('utf8'), 'Invalid definition registry file'))
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, entries: [] }
    invalid('Invalid definition registry file')
  }
}

async function writeRegistryFile(file: string, state: DefinitionRegistryState): Promise<void> {
  const text = JSON.stringify(state, null, 2) + '\n'
  if (Buffer.byteLength(text) > REGISTRY_MAX_FILE_BYTES) invalid('Definition registry state exceeds limit')
  const folder = dirname(file)
  try {
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (info && (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o777) !== 0o600))
      invalid('Invalid definition registry file')
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid('Invalid definition registry file')
  }
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid('Could not write definition registry file')
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

/**
 * Create a bounded definition registry (memory; optional atomic 0600 JSON file).
 * Versions are immutable-by-CAS: publishing an existing version requires the
 * matching `expectedRevision`; a stale/missing revision fails with
 * REVISION_CONFLICT. Canary `byTenant` functions are memory-only (the file
 * stores percent only); file definitions must be JSON-serializable.
 */
export function createDefinitionRegistry(options: DefinitionRegistryOptions = {}): DefinitionRegistry {
  assertPlain(options, 'Invalid definition registry options')
  checkKeys(options, ['file', 'state', 'now'], 'Invalid definition registry options')
  if (options.file !== undefined && typeof options.file !== 'string') invalid('Invalid definition registry options')
  if (options.file !== undefined && options.state !== undefined)
    invalid('Use either a definition registry file or state, not both')
  if (options.now !== undefined && typeof options.now !== 'function') invalid('Invalid definition registry options')
  const now = options.now ?? (() => new Date())
  const file = options.file
  let state: DefinitionRegistryState = { version: 1, entries: [] }
  const byTenant = new Map<string, (tenant: string) => boolean>()
  let loaded = false

  async function ensure(): Promise<void> {
    if (loaded) return
    if (file !== undefined) state = await readRegistryFile(file)
    else if (options.state !== undefined) state = clone(validateState(options.state))
    loaded = true
  }

  function findEntry(name: string, tenant?: string): DefinitionRegistryState['entries'][number] | undefined {
    if (tenant !== undefined) {
      const specific = state.entries.find((entry) => entry.name === name && entry.tenant === tenant)
      if (specific) return specific
    }
    return state.entries.find((entry) => entry.name === name && entry.tenant === undefined)
  }

  function findByKey(name: string, tenant?: string): DefinitionRegistryState['entries'][number] | undefined {
    return state.entries.find((entry) => entryKey(entry.name, entry.tenant) === entryKey(name, tenant))
  }

  function snapshot(): DefinitionRegistryState {
    return clone(state)
  }

  async function persist(): Promise<void> {
    if (file !== undefined) await writeRegistryFile(file, state)
  }

  const registry: DefinitionRegistry = {
    async register(definition, publishOptions = {}) {
      return registry.publish(definition, publishOptions)
    },
    async publish(definitionInput, publishOptions = {}) {
      await ensure()
      assertPlain(publishOptions, 'Invalid definition publish options')
      checkKeys(publishOptions, ['version', 'expectedRevision', 'stable', 'canary', 'percent', 'tenant'], 'Invalid definition publish options')
      if (publishOptions.stable !== undefined && typeof publishOptions.stable !== 'boolean')
        invalid('Invalid definition publish options')
      if (publishOptions.canary !== undefined && typeof publishOptions.canary !== 'boolean')
        invalid('Invalid definition publish options')
      if (publishOptions.percent !== undefined) {
        if (
          !Number.isInteger(publishOptions.percent) ||
          (publishOptions.percent as number) < 0 ||
          (publishOptions.percent as number) > 100
        )
          invalid('Invalid definition publish options')
      }
      if (publishOptions.expectedRevision !== undefined) {
        if (!Number.isInteger(publishOptions.expectedRevision) || (publishOptions.expectedRevision as number) < 0)
          invalid('Invalid definition publish options')
      }
      const parsed = parseDefinition(definitionInput)
      const definitionTenant =
        kindOf(parsed) === 'agent' && typeof (parsed as AgentDefinition).tenant === 'string'
          ? (parsed as AgentDefinition).tenant
          : undefined
      let tenant: string | undefined = definitionTenant
      if (publishOptions.tenant !== undefined) {
        const optionTenant = tenantName(publishOptions.tenant, 'Invalid definition publish options')
        if (definitionTenant !== undefined && definitionTenant !== optionTenant)
          invalid('Definition tenant mismatch')
        tenant = optionTenant
        if (kindOf(parsed) === 'agent') (parsed as AgentDefinition).tenant = optionTenant
      }
      if (file !== undefined) assertJsonDefinition(parsed)
      const version = publishOptions.version === undefined ? parsed.version : versionOf(publishOptions.version, 'Invalid definition version')
      const next = clone(state)
      let nextEntry = next.entries.find((entry) => entryKey(entry.name, entry.tenant) === entryKey(parsed.name, tenant))
      if (!nextEntry) {
        if (publishOptions.expectedRevision !== undefined && publishOptions.expectedRevision !== 0)
          throw new AppError('REVISION_CONFLICT')
        nextEntry = {
          name: parsed.name,
          ...(tenant !== undefined && { tenant }),
          kind: kindOf(parsed),
          versions: [],
          stable: version,
        }
        next.entries.push(nextEntry)
      }
      const existing = nextEntry.versions.find((item) => item.version === version)
      let revision = 1
      if (existing) {
        if (publishOptions.expectedRevision !== existing.revision) throw new AppError('REVISION_CONFLICT')
        revision = existing.revision + 1
        existing.revision = revision
        existing.definition = parsed
      } else {
        if (publishOptions.expectedRevision !== undefined && publishOptions.expectedRevision !== 0)
          throw new AppError('REVISION_CONFLICT')
        nextEntry.versions.push({ version, revision, createdAt: now().toISOString(), definition: parsed })
      }
      if (publishOptions.stable === true || nextEntry.stable === version || nextEntry.versions.length === 1)
        nextEntry.stable = version
      if (publishOptions.canary === true) {
        nextEntry.canary = { version, percent: publishOptions.percent ?? 100 }
        byTenant.delete(entryKey(nextEntry.name, nextEntry.tenant))
      }
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return summaryOf(nextEntry)
    },
    async get(name, version, getOptions = {}) {
      await ensure()
      if (typeof name !== 'string' || !NAME.test(name)) invalid('Invalid definition name')
      assertPlain(getOptions, 'Invalid definition lookup options')
      checkKeys(getOptions, ['tenant'], 'Invalid definition lookup options')
      const tenant = getOptions.tenant === undefined ? undefined : bounded(getOptions.tenant, 256, 'Invalid definition lookup options')
      const entry = findEntry(name, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      const selected = version === undefined ? entry.stable : versionOf(version, 'Invalid definition version')
      const found = entry.versions.find((item) => item.version === selected)
      if (!found) throw new AppError('NOT_FOUND')
      return clone(found.definition)
    },
    async list(listOptions = {}) {
      await ensure()
      assertPlain(listOptions, 'Invalid definition list options')
      checkKeys(listOptions, ['tenant'], 'Invalid definition list options')
      const tenant = listOptions.tenant === undefined ? undefined : bounded(listOptions.tenant, 256, 'Invalid definition list options')
      return state.entries
        .filter((entry) => tenant === undefined || entry.tenant === undefined || entry.tenant === tenant)
        .map(summaryOf)
    },
    async rollback(name, version, rollbackOptions = {}) {
      await ensure()
      if (typeof name !== 'string' || !NAME.test(name)) invalid('Invalid definition name')
      assertPlain(rollbackOptions, 'Invalid definition rollback options')
      checkKeys(rollbackOptions, ['tenant'], 'Invalid definition rollback options')
      const tenant = rollbackOptions.tenant === undefined ? undefined : bounded(rollbackOptions.tenant, 256, 'Invalid definition rollback options')
      const entry = findByKey(name, tenant) ?? findEntry(name, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      const target = versionOf(version, 'Invalid definition version')
      if (!entry.versions.some((item) => item.version === target)) throw new AppError('NOT_FOUND')
      const next = clone(state)
      const selected = next.entries.find((item) => entryKey(item.name, item.tenant) === entryKey(entry.name, entry.tenant))!
      selected.stable = target
      delete selected.canary
      byTenant.delete(entryKey(selected.name, selected.tenant))
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return summaryOf(selected)
    },
    async remove(name, removeOptions = {}) {
      await ensure()
      if (typeof name !== 'string' || !NAME.test(name)) invalid('Invalid definition name')
      assertPlain(removeOptions, 'Invalid definition remove options')
      checkKeys(removeOptions, ['tenant'], 'Invalid definition remove options')
      const tenant = removeOptions.tenant === undefined ? undefined : bounded(removeOptions.tenant, 256, 'Invalid definition remove options')
      const index = state.entries.findIndex((entry) => entryKey(entry.name, entry.tenant) === entryKey(name, tenant))
      if (index === -1) return false
      const next = clone(state)
      next.entries.splice(index, 1)
      byTenant.delete(entryKey(name, tenant))
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return true
    },
    async setCanary(name, canaryOptions) {
      await ensure()
      if (typeof name !== 'string' || !NAME.test(name)) invalid('Invalid definition name')
      assertPlain(canaryOptions, 'Invalid canary options')
      checkKeys(canaryOptions, ['canary', 'percent', 'byTenant', 'tenant'], 'Invalid canary options')
      const version = versionOf(canaryOptions.canary, 'Invalid canary version')
      if (canaryOptions.percent !== undefined) {
        if (
          !Number.isInteger(canaryOptions.percent) ||
          (canaryOptions.percent as number) < 0 ||
          (canaryOptions.percent as number) > 100
        )
          invalid('Invalid canary options')
      }
      if (canaryOptions.byTenant !== undefined && typeof canaryOptions.byTenant !== 'function')
        invalid('Invalid canary options')
      if (canaryOptions.tenant !== undefined) bounded(canaryOptions.tenant, 256, 'Invalid canary options')
      if (file !== undefined && canaryOptions.byTenant !== undefined)
        invalid('File definition registries cannot persist canary.byTenant functions')
      const tenant = canaryOptions.tenant === undefined ? undefined : bounded(canaryOptions.tenant, 256, 'Invalid canary options')
      const entry = findByKey(name, tenant) ?? findEntry(name, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      if (!entry.versions.some((item) => item.version === version)) throw new AppError('NOT_FOUND')
      const percent = (canaryOptions.percent as number | undefined) ?? 0
      const next = clone(state)
      const selected = next.entries.find((item) => entryKey(item.name, item.tenant) === entryKey(entry.name, entry.tenant))!
      selected.canary = { version, percent }
      if (canaryOptions.byTenant) byTenant.set(entryKey(selected.name, selected.tenant), canaryOptions.byTenant)
      else byTenant.delete(entryKey(selected.name, selected.tenant))
      const previous = state
      state = next
      try {
        await persist()
      } catch (error) {
        state = previous
        throw error
      }
      return summaryOf(selected)
    },
    async canaryFor(name, canaryOptions = {}) {
      await ensure()
      if (typeof name !== 'string' || !NAME.test(name)) invalid('Invalid definition name')
      assertPlain(canaryOptions, 'Invalid canary options')
      checkKeys(canaryOptions, ['tenant', 'key'], 'Invalid canary options')
      const tenant = canaryOptions.tenant === undefined ? undefined : bounded(canaryOptions.tenant, 256, 'Invalid canary options')
      const key = canaryOptions.key === undefined ? undefined : bounded(canaryOptions.key, 256, 'Invalid canary options')
      const entry = findEntry(name, tenant)
      if (!entry) throw new AppError('NOT_FOUND')
      const stable = entry.versions.find((item) => item.version === entry.stable)!
      let useCanary = false
      if (entry.canary) {
        const predicate = byTenant.get(entryKey(entry.name, entry.tenant))
        if (predicate) {
          try {
            useCanary = predicate(tenant ?? '') === true
          } catch {
            useCanary = false
          }
        } else if (entry.canary.percent >= 100) useCanary = true
        else if (entry.canary.percent > 0)
          useCanary = bucketFor(name, canaryOptions.tenant, key) < entry.canary.percent
      }
      const selected = useCanary && entry.canary
        ? entry.versions.find((item) => item.version === entry.canary!.version)
        : undefined
      const version = selected ? selected.version : stable.version
      const definition = clone(selected ? selected.definition : stable.definition)
      return {
        name,
        version,
        definition,
        canary: selected !== undefined,
        stable: stable.version,
        ...(entry.canary && { canaryVersion: entry.canary.version }),
      }
    },
    state() {
      return snapshot()
    },
  }
  if (options.state !== undefined && file === undefined) {
    // validated synchronously for an obvious corrupt initial state
    state = clone(validateState(options.state))
    loaded = true
  }
  return registry
}

/** Resolve an agent definition: explicit version, or deterministic stable/canary selection. */
export async function resolveAgent(
  registry: DefinitionRegistry,
  name: string,
  options: { tenant: string; version?: string; key?: string },
): Promise<AgentDefinition> {
  assertPlain(options, 'Invalid agent resolve options')
  checkKeys(options, ['tenant', 'version', 'key'], 'Invalid agent resolve options')
  const tenant = tenantName(options.tenant, 'Invalid agent resolve options')
  let selection: CanarySelection
  if (options.version !== undefined) {
    const version = versionOf(options.version, 'Invalid agent resolve options')
    const definition = await registry.get(name, version, { tenant })
    selection = { name, version, definition, canary: false, stable: version }
  } else {
    selection = await registry.canaryFor(name, {
      tenant,
      ...(options.key !== undefined && { key: options.key }),
    })
  }
  if (kindOf(selection.definition) !== 'agent') invalid('Expected an agent definition')
  const definition = selection.definition as AgentDefinition
  if (definition.tenant !== undefined && definition.tenant !== tenant) throw new AppError('NOT_FOUND')
  return clone(definition)
}

export const createAgentRegistry = createDefinitionRegistry
export const createPromptRegistry = createDefinitionRegistry
