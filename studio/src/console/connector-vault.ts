import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { httpServiceId } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { safeMappingKey, sensitiveMappingKey } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import { connectorServices } from './connector-sources.js'

const identity = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const id = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/).refine(v => v !== 'demo' && safeMappingKey(v))
const token = z.string().regex(/^[!-~]{1,8192}$/)
export const serviceTokens = z.record(httpServiceId, z.union([token, z.literal('')]))
const action = z.union([
  z.strictObject({ type: z.literal('draft'), id, config: z.unknown(), token: z.union([token, z.literal('')]).optional(),
    serviceTokens: serviceTokens.optional() }),
  z.strictObject({ type: z.enum(['publish', 'disable', 'rollback', 'discard']), id }),
])
const maxBytes = 128 * 1024
const sealed = z.string().min(40).max(4 * Math.ceil((maxBytes + 28) / 3))
const entry = z.strictObject({ id, draft: sealed.optional(), live: sealed.optional(), previous: sealed.optional() })
  .refine(row => !!(row.draft || row.live || row.previous))

// Stored as part of the console's versioned checkpoint, never in a process-local registry.
export const connectorVaultState = z.array(entry).max(48).refine(rows =>
  new Set(rows.map(row => row.id)).size === rows.length &&
  rows.reduce((n, r) => n + (r.draft?.length ?? 0) + (r.live?.length ?? 0) + (r.previous?.length ?? 0), 0) <= 4 * 1024 * 1024)
type State = z.infer<typeof connectorVaultState>
type Slot = 'draft' | 'live' | 'previous'
type Config = Record<string, unknown>
type Snapshot = { config: Config; token: string; serviceTokens?: Record<string, string>; revision: string; actor: string; time: number }

function invalid(): never { throw new AppError('INVALID_INPUT') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }

// Operation and access schemas are checked by the host. The vault checks the
// destination and keeps secrets and prototype-related keys out of the editable JSON.
function configuration(value: unknown, name: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  const config = value as Config
  const { baseURL, authHeader } = config
  if (config.id !== name || config.kind !== 'openapi' || Object.hasOwn(config, 'revision') ||
      typeof baseURL !== 'string' || baseURL.length > 2048 || !/^https:\/\/[^/]/.test(baseURL) ||
      /[\\\s@?#\p{C}]/u.test(baseURL) ||
      !URL.canParse(baseURL) || (authHeader !== undefined &&
        (typeof authHeader !== 'string' || !/^x-(api-key|access-token)$/i.test(authHeader)))) invalid()
  return config
}

function checkJson(config: Config, secret: string) {
  let count = 0
  const containsSecret = (s: string) => s === secret || (secret.length >= 12 && s.includes(secret))
  function visit(value: unknown, depth: number) {
    if (++count > 16000 || depth > 32) throw new AppError('QUOTA_EXCEEDED')
    if (typeof value === 'string') {
      if (containsSecret(value)) invalid()
      return
    }
    if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return
    if (!value || typeof value !== 'object') invalid()
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== null && prototype !== Object.prototype) invalid()
    for (const [key, child] of Object.entries(value)) {
      if (!safeMappingKey(key) || sensitiveMappingKey(key) || containsSecret(key)) invalid()
      visit(child, depth + 1)
    }
  }
  visit(config, 0)
}

export function createConnectorVault(tenant: string, master: string) {
  if (!identity.safeParse(tenant).success || typeof master !== 'string' || !/^[a-f0-9]{64}$/.test(master)) invalid()
  // Follow shared-sso's key separation and model-catalog's authenticated envelope.
  const root = Buffer.from(master, 'hex')
  const key = createHmac('sha256', root).update(JSON.stringify(['studio.connector-vault.v1', tenant])).digest()
  const aad = (name: string, slot: Slot | 'watch') => Buffer.from(JSON.stringify([tenant, name, slot]))

  function seal(name: string, slot: Slot | 'watch', snapshot: Snapshot) {
    const raw = JSON.stringify(snapshot)
    if (Buffer.byteLength(raw) > maxBytes) throw new AppError('QUOTA_EXCEEDED')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(aad(name, slot))
    const body = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64')
  }

  function open(name: string, slot: Slot | 'watch', encoded: string): Snapshot {
    try {
      const bytes = Buffer.from(encoded, 'base64')
      if (bytes.toString('base64') !== encoded) invalid()
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 })
      decipher.setAAD(aad(name, slot))
      decipher.setAuthTag(bytes.subarray(12, 28))
      const data = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
      try { return JSON.parse(data.toString('utf8')) } finally { data.fill(0) }
    } catch { throw new AppError('NOT_CONFIGURED') }
  }

  function read(state: State | undefined) {
    const parsed = connectorVaultState.safeParse(state === undefined ? [] : state)
    return parsed.success ? parsed.data : invalid()
  }

  function view(state?: State) {
    return read(state).map(row => {
      function describe(slot: Slot) {
        const { config, revision, actor, time } = open(row.id, slot, row[slot]!)
        return { config, revision, actor, time }
      }
      return { id: row.id,
        ...(row.draft && { draft: describe('draft') }),
        ...(row.live && { live: describe('live') }),
        ...(row.previous && { previous: describe('previous') }) }
    })
  }

  function binding(name: string, slot: Slot, encoded: string) {
    const { config, token, serviceTokens, revision } = open(name, slot, encoded)
    return { config, token, serviceTokens, revision }
  }
  function active(state?: State) {
    return read(state).flatMap(row => row.live ? [binding(row.id, 'live', row.live)] : [])
  }
  function pending(state: State | undefined, name: string) {
    const row = read(state).find(item => item.id === name)
    return row?.draft ? binding(name, 'draft', row.draft) : conflict()
  }

  function apply(state: State | undefined, input: unknown, actor: string): State {
    const parsed = action.safeParse(input)
    if (!parsed.success || !identity.safeParse(actor).success) invalid()
    const cmd = parsed.data
    const name = cmd.id
    const rows = read(state)
    let row = rows.find(item => item.id === name)
    if (!row) {
      if (cmd.type !== 'draft') conflict()
      row = { id: name }
      rows.push(row)
    }
    const stamp = { revision: randomBytes(12).toString('hex'), time: Date.now(), actor }
    if (cmd.type === 'draft') {
      const config = configuration(cmd.config, name)
      const services = connectorServices.safeParse(config.services ?? [])
      if (!services.success || Object.keys(cmd.serviceTokens ?? {}).some(key => !services.data.some(s => s.id === key))) invalid()
      const from = row.draft ? 'draft' : 'live'
      const encoded = row[from]
      const prior = encoded ? open(name, from, encoded) : undefined
      function checked(secret: string | undefined) {
        if (!secret || (/^[a-f0-9]{64}$/i.test(secret) && timingSafeEqual(root, Buffer.from(secret, 'hex')))) invalid()
        checkJson(config, secret)
        return secret
      }
      if (!cmd.token && (!prior || prior.config.baseURL !== config.baseURL || prior.config.sourceId !== config.sourceId ||
          !isDeepStrictEqual(prior.config.profile, config.profile) ||
          String(prior.config.authHeader).toLowerCase() !== String(config.authHeader).toLowerCase())) invalid()
      const main = checked(cmd.token || prior?.token)
      const previous = connectorServices.safeParse(prior?.config.services ?? [])
      if (!previous.success) invalid()
      const extras: Record<string, string> = {}
      for (const service of services.data) {
        // Reordering steps cannot move credentials between slots. Changing a host,
        // base path, auth scheme or credential source requires an explicit new value.
        const supplied = cmd.serviceTokens?.[service.id]
        if (!supplied && !isDeepStrictEqual(previous.data.find(s => s.id === service.id), service)) invalid()
        extras[service.id] = checked(supplied || prior?.serviceTokens?.[service.id])
      }
      row.draft = seal(name, 'draft', { config, token: main,
        ...(services.data.length && { serviceTokens: extras }), ...stamp })
    } else if (cmd.type === 'discard') {
      if (!row.draft) conflict()
      delete row.draft
    } else {
      if (cmd.type === 'rollback' && row.draft) conflict()
      const from = cmd.type === 'publish' ? 'draft' : cmd.type === 'rollback' ? 'previous' : 'live'
      const encoded = row[from]
      if (!encoded) conflict()
      const target = open(name, from, encoded)
      // Re-seal when moving between slots. A draft cannot be promoted by copying
      // ciphertext. Rollback is a new activation and cannot revive an old approval.
      if (row.live) row.previous = seal(name, 'previous', from === 'live' ? target : open(name, 'live', row.live))
      else if (from === 'previous') delete row.previous
      if (cmd.type === 'disable') delete row.live
      else row.live = seal(name, 'live', { ...target, ...stamp })
      if (cmd.type === 'publish') delete row.draft
    }
    const next = connectorVaultState.safeParse(rows.filter(r => r.draft || r.live || r.previous))
    if (!next.success) throw new AppError('QUOTA_EXCEEDED')
    return next.data
  }

  // A scheduled staging input may include a private test record identifier.
  // Bind it to the exact monitor generation, separately from any release slot.
  function sealInput(id: string, generation: string, input: string) {
    return seal(id, 'watch', { config: {}, revision: generation, token: input, actor: 'system', time: Date.now() })
  }
  function readInput(id: string, generation: string, value: string) {
    const saved = open(id, 'watch', value)
    if (saved.revision !== generation) conflict()
    return saved.token
  }
  return { view, active, pending, apply, sealInput, readInput }
}
