/**
 * Declarative write recipes + recipe-to-kernel tool adapter.
 *
 * These recipes are honest **contract skeletons** (typical field/path/status
 * mappings) for business write systems; they are NOT verified against real
 * SAP/NetSuite/Dynamics/Salesforce/金蝶/用友/钉钉/企微/飞书/Jira/ServiceNow/payment
 * tenants or APIs. The local mock sandbox in `examples/guardrails/mock-erp.mjs`
 * exercises the same paths and idempotency/receipt contract offline.
 *
 * No secrets or credentials belong in a recipe; the host injects authentication
 * headers at runtime through `createRecipeTool(..., { headers })`.
 */
import { readFile } from 'node:fs/promises'
import { GuardrailError } from './errors.js'
import {
  SECRET_KEY,
  boundedString,
  byteLength,
  cloneJson,
  fail,
  isPlainObject,
  validateIdempotencyKey,
  type MaybePromise,
} from './internal.js'
import type {
  ApprovalView,
  ExecuteContext,
  GuardrailPrincipal,
  GuardrailTool,
  ReconcileContext,
  ReconcileResult,
} from './kernel.js'

export type RecipeOperation = 'create' | 'update' | 'list' | 'approve' | 'cancel'
export type RecipeApprovalMode = 'always' | 'threshold'
export type RecipeRiskLevel = 'low' | 'medium' | 'high'

export interface RecipeInputField {
  name: string
  type: 'string' | 'integer' | 'number' | 'boolean'
  required: boolean
  description: string
  maxLength?: number
  min?: number
  max?: number
}

export interface RecipeIdempotencyKey {
  field: string
  description: string
}

export interface RecipeReceipt {
  method: 'GET'
  path: string
  statusField: string
  outputField: string
  idField: string
  statusMap: { completed: string[]; failed: string[]; pending: string[] }
}

export interface RecipeTool {
  name: string
  description: string
  operation: RecipeOperation
  readOnly: boolean
  write: boolean
  method: 'GET' | 'POST' | 'PATCH'
  path: string
  input: RecipeInputField[]
  idempotencyKey?: RecipeIdempotencyKey
  receipt?: RecipeReceipt
  notes?: string[]
}

export interface RecipeApprovalThreshold {
  field: string
  operator: '>' | '>='
  amount: number
  reviewerRoles?: string[]
  dualControl?: boolean
}

export interface RecipeApprovalPolicy {
  mode: RecipeApprovalMode
  reviewerRoles: string[]
  chain: string[]
  dualControl: boolean
  thresholds: RecipeApprovalThreshold[]
  notes: string
}

export interface RecipeRisk {
  level: RecipeRiskLevel
  reasons: string[]
}

export interface RecipeSandbox {
  supported: true
  basePath: string
  lostReply: boolean
  notes: string
}

export interface WriteRecipe {
  id: string
  name: string
  system: string
  version: string
  status: 'contract-skeleton'
  verified: false
  description: string
  risk: RecipeRisk
  approval: RecipeApprovalPolicy
  sandbox: RecipeSandbox
  tools: RecipeTool[]
  notes: string[]
}

export interface RecipeToolOptions {
  /** ERP base URL; loopback only unless `allowRemote` is explicitly true. */
  baseURL: string
  /** Injectable fetch; defaults to the global fetch. */
  fetch?: typeof fetch
  /** Host authorization predicate; default denies every call. */
  authorize?: (
    principal: GuardrailPrincipal,
    input: Record<string, unknown>,
    recipe: WriteRecipe,
    tool: RecipeTool,
  ) => MaybePromise<boolean>
  /** Host reviewer predicate; defaults to the recipe reviewer roles when supplied, else the kernel rule. */
  reviewer?: (
    reviewer: GuardrailPrincipal,
    view: ApprovalView,
    recipe: WriteRecipe,
    tool: RecipeTool,
  ) => MaybePromise<boolean>
  /** Optional role lookup for the recipe's `approval.reviewerRoles`. */
  reviewerRoles?: (
    reviewer: GuardrailPrincipal,
    recipe: WriteRecipe,
    tool: RecipeTool,
  ) => MaybePromise<string | readonly string[] | undefined>
  /** Optional reviewer summary override. */
  summary?: (
    input: Record<string, unknown>,
    principal: GuardrailPrincipal,
    recipe: WriteRecipe,
    tool: RecipeTool,
  ) => MaybePromise<string>
  /** Authentication headers injected by the host; never stored in recipes or audited. */
  headers?: Record<string, string>
  /** Mock-sandbox helper: perform the write, store the receipt, and drop the reply. */
  lostReply?: boolean | ((input: Record<string, unknown>, tool: RecipeTool) => boolean)
  /** Optional business-key override; defaults to the recipe idempotency field. */
  idempotencyKey?: (
    input: Record<string, unknown>,
    principal: GuardrailPrincipal,
    recipe: WriteRecipe,
    tool: RecipeTool,
  ) => MaybePromise<string>
  /** Explicit opt-in for non-loopback base URLs; default false (mock/loopback only). */
  allowRemote?: boolean
}

export const RECIPE_MAX_FILE_BYTES = 256 * 1024
export const RECIPE_MAX_TOOLS = 24
export const RECIPE_MAX_INPUT_FIELDS = 16
export const RECIPE_MAX_RESPONSE_BYTES = 64 * 1024

const RECIPE_ID = /^[a-z][a-z0-9-]{0,63}$/
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const ROLE_NAME = /^[a-z][a-z0-9_-]{0,31}$/
const STATUS_NAME = /^[a-z][a-z0-9_-]{0,31}$/
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
const PATH = /^\/[A-Za-z0-9._-]+(?:\/(?:[A-Za-z0-9._-]+|\{idempotencyKey\}))+$/
const BASE_PATH = /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
const RESERVED_HEADERS = new Set(['idempotency-key', 'x-mock-lost-reply', 'host', 'content-length'])

function invalid(detail = 'Invalid write recipe'): never {
  fail('INVALID_INPUT', detail)
}

function checkKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  detail: string,
): void {
  for (const key of Object.keys(value))
    if (!required.includes(key) && !optional.includes(key)) invalid(detail)
  for (const key of required) if (!Object.hasOwn(value, key)) invalid(detail)
}

function stringList(
  value: unknown,
  min: number,
  max: number,
  detail: string,
  limit = 512,
): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(detail)
  return value.map((entry) => boundedString(entry, limit, detail))
}

function objectList(value: unknown, min: number, max: number, detail: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(detail)
  for (const entry of value) if (!isPlainObject(entry)) invalid(detail)
  return value as Record<string, unknown>[]
}

function assertNoSecrets(value: unknown, depth = 0): void {
  if (depth > 8) invalid('Write recipes must not contain secrets or URLs')
  if (typeof value === 'string') {
    if (
      value.length > 1024 ||
      value.includes('://') ||
      /\b(?:bearer|basic)\s+\S/i.test(value) ||
      /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key)\s*[:=]/i.test(value)
    )
      invalid('Write recipes must not contain secrets or URLs')
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) assertNoSecrets(entry, depth + 1)
    return
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (SECRET_KEY.test(key)) invalid('Write recipes must not contain secrets or URLs')
      assertNoSecrets(value[key], depth + 1)
    }
  }
}

function parseInputField(value: unknown): RecipeInputField {
  if (!isPlainObject(value)) invalid()
  checkKeys(
    value,
    ['name', 'type', 'required', 'description'],
    ['maxLength', 'min', 'max'],
    'Invalid write recipe tool input',
  )
  const name = boundedString(value.name, 64, 'Invalid write recipe tool input')
  if (!FIELD_NAME.test(name)) invalid('Invalid write recipe tool input')
  const type = value.type
  if (type !== 'string' && type !== 'integer' && type !== 'number' && type !== 'boolean')
    invalid('Invalid write recipe tool input')
  if (typeof value.required !== 'boolean') invalid('Invalid write recipe tool input')
  const description = boundedString(value.description, 256, 'Invalid write recipe tool input')
  const field: RecipeInputField = { name, type, required: value.required, description }
  if (value.maxLength !== undefined) {
    if (
      type !== 'string' ||
      typeof value.maxLength !== 'number' ||
      !Number.isInteger(value.maxLength) ||
      value.maxLength < 1 ||
      value.maxLength > 1024
    )
      invalid('Invalid write recipe tool input')
    field.maxLength = value.maxLength
  }
  if (value.min !== undefined || value.max !== undefined) {
    if (type !== 'integer' && type !== 'number') invalid('Invalid write recipe tool input')
    if (value.min !== undefined && (typeof value.min !== 'number' || !Number.isFinite(value.min)))
      invalid('Invalid write recipe tool input')
    if (value.max !== undefined && (typeof value.max !== 'number' || !Number.isFinite(value.max)))
      invalid('Invalid write recipe tool input')
    if (typeof value.min === 'number' && typeof value.max === 'number' && value.min > value.max)
      invalid('Invalid write recipe tool input')
    if (typeof value.min === 'number') field.min = value.min
    if (typeof value.max === 'number') field.max = value.max
  }
  return field
}

function parseReceipt(value: unknown): RecipeReceipt {
  if (!isPlainObject(value)) invalid()
  checkKeys(
    value,
    ['method', 'path', 'statusField', 'outputField', 'idField', 'statusMap'],
    [],
    'Invalid write recipe receipt',
  )
  if (value.method !== 'GET') invalid('Invalid write recipe receipt')
  const path = boundedString(value.path, 256, 'Invalid write recipe receipt')
  if (!PATH.test(path) || !path.includes('{idempotencyKey}')) invalid('Invalid write recipe receipt')
  const statusField = boundedString(value.statusField, 64, 'Invalid write recipe receipt')
  const outputField = boundedString(value.outputField, 64, 'Invalid write recipe receipt')
  const idField = boundedString(value.idField, 64, 'Invalid write recipe receipt')
  for (const field of [statusField, outputField, idField])
    if (!FIELD_NAME.test(field)) invalid('Invalid write recipe receipt')
  if (!isPlainObject(value.statusMap)) invalid('Invalid write recipe receipt')
  checkKeys(value.statusMap, ['completed', 'failed', 'pending'], [], 'Invalid write recipe receipt')
  const statusMap = {
    completed: stringList(value.statusMap.completed, 1, 12, 'Invalid write recipe receipt', 32),
    failed: stringList(value.statusMap.failed, 1, 12, 'Invalid write recipe receipt', 32),
    pending: stringList(value.statusMap.pending, 1, 12, 'Invalid write recipe receipt', 32),
  }
  const seen = new Set<string>()
  for (const list of [statusMap.completed, statusMap.failed, statusMap.pending]) {
    for (const status of list) {
      if (!STATUS_NAME.test(status) || seen.has(status)) invalid('Invalid write recipe receipt')
      seen.add(status)
    }
  }
  return { method: 'GET', path, statusField, outputField, idField, statusMap }
}

function parseTool(value: unknown, basePath: string): RecipeTool {
  if (!isPlainObject(value)) invalid()
  checkKeys(
    value,
    ['name', 'description', 'operation', 'readOnly', 'write', 'method', 'path', 'input'],
    ['idempotencyKey', 'receipt', 'notes'],
    'Invalid write recipe tool',
  )
  const name = boundedString(value.name, 128, 'Invalid write recipe tool')
  if (!TOOL_NAME.test(name)) invalid('Invalid write recipe tool')
  const description = boundedString(value.description, 512, 'Invalid write recipe tool')
  const operation = value.operation
  if (
    operation !== 'create' &&
    operation !== 'update' &&
    operation !== 'list' &&
    operation !== 'approve' &&
    operation !== 'cancel'
  )
    invalid('Invalid write recipe tool')
  if (typeof value.readOnly !== 'boolean' || typeof value.write !== 'boolean')
    invalid('Invalid write recipe tool')
  if (value.write === value.readOnly) invalid('Invalid write recipe tool')
  const readOnly = value.readOnly
  if (readOnly !== (operation === 'list')) invalid('Invalid write recipe tool')
  const method = value.method
  if (method !== 'GET' && method !== 'POST' && method !== 'PATCH') invalid('Invalid write recipe tool')
  if (readOnly ? method !== 'GET' : operation === 'update' ? method !== 'PATCH' : method !== 'POST')
    invalid('Invalid write recipe tool')
  const path = boundedString(value.path, 256, 'Invalid write recipe tool')
  if (
    !PATH.test(path) ||
    !path.startsWith(basePath + '/') ||
    path.split('/').some((part) => part === '..' || part === '.')
  )
    invalid('Invalid write recipe tool')
  const input = objectList(value.input, 1, RECIPE_MAX_INPUT_FIELDS, 'Invalid write recipe tool input').map(
    parseInputField,
  )
  if (new Set(input.map((field) => field.name)).size !== input.length)
    invalid('Invalid write recipe tool input')
  const notes =
    value.notes === undefined ? undefined : stringList(value.notes, 1, 8, 'Invalid write recipe tool notes')
  const tool: RecipeTool = {
    name,
    description,
    operation,
    readOnly,
    write: !readOnly,
    method,
    path,
    input,
    ...(notes && { notes }),
  }
  if (readOnly) {
    if (value.idempotencyKey !== undefined || value.receipt !== undefined)
      invalid('Read-only write recipe tools must not declare idempotency or receipt contracts')
    return tool
  }
  if (!isPlainObject(value.idempotencyKey)) invalid('Invalid write recipe tool')
  checkKeys(value.idempotencyKey, ['field', 'description'], [], 'Invalid write recipe tool')
  const keyField = boundedString(value.idempotencyKey.field, 64, 'Invalid write recipe tool')
  if (!FIELD_NAME.test(keyField) || !input.some((field) => field.name === keyField))
    invalid('Invalid write recipe tool idempotency field')
  const keyDescription = boundedString(value.idempotencyKey.description, 256, 'Invalid write recipe tool')
  tool.idempotencyKey = { field: keyField, description: keyDescription }
  tool.receipt = parseReceipt(value.receipt)
  if (operation === 'create' && path.includes('{idempotencyKey}'))
    invalid('Create paths must not contain {idempotencyKey}')
  if ((operation === 'update' || operation === 'approve' || operation === 'cancel') && !path.includes('{idempotencyKey}'))
    invalid('Update/approve/cancel paths must contain {idempotencyKey}')
  return tool
}

function parseApproval(value: unknown, tools: RecipeTool[]): RecipeApprovalPolicy {
  if (!isPlainObject(value)) invalid()
  checkKeys(
    value,
    ['mode', 'reviewerRoles', 'chain', 'dualControl', 'thresholds', 'notes'],
    [],
    'Invalid write recipe approval policy',
  )
  if (value.mode !== 'always' && value.mode !== 'threshold')
    invalid('Invalid write recipe approval policy')
  const reviewerRoles = stringList(value.reviewerRoles, 1, 8, 'Invalid write recipe approval policy', 32)
  for (const role of reviewerRoles) if (!ROLE_NAME.test(role)) invalid('Invalid write recipe approval policy')
  if (new Set(reviewerRoles).size !== reviewerRoles.length) invalid('Invalid write recipe approval policy')
  const chain = stringList(value.chain, 0, 8, 'Invalid write recipe approval policy', 32)
  for (const role of chain) if (!ROLE_NAME.test(role)) invalid('Invalid write recipe approval policy')
  if (typeof value.dualControl !== 'boolean') invalid('Invalid write recipe approval policy')
  const notes = boundedString(value.notes, 512, 'Invalid write recipe approval policy')
  const thresholds = objectList(
    value.thresholds,
    0,
    8,
    'Invalid write recipe approval policy',
  ).map((entry) => {
    checkKeys(
      entry,
      ['field', 'operator', 'amount'],
      ['reviewerRoles', 'dualControl'],
      'Invalid write recipe approval threshold',
    )
    const field = boundedString(entry.field, 64, 'Invalid write recipe approval threshold')
    if (!FIELD_NAME.test(field)) invalid('Invalid write recipe approval threshold')
    if (!tools.some((tool) => tool.write && tool.input.some((input) => input.name === field)))
      invalid('Invalid write recipe approval threshold field')
    if (entry.operator !== '>' && entry.operator !== '>=')
      invalid('Invalid write recipe approval threshold')
    if (typeof entry.amount !== 'number' || !Number.isFinite(entry.amount) || entry.amount < 0)
      invalid('Invalid write recipe approval threshold')
    const threshold: RecipeApprovalThreshold = {
      field,
      operator: entry.operator,
      amount: entry.amount,
    }
    if (entry.reviewerRoles !== undefined) {
      const roles = stringList(entry.reviewerRoles, 1, 8, 'Invalid write recipe approval threshold', 32)
      for (const role of roles) {
        if (!ROLE_NAME.test(role) || !reviewerRoles.includes(role))
          invalid('Invalid write recipe approval threshold')
      }
      threshold.reviewerRoles = roles
    }
    if (entry.dualControl !== undefined) {
      if (typeof entry.dualControl !== 'boolean') invalid('Invalid write recipe approval threshold')
      threshold.dualControl = entry.dualControl
    }
    return threshold
  })
  if (value.mode === 'threshold' && !thresholds.length)
    invalid('Threshold write recipe approval policy requires thresholds')
  return {
    mode: value.mode,
    reviewerRoles,
    chain,
    dualControl: value.dualControl,
    thresholds,
    notes,
  }
}

/** Strictly validate one recipe. Unknown keys, unsafe strings, secrets and bad bounds fail closed. */
export function parseRecipe(value: unknown): WriteRecipe {
  if (!isPlainObject(value)) invalid()
  assertNoSecrets(value)
  checkKeys(
    value,
    ['id', 'name', 'system', 'version', 'status', 'verified', 'description', 'risk', 'approval', 'sandbox', 'tools', 'notes'],
    [],
    'Invalid write recipe',
  )
  const id = boundedString(value.id, 64, 'Invalid write recipe id')
  if (!RECIPE_ID.test(id)) invalid('Invalid write recipe id')
  const name = boundedString(value.name, 128, 'Invalid write recipe')
  const system = boundedString(value.system, 128, 'Invalid write recipe')
  const version = boundedString(value.version, 32, 'Invalid write recipe version')
  if (!VERSION.test(version)) invalid('Invalid write recipe version')
  if (value.status !== 'contract-skeleton') invalid('Write recipes must be marked contract-skeleton')
  if (value.verified !== false) invalid('Write recipes must not claim vendor verification')
  const description = boundedString(value.description, 512, 'Invalid write recipe')
  if (!isPlainObject(value.risk)) invalid('Invalid write recipe risk')
  checkKeys(value.risk, ['level', 'reasons'], [], 'Invalid write recipe risk')
  if (value.risk.level !== 'low' && value.risk.level !== 'medium' && value.risk.level !== 'high')
    invalid('Invalid write recipe risk')
  const reasons = stringList(value.risk.reasons, 1, 8, 'Invalid write recipe risk')
  if (!isPlainObject(value.sandbox)) invalid('Invalid write recipe sandbox')
  checkKeys(value.sandbox, ['supported', 'basePath', 'lostReply', 'notes'], [], 'Invalid write recipe sandbox')
  if (value.sandbox.supported !== true) invalid('Invalid write recipe sandbox')
  if (typeof value.sandbox.lostReply !== 'boolean') invalid('Invalid write recipe sandbox')
  const basePath = boundedString(value.sandbox.basePath, 128, 'Invalid write recipe sandbox')
  if (!BASE_PATH.test(basePath) || basePath.split('/').some((part) => part === '..' || part === '.'))
    invalid('Invalid write recipe sandbox')
  const sandboxNotes = boundedString(value.sandbox.notes, 256, 'Invalid write recipe sandbox')
  const tools = objectList(value.tools, 1, RECIPE_MAX_TOOLS, 'Invalid write recipe tools').map(
    (tool) => parseTool(tool, basePath),
  )
  if (new Set(tools.map((tool) => tool.name)).size !== tools.length)
    invalid('Duplicate write recipe tool name')
  if (!tools.some((tool) => tool.write)) invalid('Write recipe requires at least one write tool')
  const approval = parseApproval(value.approval, tools)
  const notes = stringList(value.notes, 1, 8, 'Invalid write recipe notes')
  return {
    id,
    name,
    system,
    version,
    status: 'contract-skeleton',
    verified: false,
    description,
    risk: { level: value.risk.level, reasons },
    approval,
    sandbox: {
      supported: true,
      basePath,
      lostReply: value.sandbox.lostReply,
      notes: sandboxNotes,
    },
    tools,
    notes,
  }
}

const BUILTIN_RECIPE_DATA: unknown[] = [
  {
    "id": "sap-s4hana",
    "name": "SAP S/4HANA",
    "system": "SAP S/4HANA",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Purchase order creation and approval mapping for SAP S/4HANA (contract skeleton).",
    "risk": {
      "level": "high",
      "reasons": [
        "Financial procurement write",
        "Approval/dual-control candidate"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager",
        "finance"
      ],
      "chain": [
        "manager",
        "finance"
      ],
      "dualControl": false,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 1000000,
          "reviewerRoles": [
            "manager",
            "finance"
          ],
          "dualControl": true
        }
      ],
      "notes": "Always require approval for create/approve in the kernel; the threshold marks high-value dual-control escalation for the host chain."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/sap-s4hana",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "sap.purchaseOrder.create",
        "description": "Create a purchase order (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/sap-s4hana/purchase-orders",
        "input": [
          {
            "name": "purchaseOrderId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the PO reference/idempotency key.",
            "maxLength": 128
          },
          {
            "name": "vendorId",
            "type": "string",
            "required": true,
            "description": "Vendor identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Order amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          },
          {
            "name": "description",
            "type": "string",
            "required": false,
            "description": "Optional order description.",
            "maxLength": 512
          }
        ],
        "idempotencyKey": {
          "field": "purchaseOrderId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/sap-s4hana/purchase-orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "sap.purchaseOrder.approve",
        "description": "Approve a purchase order (contract skeleton).",
        "operation": "approve",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/sap-s4hana/purchase-orders/{idempotencyKey}/approve",
        "input": [
          {
            "name": "purchaseOrderId",
            "type": "string",
            "required": true,
            "description": "Business key of the purchase order to approve.",
            "maxLength": 128
          },
          {
            "name": "approvalNote",
            "type": "string",
            "required": false,
            "description": "Optional reviewer note.",
            "maxLength": 512
          }
        ],
        "idempotencyKey": {
          "field": "purchaseOrderId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/sap-s4hana/purchase-orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "sap.purchaseOrder.list",
        "description": "List purchase orders (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/sap-s4hana/purchase-orders",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real SAP S/4HANA tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "Real SAP OData/API paths, authentication and receipt status fields must be verified per tenant; not done here."
    ]
  },
  {
    "id": "netsuite",
    "name": "Oracle NetSuite",
    "system": "Oracle NetSuite",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Purchase order and vendor bill creation mapping for Oracle NetSuite (contract skeleton).",
    "risk": {
      "level": "high",
      "reasons": [
        "Financial procurement/payables write",
        "External idempotency mapping required"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager",
        "finance"
      ],
      "chain": [
        "manager",
        "finance"
      ],
      "dualControl": false,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 1000000,
          "reviewerRoles": [
            "manager",
            "finance"
          ],
          "dualControl": true
        }
      ],
      "notes": "Always require approval for writes in the kernel; high-value escalation metadata is for the host chain."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/netsuite",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "netsuite.purchaseOrder.create",
        "description": "Create a purchase order (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/netsuite/purchase-orders",
        "input": [
          {
            "name": "purchaseOrderId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the NetSuite PO external id.",
            "maxLength": 128
          },
          {
            "name": "vendorId",
            "type": "string",
            "required": true,
            "description": "Vendor identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Order amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          },
          {
            "name": "memo",
            "type": "string",
            "required": false,
            "description": "Optional memo.",
            "maxLength": 512
          }
        ],
        "idempotencyKey": {
          "field": "purchaseOrderId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/netsuite/purchase-orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "netsuite.vendorBill.create",
        "description": "Create a vendor bill (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/netsuite/vendor-bills",
        "input": [
          {
            "name": "vendorBillId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the vendor bill external id.",
            "maxLength": 128
          },
          {
            "name": "vendorId",
            "type": "string",
            "required": true,
            "description": "Vendor identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Bill amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          },
          {
            "name": "invoiceRef",
            "type": "string",
            "required": false,
            "description": "Optional vendor invoice reference.",
            "maxLength": 128
          }
        ],
        "idempotencyKey": {
          "field": "vendorBillId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/netsuite/vendor-bills/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "netsuite.vendorBill.list",
        "description": "List vendor bills (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/netsuite/vendor-bills",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real Oracle NetSuite tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "NetSuite external id semantics and REST/SuiteTalk paths are not verified here."
    ]
  },
  {
    "id": "dynamics",
    "name": "Microsoft Dynamics 365",
    "system": "Microsoft Dynamics 365",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Sales order and invoice creation mapping for Microsoft Dynamics 365 (contract skeleton).",
    "risk": {
      "level": "high",
      "reasons": [
        "Financial order/invoice write",
        "Approval escalation candidate"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager",
        "finance"
      ],
      "chain": [
        "manager",
        "finance"
      ],
      "dualControl": false,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 1000000,
          "reviewerRoles": [
            "manager",
            "finance"
          ],
          "dualControl": true
        }
      ],
      "notes": "Always require approval for writes in the kernel; high-value escalation metadata is for the host chain."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/dynamics",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "dynamics.salesOrder.create",
        "description": "Create a sales order (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/dynamics/sales-orders",
        "input": [
          {
            "name": "orderId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Dynamics order idempotency key.",
            "maxLength": 128
          },
          {
            "name": "accountId",
            "type": "string",
            "required": true,
            "description": "Customer account identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Order amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "orderId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/dynamics/sales-orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "dynamics.invoice.create",
        "description": "Create an invoice (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/dynamics/invoices",
        "input": [
          {
            "name": "invoiceId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Dynamics invoice idempotency key.",
            "maxLength": 128
          },
          {
            "name": "accountId",
            "type": "string",
            "required": true,
            "description": "Customer account identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Invoice amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "invoiceId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/dynamics/invoices/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "dynamics.invoice.list",
        "description": "List invoices (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/dynamics/invoices",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real Microsoft Dynamics 365 tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "Dynamics Web API paths, auth and change tracking are not verified here."
    ]
  },
  {
    "id": "salesforce",
    "name": "Salesforce",
    "system": "Salesforce",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Opportunity update and order creation mapping for Salesforce (contract skeleton).",
    "risk": {
      "level": "medium",
      "reasons": [
        "CRM record update/write",
        "External idempotency mapping required"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager"
      ],
      "chain": [
        "manager"
      ],
      "dualControl": false,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 500000,
          "reviewerRoles": [
            "manager"
          ],
          "dualControl": true
        }
      ],
      "notes": "Always require approval for writes in the kernel; high-value escalation metadata is for the host chain."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/salesforce",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "salesforce.opportunity.update",
        "description": "Update an opportunity (contract skeleton).",
        "operation": "update",
        "readOnly": false,
        "write": true,
        "method": "PATCH",
        "path": "/salesforce/opportunities/{idempotencyKey}",
        "input": [
          {
            "name": "opportunityId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Salesforce opportunity id.",
            "maxLength": 128
          },
          {
            "name": "stage",
            "type": "string",
            "required": true,
            "description": "Target opportunity stage.",
            "maxLength": 64
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Opportunity amount in cents.",
            "min": 0,
            "max": 1000000000000
          }
        ],
        "idempotencyKey": {
          "field": "opportunityId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/salesforce/opportunities/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "salesforce.order.create",
        "description": "Create an order (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/salesforce/orders",
        "input": [
          {
            "name": "orderId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Salesforce order idempotency key.",
            "maxLength": 128
          },
          {
            "name": "accountId",
            "type": "string",
            "required": true,
            "description": "Customer account identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Order amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "orderId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/salesforce/orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "salesforce.order.list",
        "description": "List orders (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/salesforce/orders",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real Salesforce tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "Salesforce REST API paths, auth and update/receipt semantics are not verified here."
    ]
  },
  {
    "id": "kingdee",
    "name": "金蝶 Kingdee",
    "system": "金蝶云星空 (Kingdee)",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Purchase order and payment creation mapping for 金蝶 (contract skeleton).",
    "risk": {
      "level": "high",
      "reasons": [
        "Financial procurement/payment write",
        "Dual-control candidate"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager",
        "finance"
      ],
      "chain": [
        "manager",
        "finance"
      ],
      "dualControl": true,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 500000,
          "reviewerRoles": [
            "manager",
            "finance"
          ],
          "dualControl": true
        }
      ],
      "notes": "Always require approval for writes in the kernel; dual control and finance escalation are host-chain requirements."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/kingdee",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "kingdee.purchaseOrder.create",
        "description": "Create a purchase order (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/kingdee/purchase-orders",
        "input": [
          {
            "name": "billNo",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Kingdee purchase order bill number.",
            "maxLength": 128
          },
          {
            "name": "supplierId",
            "type": "string",
            "required": true,
            "description": "Supplier identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Order amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "billNo",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/kingdee/purchase-orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "kingdee.payment.create",
        "description": "Create a payment bill (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/kingdee/payments",
        "input": [
          {
            "name": "paymentNo",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Kingdee payment bill number.",
            "maxLength": 128
          },
          {
            "name": "supplierId",
            "type": "string",
            "required": true,
            "description": "Supplier identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Payment amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "paymentNo",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/kingdee/payments/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "kingdee.purchaseOrder.list",
        "description": "List purchase orders (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/kingdee/purchase-orders",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real 金蝶 Kingdee tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "金蝶 API paths, auth and bill number/receipt semantics are not verified here."
    ]
  },
  {
    "id": "yonyou",
    "name": "用友 Yonyou",
    "system": "用友 (Yonyou)",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Purchase order and payment creation mapping for 用友 (contract skeleton).",
    "risk": {
      "level": "high",
      "reasons": [
        "Financial procurement/payment write",
        "Dual-control candidate"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager",
        "finance"
      ],
      "chain": [
        "manager",
        "finance"
      ],
      "dualControl": true,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 500000,
          "reviewerRoles": [
            "manager",
            "finance"
          ],
          "dualControl": true
        }
      ],
      "notes": "Always require approval for writes in the kernel; dual control and finance escalation are host-chain requirements."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/yonyou",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "yonyou.purchaseOrder.create",
        "description": "Create a purchase order (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/yonyou/purchase-orders",
        "input": [
          {
            "name": "billNo",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Yonyou purchase order bill number.",
            "maxLength": 128
          },
          {
            "name": "supplierId",
            "type": "string",
            "required": true,
            "description": "Supplier identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Order amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "billNo",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/yonyou/purchase-orders/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "yonyou.payment.create",
        "description": "Create a payment bill (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/yonyou/payments",
        "input": [
          {
            "name": "paymentNo",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Yonyou payment bill number.",
            "maxLength": 128
          },
          {
            "name": "supplierId",
            "type": "string",
            "required": true,
            "description": "Supplier identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Payment amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "paymentNo",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/yonyou/payments/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "yonyou.purchaseOrder.list",
        "description": "List purchase orders (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/yonyou/purchase-orders",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real 用友 Yonyou tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "用友 API paths, auth and bill number/receipt semantics are not verified here."
    ]
  },
  {
    "id": "dingtalk-approval",
    "name": "钉钉审批 DingTalk Approval",
    "system": "钉钉审批 (DingTalk)",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Approval instance create/cancel mapping for 钉钉审批 (DingTalk) (contract skeleton).",
    "risk": {
      "level": "medium",
      "reasons": [
        "External approval instance write",
        "Target system is itself an approval workflow"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager"
      ],
      "chain": [
        "manager"
      ],
      "dualControl": false,
      "thresholds": [],
      "notes": "The target system is an approval workflow; the kernel gate here approves creating or cancelling the instance. No amount threshold is enforced by the kernel."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/dingtalk-approval",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "dingtalk.approval.create",
        "description": "Create an approval instance (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/dingtalk-approval/approvals",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the approval request/instance id.",
            "maxLength": 128
          },
          {
            "name": "title",
            "type": "string",
            "required": true,
            "description": "Approval title.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Requested amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "approverRole",
            "type": "string",
            "required": false,
            "description": "Requested approver role or group label.",
            "maxLength": 64
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/dingtalk-approval/approvals/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "dingtalk.approval.cancel",
        "description": "Cancel an approval instance (contract skeleton).",
        "operation": "cancel",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/dingtalk-approval/approvals/{idempotencyKey}/cancel",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Business key of the approval instance to cancel.",
            "maxLength": 128
          },
          {
            "name": "reason",
            "type": "string",
            "required": false,
            "description": "Optional cancellation reason.",
            "maxLength": 256
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/dingtalk-approval/approvals/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "dingtalk.approval.list",
        "description": "List approval instances (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/dingtalk-approval/approvals",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real 钉钉审批 (DingTalk) tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "The target system approval state is separate from the kernel approval state; map instance status/receipt fields per vendor."
    ]
  },
  {
    "id": "wecom-approval",
    "name": "企微审批 WeCom Approval",
    "system": "企微审批 (WeCom)",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Approval instance create/cancel mapping for 企微审批 (WeCom) (contract skeleton).",
    "risk": {
      "level": "medium",
      "reasons": [
        "External approval instance write",
        "Target system is itself an approval workflow"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager"
      ],
      "chain": [
        "manager"
      ],
      "dualControl": false,
      "thresholds": [],
      "notes": "The target system is an approval workflow; the kernel gate here approves creating or cancelling the instance. No amount threshold is enforced by the kernel."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/wecom-approval",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "wecom.approval.create",
        "description": "Create an approval instance (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/wecom-approval/approvals",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the approval request/instance id.",
            "maxLength": 128
          },
          {
            "name": "title",
            "type": "string",
            "required": true,
            "description": "Approval title.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Requested amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "approverRole",
            "type": "string",
            "required": false,
            "description": "Requested approver role or group label.",
            "maxLength": 64
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/wecom-approval/approvals/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "wecom.approval.cancel",
        "description": "Cancel an approval instance (contract skeleton).",
        "operation": "cancel",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/wecom-approval/approvals/{idempotencyKey}/cancel",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Business key of the approval instance to cancel.",
            "maxLength": 128
          },
          {
            "name": "reason",
            "type": "string",
            "required": false,
            "description": "Optional cancellation reason.",
            "maxLength": 256
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/wecom-approval/approvals/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "wecom.approval.list",
        "description": "List approval instances (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/wecom-approval/approvals",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real 企微审批 (WeCom) tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "The target system approval state is separate from the kernel approval state; map instance status/receipt fields per vendor."
    ]
  },
  {
    "id": "feishu-approval",
    "name": "飞书审批 Feishu Approval",
    "system": "飞书审批 (Feishu)",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Approval instance create/cancel mapping for 飞书审批 (Feishu) (contract skeleton).",
    "risk": {
      "level": "medium",
      "reasons": [
        "External approval instance write",
        "Target system is itself an approval workflow"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager"
      ],
      "chain": [
        "manager"
      ],
      "dualControl": false,
      "thresholds": [],
      "notes": "The target system is an approval workflow; the kernel gate here approves creating or cancelling the instance. No amount threshold is enforced by the kernel."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/feishu-approval",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "feishu.approval.create",
        "description": "Create an approval instance (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/feishu-approval/approvals",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the approval request/instance id.",
            "maxLength": 128
          },
          {
            "name": "title",
            "type": "string",
            "required": true,
            "description": "Approval title.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Requested amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "approverRole",
            "type": "string",
            "required": false,
            "description": "Requested approver role or group label.",
            "maxLength": 64
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/feishu-approval/approvals/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "feishu.approval.cancel",
        "description": "Cancel an approval instance (contract skeleton).",
        "operation": "cancel",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/feishu-approval/approvals/{idempotencyKey}/cancel",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Business key of the approval instance to cancel.",
            "maxLength": 128
          },
          {
            "name": "reason",
            "type": "string",
            "required": false,
            "description": "Optional cancellation reason.",
            "maxLength": 256
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/feishu-approval/approvals/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "feishu.approval.list",
        "description": "List approval instances (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/feishu-approval/approvals",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real 飞书审批 (Feishu) tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "The target system approval state is separate from the kernel approval state; map instance status/receipt fields per vendor."
    ]
  },
  {
    "id": "jira-servicenow",
    "name": "Jira / ServiceNow",
    "system": "Jira / ServiceNow",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Change, incident and service request creation mapping for Jira and ServiceNow (contract skeleton).",
    "risk": {
      "level": "medium",
      "reasons": [
        "Change management/ITSM write",
        "CAB/approval escalation candidate"
      ]
    },
    "approval": {
      "mode": "always",
      "reviewerRoles": [
        "manager"
      ],
      "chain": [
        "manager"
      ],
      "dualControl": false,
      "thresholds": [],
      "notes": "Always require approval for writes in the kernel; CAB/change-approval chain is a host-chain requirement."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/jira-servicenow",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "jira.change.create",
        "description": "Create a Jira change issue (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/jira-servicenow/jira-changes",
        "input": [
          {
            "name": "changeId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the Jira change issue key/idempotency key.",
            "maxLength": 128
          },
          {
            "name": "summary",
            "type": "string",
            "required": true,
            "description": "Change summary.",
            "maxLength": 256
          },
          {
            "name": "impact",
            "type": "string",
            "required": false,
            "description": "Optional impact note.",
            "maxLength": 512
          }
        ],
        "idempotencyKey": {
          "field": "changeId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/jira-servicenow/jira-changes/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "servicenow.change.create",
        "description": "Create a ServiceNow change request (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/jira-servicenow/servicenow-changes",
        "input": [
          {
            "name": "changeId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the ServiceNow change idempotency key.",
            "maxLength": 128
          },
          {
            "name": "summary",
            "type": "string",
            "required": true,
            "description": "Change summary.",
            "maxLength": 256
          },
          {
            "name": "impact",
            "type": "string",
            "required": false,
            "description": "Optional impact note.",
            "maxLength": 512
          }
        ],
        "idempotencyKey": {
          "field": "changeId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/jira-servicenow/servicenow-changes/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "servicenow.incident.create",
        "description": "Create a ServiceNow incident (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/jira-servicenow/servicenow-incidents",
        "input": [
          {
            "name": "incidentId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the ServiceNow incident idempotency key.",
            "maxLength": 128
          },
          {
            "name": "summary",
            "type": "string",
            "required": true,
            "description": "Incident summary.",
            "maxLength": 256
          },
          {
            "name": "severity",
            "type": "string",
            "required": false,
            "description": "Optional severity label.",
            "maxLength": 32
          }
        ],
        "idempotencyKey": {
          "field": "incidentId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/jira-servicenow/servicenow-incidents/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "servicenow.request.create",
        "description": "Create a ServiceNow service request (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/jira-servicenow/servicenow-requests",
        "input": [
          {
            "name": "requestId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the ServiceNow request idempotency key.",
            "maxLength": 128
          },
          {
            "name": "summary",
            "type": "string",
            "required": true,
            "description": "Request summary.",
            "maxLength": 256
          }
        ],
        "idempotencyKey": {
          "field": "requestId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/jira-servicenow/servicenow-requests/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "servicenow.request.list",
        "description": "List ServiceNow service requests (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/jira-servicenow/servicenow-requests",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real Jira / ServiceNow tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "Change/incident/request fields, transitions and approval semantics differ per vendor and project; not verified here."
    ]
  },
  {
    "id": "payment-refund",
    "name": "Payment / Refund",
    "system": "Payment / Refund",
    "version": "0.1.0",
    "status": "contract-skeleton",
    "verified": false,
    "description": "Refund and payout creation mapping for payment/refund systems (contract skeleton).",
    "risk": {
      "level": "high",
      "reasons": [
        "Money movement write",
        "Dual-control and finance escalation candidate"
      ]
    },
    "approval": {
      "mode": "threshold",
      "reviewerRoles": [
        "manager",
        "finance"
      ],
      "chain": [
        "manager",
        "finance"
      ],
      "dualControl": false,
      "thresholds": [
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 5000,
          "reviewerRoles": [
            "manager"
          ],
          "dualControl": false
        },
        {
          "field": "amountCents",
          "operator": ">",
          "amount": 500000,
          "reviewerRoles": [
            "manager",
            "finance"
          ],
          "dualControl": true
        }
      ],
      "notes": "At or below 5000 cents the write executes directly with a business key and receipt; above 5000 it requires approval; above 500000 declares finance/dual-control escalation (host chain)."
    },
    "sandbox": {
      "supported": true,
      "basePath": "/payment-refund",
      "lostReply": true,
      "notes": "Exercised against examples/guardrails/mock-erp.mjs only; no real vendor endpoint is called."
    },
    "tools": [
      {
        "name": "payment.refund.create",
        "description": "Create a refund (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/payment-refund/refunds",
        "input": [
          {
            "name": "refundId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the refund/payment idempotency key.",
            "maxLength": 128
          },
          {
            "name": "orderId",
            "type": "string",
            "required": true,
            "description": "Business order identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Refund amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "refundId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/payment-refund/refunds/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "payment.payout.create",
        "description": "Create a payout (contract skeleton).",
        "operation": "create",
        "readOnly": false,
        "write": true,
        "method": "POST",
        "path": "/payment-refund/payouts",
        "input": [
          {
            "name": "payoutId",
            "type": "string",
            "required": true,
            "description": "Caller business key mapped to the payout idempotency key.",
            "maxLength": 128
          },
          {
            "name": "recipientId",
            "type": "string",
            "required": true,
            "description": "Payee identifier.",
            "maxLength": 128
          },
          {
            "name": "amountCents",
            "type": "integer",
            "required": true,
            "description": "Payout amount in cents.",
            "min": 1,
            "max": 1000000000000
          },
          {
            "name": "currency",
            "type": "string",
            "required": true,
            "description": "ISO 4217 currency code.",
            "maxLength": 3
          }
        ],
        "idempotencyKey": {
          "field": "payoutId",
          "description": "Caller-supplied business key for this write; retries with the same key map to one write."
        },
        "receipt": {
          "method": "GET",
          "path": "/payment-refund/payouts/{idempotencyKey}",
          "statusField": "status",
          "outputField": "output",
          "idField": "id",
          "statusMap": {
            "completed": [
              "completed",
              "approved",
              "posted",
              "succeeded"
            ],
            "failed": [
              "failed",
              "rejected",
              "cancelled"
            ],
            "pending": [
              "pending",
              "submitted",
              "processing",
              "unknown"
            ]
          }
        }
      },
      {
        "name": "payment.refund.list",
        "description": "List refunds (contract skeleton).",
        "operation": "list",
        "readOnly": true,
        "write": false,
        "method": "GET",
        "path": "/payment-refund/refunds",
        "input": [
          {
            "name": "status",
            "type": "string",
            "required": false,
            "description": "Optional status filter.",
            "maxLength": 32
          }
        ],
        "notes": [
          "Read-only list/filter call; no receipt or approval required."
        ]
      }
    ],
    "notes": [
      "Contract skeleton with typical mapping only; not verified against a real Payment / Refund tenant/API. Adapt paths, auth, fields, statuses and receipt lookup to your vendor API version.",
      "Payment/refund APIs, settlement states and receipt semantics are provider-specific and not verified here."
    ]
  }
]

/** Built-in recipe library (validated contract skeletons; cloned by `loadRecipes()`). */
export const WRITE_RECIPES: readonly WriteRecipe[] = Object.freeze(
  BUILTIN_RECIPE_DATA.map((data) => parseRecipe(data)),
)

/** Return cloned built-in recipes. */
export function loadRecipes(): WriteRecipe[] {
  return WRITE_RECIPES.map((recipe) => cloneJson(recipe))
}

/** Look up one cloned built-in recipe by id. */
export function getRecipe(id: string): WriteRecipe {
  if (typeof id !== 'string' || !RECIPE_ID.test(id)) invalid('Invalid write recipe id')
  const recipe = WRITE_RECIPES.find((entry) => entry.id === id)
  if (!recipe) throw new GuardrailError('NOT_FOUND', 'Write recipe not found')
  return cloneJson(recipe)
}

/** Compact catalog descriptor (no paths/args/secrets). */
export function recipeCatalog(): {
  id: string
  name: string
  system: string
  version: string
  status: 'contract-skeleton'
  tools: { name: string; operation: RecipeOperation; readOnly: boolean; write: boolean }[]
}[] {
  return WRITE_RECIPES.map((recipe) => ({
    id: recipe.id,
    name: recipe.name,
    system: recipe.system,
    version: recipe.version,
    status: recipe.status,
    tools: recipe.tools.map((tool) => ({
      name: tool.name,
      operation: tool.operation,
      readOnly: tool.readOnly,
      write: tool.write,
    })),
  }))
}

/** Load and strictly validate one recipe JSON file (bounded 256 KiB; no secrets). */
export async function loadRecipeFile(file: string): Promise<WriteRecipe> {
  if (typeof file !== 'string' || !file.trim() || file.length > 1024 || /[\u0000-\u001f\u007f]/.test(file))
    invalid('Invalid write recipe file')
  let text: string
  try {
    const bytes = await readFile(file)
    if (bytes.byteLength > RECIPE_MAX_FILE_BYTES) invalid('Write recipe file exceeds limit')
    text = bytes.toString('utf8')
  } catch (error) {
    if (error instanceof GuardrailError) throw error
    invalid('Invalid write recipe file')
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    invalid('Invalid write recipe file')
  }
  return parseRecipe(data)
}

function validateRecipeInput(tool: RecipeTool, input: unknown): Record<string, unknown> {
  if (!isPlainObject(input)) invalid('Invalid write recipe arguments')
  const fields = new Map(tool.input.map((field) => [field.name, field]))
  for (const key of Object.keys(input))
    if (!fields.has(key)) invalid('Invalid write recipe arguments')
  const copy: Record<string, unknown> = {}
  for (const field of tool.input) {
    if (!Object.hasOwn(input, field.name)) {
      if (field.required) invalid('Invalid write recipe arguments')
      continue
    }
    const value = input[field.name]
    if (field.type === 'string') {
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        /[\u0000-\u001f\u007f]/.test(value) ||
        (field.maxLength !== undefined && value.length > field.maxLength)
      )
        invalid('Invalid write recipe arguments')
    } else if (field.type === 'integer') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      )
        invalid('Invalid write recipe arguments')
    } else if (field.type === 'number') {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      )
        invalid('Invalid write recipe arguments')
    } else if (typeof value !== 'boolean') invalid('Invalid write recipe arguments')
    copy[field.name] = value
  }
  return copy
}

function validateOptions(options: unknown): RecipeToolOptions {
  if (!isPlainObject(options)) invalid('Invalid write recipe tool options')
  checkKeys(
    options,
    ['baseURL'],
    [
      'fetch',
      'authorize',
      'reviewer',
      'reviewerRoles',
      'summary',
      'headers',
      'lostReply',
      'idempotencyKey',
      'allowRemote',
    ],
    'Invalid write recipe tool options',
  )
  const baseURL = boundedString(options.baseURL, 512, 'Invalid write recipe base URL')
  let url: URL
  try {
    url = new URL(baseURL)
  } catch {
    invalid('Invalid write recipe base URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') invalid('Invalid write recipe base URL')
  if (url.username || url.password || url.hash || url.search) invalid('Invalid write recipe base URL')
  const allowRemote = options.allowRemote === true
  if (options.allowRemote !== undefined && typeof options.allowRemote !== 'boolean')
    invalid('Invalid write recipe tool options')
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (!loopback && !allowRemote) invalid('Recipe base URL must be loopback unless allowRemote is true')
  for (const name of ['fetch', 'authorize', 'reviewer', 'reviewerRoles', 'summary', 'idempotencyKey']) {
    if (options[name] !== undefined && typeof options[name] !== 'function')
      invalid('Invalid write recipe tool options')
  }
  if (options.lostReply !== undefined && typeof options.lostReply !== 'boolean' && typeof options.lostReply !== 'function')
    invalid('Invalid write recipe tool options')
  let headers: Record<string, string> | undefined
  if (options.headers !== undefined) {
    if (!isPlainObject(options.headers)) invalid('Invalid write recipe headers')
    headers = {}
    for (const [name, value] of Object.entries(options.headers)) {
      if (
        !HEADER_NAME.test(name) ||
        RESERVED_HEADERS.has(name.toLowerCase()) ||
        typeof value !== 'string' ||
        value.length > 1024 ||
        /[\u0000-\u001f\u007f]/.test(value)
      )
        invalid('Invalid write recipe headers')
      headers[name] = value
    }
  }
  return {
    baseURL: baseURL.replace(/\/+$/, ''),
    ...(options.fetch !== undefined && { fetch: options.fetch as typeof fetch }),
    ...(options.authorize !== undefined && {
      authorize: options.authorize as RecipeToolOptions['authorize'],
    }),
    ...(options.reviewer !== undefined && { reviewer: options.reviewer as RecipeToolOptions['reviewer'] }),
    ...(options.reviewerRoles !== undefined && {
      reviewerRoles: options.reviewerRoles as RecipeToolOptions['reviewerRoles'],
    }),
    ...(options.summary !== undefined && { summary: options.summary as RecipeToolOptions['summary'] }),
    ...(headers && { headers }),
    ...(options.lostReply !== undefined && {
      lostReply: options.lostReply as RecipeToolOptions['lostReply'],
    }),
    ...(options.idempotencyKey !== undefined && {
      idempotencyKey: options.idempotencyKey as RecipeToolOptions['idempotencyKey'],
    }),
    allowRemote,
  }
}

function requiredFor(recipe: WriteRecipe, input: Record<string, unknown>): boolean {
  if (recipe.approval.mode === 'always') return true
  if (!recipe.approval.thresholds.length) return true
  for (const threshold of recipe.approval.thresholds) {
    const value = input[threshold.field]
    if (typeof value !== 'number' || !Number.isFinite(value)) return true
    if (threshold.operator === '>' ? value > threshold.amount : value >= threshold.amount) return true
  }
  return false
}

async function businessKey(
  tool: RecipeTool,
  input: Record<string, unknown>,
  override: RecipeToolOptions['idempotencyKey'],
  principal: GuardrailPrincipal,
  recipe: WriteRecipe,
): Promise<string> {
  if (override) return override(input, principal, recipe, tool)
  return input[tool.idempotencyKey!.field] as string
}

function statusFor(tool: RecipeTool, value: unknown): 'completed' | 'failed' | 'pending' | 'unknown' {
  if (typeof value !== 'string') return 'unknown'
  const map = tool.receipt!.statusMap
  if (map.completed.includes(value)) return 'completed'
  if (map.failed.includes(value)) return 'failed'
  if (map.pending.includes(value)) return 'pending'
  return 'unknown'
}

function headerRecord(options: RecipeToolOptions): Record<string, string> {
  return { ...(options.headers ?? {}) }
}

function requestHeaders(
  options: RecipeToolOptions,
  tool: RecipeTool,
  context: ExecuteContext,
  input: Record<string, unknown>,
): Record<string, string> {
  const headers = headerRecord(options)
  headers.accept = 'application/json'
  if (tool.write) {
    headers['content-type'] = 'application/json'
    headers['idempotency-key'] = context.idempotencyKey
    const lost =
      typeof options.lostReply === 'function'
        ? options.lostReply(input, tool)
        : options.lostReply === true
    if (lost) headers['x-mock-lost-reply'] = '1'
  }
  return headers
}

async function readResponse(response: Response, detail: string): Promise<unknown> {
  let text: string
  try {
    text = await response.text()
  } catch {
    throw new GuardrailError('TOOL_FAILED', detail)
  }
  if (byteLength(text) > RECIPE_MAX_RESPONSE_BYTES)
    throw new GuardrailError('INVALID_OUTPUT', 'ERP response exceeds limit')
  try {
    return JSON.parse(text)
  } catch {
    throw new GuardrailError('INVALID_OUTPUT', 'Invalid ERP response')
  }
}

async function executeRead(
  tool: RecipeTool,
  input: Record<string, unknown>,
  options: RecipeToolOptions,
  context: ExecuteContext,
): Promise<unknown> {
  if (!isPlainObject(input)) invalid('Invalid write recipe arguments')
  const url = options.baseURL + tool.path
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(url, {
      method: tool.method,
      headers: headerRecord(options),
      signal: context.signal,
      redirect: 'error',
    })
  } catch {
    if (context.signal?.aborted) throw new GuardrailError('ABORTED')
    throw new GuardrailError('TOOL_FAILED', 'ERP request failed')
  }
  if (!response.ok) throw new GuardrailError('TOOL_FAILED', 'ERP request failed')
  return readResponse(response, 'ERP request failed')
}

async function executeWrite(
  tool: RecipeTool,
  input: Record<string, unknown>,
  options: RecipeToolOptions,
  context: ExecuteContext,
): Promise<unknown> {
  const url = options.baseURL + tool.path.replace('{idempotencyKey}', encodeURIComponent(context.idempotencyKey))
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(url, {
      method: tool.method,
      headers: requestHeaders(options, tool, context, input),
      body: JSON.stringify(input),
      signal: context.signal,
      redirect: 'error',
    })
  } catch {
    if (context.signal?.aborted) throw new GuardrailError('ABORTED')
    throw new GuardrailError('TOOL_FAILED', 'ERP write request failed or its reply was lost')
  }
  if (!response.ok) throw new GuardrailError('TOOL_FAILED', 'ERP write failed')
  const body = await readResponse(response, 'ERP write failed')
  if (!isPlainObject(body)) throw new GuardrailError('INVALID_OUTPUT', 'Invalid ERP response')
  const status = statusFor(tool, body[tool.receipt!.statusField])
  if (status === 'completed') {
    const output = body[tool.receipt!.outputField]
    if (output === undefined || output === null)
      throw new GuardrailError('INVALID_OUTPUT', 'Invalid ERP receipt output')
    return output
  }
  if (status === 'failed')
    throw new GuardrailError('TOOL_FAILED', 'ERP write failed', { knownFailure: true })
  throw new GuardrailError('TOOL_FAILED', 'ERP write outcome is unknown')
}

async function reconcileWrite(
  tool: RecipeTool,
  context: ReconcileContext,
  options: RecipeToolOptions,
): Promise<ReconcileResult> {
  const url = options.baseURL + tool.receipt!.path.replace('{idempotencyKey}', encodeURIComponent(context.idempotencyKey))
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(url, {
      method: 'GET',
      headers: headerRecord(options),
      redirect: 'error',
    })
  } catch {
    return null
  }
  if (!response.ok) return null
  let body: unknown
  try {
    body = await readResponse(response, 'ERP receipt request failed')
  } catch {
    return null
  }
  if (!isPlainObject(body)) return null
  const status = statusFor(tool, body[tool.receipt!.statusField])
  if (status === 'completed') {
    const output = body[tool.receipt!.outputField]
    if (output === undefined || output === null) return null
    return { status: 'completed', output }
  }
  if (status === 'failed') return { status: 'failed' }
  return null
}

/**
 * Map one recipe tool to a kernel `GuardrailTool`.
 *
 * Hosts must provide `baseURL` and an `authorize` predicate (default denies).
 * Write tools use the recipe's business-key field, receipt lookup and approval
 * policy; suspended approval chains/dual control beyond one kernel approval are
 * host responsibilities.
 */
export function createRecipeTool(
  recipeInput: WriteRecipe | unknown,
  toolName: string,
  optionsInput: RecipeToolOptions,
): GuardrailTool {
  const recipe = parseRecipe(recipeInput)
  if (typeof toolName !== 'string' || !TOOL_NAME.test(toolName)) invalid('Invalid write recipe tool')
  const tool = recipe.tools.find((entry) => entry.name === toolName)
  if (!tool) throw new GuardrailError('NOT_FOUND', 'Recipe tool not found')
  const options = validateOptions(optionsInput)
  const authorize = options.authorize
  const reviewer = options.reviewer
  const reviewerRoles = options.reviewerRoles
  const keyOverride = options.idempotencyKey
  const summaryOverride = options.summary
  const guardrailTool: GuardrailTool = {
    name: tool.name,
    description: recipe.system + ': ' + tool.description,
    readOnly: tool.readOnly,
    destructive: tool.write,
    async authorize(principal, input) {
      if (!authorize) return false
      try {
        return (await authorize(principal, input as Record<string, unknown>, recipe, tool)) === true
      } catch {
        return false
      }
    },
    execute: async (input, context) => {
      const validated = validateRecipeInput(tool, input)
      if (tool.readOnly) return executeRead(tool, validated, options, context)
      return executeWrite(tool, validated, options, context)
    },
  }
  if (!tool.write) return guardrailTool
  guardrailTool.approval = {
    required: async (input) => {
      const validated = validateRecipeInput(tool, input)
      return requiredFor(recipe, validated)
    },
    async reviewer(candidate, view) {
      if (reviewer) {
        try {
          return (await reviewer(candidate, view, recipe, tool)) === true
        } catch {
          return false
        }
      }
      if (reviewerRoles) {
        try {
          const roles = await reviewerRoles(candidate, recipe, tool)
          if (typeof roles === 'string') return recipe.approval.reviewerRoles.includes(roles)
          if (!Array.isArray(roles)) return false
          return roles.some((role) => typeof role === 'string' && recipe.approval.reviewerRoles.includes(role))
        } catch {
          return false
        }
      }
      return true
    },
    async summary(input, principal) {
      const validated = validateRecipeInput(tool, input)
      if (summaryOverride) return summaryOverride(validated, principal, recipe, tool)
      let key: unknown
      try {
        key = await businessKey(tool, validated, keyOverride, principal, recipe)
      } catch {
        key = undefined
      }
      return typeof key === 'string' && key.trim()
        ? 'Approve ' + tool.name + ' (' + recipe.system + ', ' + tool.idempotencyKey!.field + '=' + key + ')'
        : 'Approve ' + tool.name + ' (' + recipe.system + ')'
    },
    async idempotencyKey(input, principal) {
      const validated = validateRecipeInput(tool, input)
      const key = await businessKey(tool, validated, keyOverride, principal, recipe)
      return validateIdempotencyKey(key)
    },
  }
  guardrailTool.reconcile = (context) => reconcileWrite(tool, context, options)
  return guardrailTool
}

/** Map every tool in a recipe to kernel `GuardrailTool`s. */
export function createRecipeTools(
  recipeInput: WriteRecipe | unknown,
  optionsInput: RecipeToolOptions,
): GuardrailTool[] {
  const recipe = parseRecipe(recipeInput)
  return recipe.tools.map((tool) => createRecipeTool(recipe, tool.name, optionsInput))
}
