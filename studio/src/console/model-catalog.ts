import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import { registration, usage, type StudioProvider } from './cost.js'
import { createModelGateway, type ModelGatewayRoute } from './model-gateway.js'

const defaultOpenAIBaseURL = 'https://api.openai.com/v1'
// Gemini's model-specific path is added by the gateway.
const nativeBaseURLs = {
  deepseek: 'https://api.deepseek.com',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}
const baseURL = z.string().max(2048).refine(value => {
  if (!/^https:\/\/[^/@]+(?:\/|$)/.test(value) || /[?#\\\s\p{C}]/u.test(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch { return false }
})
const id = registration.shape.id
const name = registration.shape.name
const protocol = z.enum(['deepseek', 'openai', 'zhipu', 'anthropic', 'gemini'])
const version = z.int().positive()
const apiKey = z.string().regex(/^[!-~]{1,4096}$/)
const encryptedKey = z.string().min(40).max(5500)
  .refine(value => Buffer.from(value, 'base64').toString('base64') === value)
const vendorFields = { id, name, protocol, baseURL: baseURL.optional() }
const vendor = z.strictObject({ ...vendorFields, keyVersion: version, encryptedKey })
  .refine(row => (row.protocol === 'openai') === (row.baseURL !== undefined))
const model = z.string().regex(/^[!-~]{1,100}$/)
const geminiModel = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/
const routeFields = {
  id, vendor: id, name, model, rates: registration.shape.rates.strict(),
  apps: z.array(id).min(1).max(256).optional(),
  maxOutputTokens: z.int().min(1).max(16000).optional(),
  timeoutMs: z.int().min(100).max(120000).optional(),
  maxConcurrent: z.int().min(1).max(256).optional(),
  responseModels: z.array(model).min(1).max(32).optional(),
  tokenField: z.enum(['max_completion_tokens', 'max_tokens']).optional(),
}
const route = z.strictObject(routeFields)
const distinct = (items: readonly { id: string }[]) => new Set(items.map(item => item.id)).size === items.length

export const modelCatalog = z.strictObject({
  vendors: z.array(vendor).max(32).refine(distinct),
  routes: z.array(route).max(32).refine(distinct),
}).refine(({ vendors, routes }) => {
  const protocols = new Map(vendors.map(row => [row.id, row.protocol]))
  return routes.every(row => {
    const protocol = protocols.get(row.vendor)
    return protocol !== undefined && (protocol === 'openai' || row.tokenField === undefined) &&
      (protocol !== 'gemini' || geminiModel.test(row.model))
  })
})

export const catalogAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('vendorCreate'), version, ...vendorFields, apiKey })
    .refine(row => row.protocol === 'openai' || row.baseURL === undefined),
  z.strictObject({ type: z.literal('vendorRename'), version, id, name }),
  z.strictObject({ type: z.literal('vendorRotate'), version, id, apiKey }),
  z.strictObject({ type: z.literal('vendorRemove'), version, id }),
  z.strictObject({ type: z.literal('modelCreate'), version, ...routeFields }),
  z.strictObject({ type: z.literal('modelUpdate'), version, ...routeFields }),
  z.strictObject({ type: z.literal('modelRemove'), version, id }),
  z.strictObject({ type: z.literal('modelProbe'), version, id }),
])

type Data = z.infer<typeof modelCatalog>
type CatalogAction = z.input<typeof catalogAction>
type Vendor = z.infer<typeof vendor>

export interface ModelManagementOptions {
  key: string
  openAIBaseURLs?: readonly string[]
  /** Trusted HTTPS origins for managed, server-side API connectors. */
  connectorOrigins?: readonly string[]
  /** Anonymous document imports are opt-in and independent of credentialed API traffic. */
  connectorDocumentOrigins?: readonly string[]
  /** Only these API origins may exchange OAuth credentials at the paired issuer endpoint. */
  connectorIssuers?: readonly { origin: string; endpoint: string }[]
  wrapProviders?: (providers: readonly StudioProvider[]) => readonly StudioProvider[]
}

export function createModelCatalog(tenant: string, options: ModelManagementOptions, staticProviders: readonly StudioProvider[]) {
  if (!id.safeParse(tenant).success || typeof options?.key !== 'string' || !/^[a-f0-9]{64}$/.test(options.key) ||
      (options.wrapProviders !== undefined && typeof options.wrapProviders !== 'function') ||
      !Array.isArray(staticProviders) || staticProviders.length > 32)
    throw new AppError('INVALID_INPUT')

  const urls = z.array(baseURL).max(32).safeParse(options.openAIBaseURLs === undefined ? [defaultOpenAIBaseURL] : options.openAIBaseURLs)
  if (!urls.success) throw new AppError('INVALID_INPUT')
  const allowedURLs = new Set(urls.data)
  const staticIds = new Set<string>()
  for (const provider of staticProviders) {
    if (!id.safeParse(provider?.id).success || staticIds.has(provider.id)) throw new AppError('INVALID_INPUT')
    staticIds.add(provider.id)
  }
  const { wrapProviders } = options
  const key = Buffer.from(options.key, 'hex')

  function approvedBaseURL(value: string) {
    if (!allowedURLs.has(value)) throw new AppError('INVALID_INPUT')
    return value
  }

  function aad({ id, protocol, baseURL, keyVersion }: Omit<Vendor, 'encryptedKey'>) {
    const endpoint = protocol === 'openai' ? baseURL : nativeBaseURLs[protocol]
    return Buffer.from(JSON.stringify(['studio.model-catalog.v1', tenant, id, protocol, endpoint, keyVersion]))
  }

  function seal(row: Omit<Vendor, 'encryptedKey'>, value: string) {
    if (/^[a-fA-F0-9]{64}$/.test(value) && timingSafeEqual(key, Buffer.from(value, 'hex')))
      throw new AppError('INVALID_INPUT')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(aad(row))
    const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64')
  }

  function open(row: Vendor) {
    try {
      const bytes = Buffer.from(row.encryptedKey, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 })
      decipher.setAAD(aad(row))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
    } catch { throw new AppError('NOT_CONFIGURED') }
  }

  let authenticatedCredentials: string | undefined
  function read(data: Data) {
    const parsed = modelCatalog.safeParse(data)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const { vendors } = parsed.data
    const credentials = JSON.stringify(vendors.map(({ id, protocol, baseURL, keyVersion, encryptedKey }) =>
      [id, protocol, baseURL, keyVersion, encryptedKey]))
    if (credentials !== authenticatedCredentials) {
      for (const row of vendors) open(row).fill(0)
      authenticatedCredentials = credentials
    }
    return parsed.data
  }

  function view(data: Data) {
    const { vendors, routes } = read(data)
    return {
      vendors: vendors.map(({ id, name, protocol, baseURL, keyVersion }) => ({
        id, name, protocol, ...(baseURL !== undefined && { baseURL }), keyVersion,
      })),
      routes: routes.map(({ id, vendor, name, model, rates, apps, maxOutputTokens, timeoutMs,
        maxConcurrent, responseModels, tokenField }) => ({
        id, vendor, name, model,
        rates: {
          inputPerMillion: rates.inputPerMillion, outputPerMillion: rates.outputPerMillion,
          ...(rates.cachedInputPerMillion !== undefined && { cachedInputPerMillion: rates.cachedInputPerMillion }),
        },
        ...(apps !== undefined && { apps }), ...(maxOutputTokens !== undefined && { maxOutputTokens }),
        ...(timeoutMs !== undefined && { timeoutMs }), ...(maxConcurrent !== undefined && { maxConcurrent }),
        ...(responseModels !== undefined && { responseModels }), ...(tokenField !== undefined && { tokenField }),
      })),
      openAIBaseURLs: [...allowedURLs],
    }
  }

  function checkRoutes({ routes }: Data) {
    if (routes.length + staticIds.size > 32) throw new AppError('QUOTA_EXCEEDED')
    if (routes.some(row => staticIds.has(row.id))) throw new AppError('REVISION_CONFLICT')
  }

  function change(data: Data, value: CatalogAction) {
    const parsed = catalogAction.safeParse(value)
    if (!parsed.success) throw new AppError('INVALID_INPUT')
    const cmd = parsed.data
    const next = read(data)
    switch (cmd.type) {
      case 'vendorCreate': {
        if (next.vendors.some(row => row.id === cmd.id)) throw new AppError('REVISION_CONFLICT')
        if (next.vendors.length >= 32) throw new AppError('QUOTA_EXCEEDED')
        const row = {
          id: cmd.id, name: cmd.name, protocol: cmd.protocol, keyVersion: 1,
          ...(cmd.protocol === 'openai' && { baseURL: approvedBaseURL(cmd.baseURL ?? defaultOpenAIBaseURL) }),
        }
        next.vendors.push({ ...row, encryptedKey: seal(row, cmd.apiKey) })
        break
      }
      case 'vendorRename':
      case 'vendorRotate':
      case 'vendorRemove': {
        const index = next.vendors.findIndex(row => row.id === cmd.id)
        if (index === -1) throw new AppError('INVALID_INPUT')
        const row = next.vendors[index]
        if (cmd.type === 'vendorRename') row.name = cmd.name
        else if (cmd.type === 'vendorRotate') {
          if (row.baseURL !== undefined) approvedBaseURL(row.baseURL)
          if (row.keyVersion === Number.MAX_SAFE_INTEGER) throw new AppError('REVISION_CONFLICT')
          const keyVersion = row.keyVersion + 1
          const encryptedKey = seal({ ...row, keyVersion }, cmd.apiKey)
          const previous = open(row)
          const replacement = Buffer.from(cmd.apiKey, 'utf8')
          if (previous.length === replacement.length && timingSafeEqual(previous, replacement))
            throw new AppError('REVISION_CONFLICT')
          next.vendors[index] = { ...row, keyVersion, encryptedKey }
        } else {
          if (next.routes.some(route => route.vendor === row.id)) throw new AppError('REVISION_CONFLICT')
          next.vendors.splice(index, 1)
        }
        break
      }
      case 'modelCreate':
      case 'modelUpdate': {
        const index = next.routes.findIndex(row => row.id === cmd.id)
        const { type, version: _, ...row } = cmd
        const vendor = next.vendors.find(item => item.id === row.vendor)
        if (!vendor) throw new AppError('INVALID_INPUT')
        if (vendor.baseURL !== undefined) approvedBaseURL(vendor.baseURL)
        if (type === 'modelCreate') {
          if (index !== -1) throw new AppError('REVISION_CONFLICT')
          next.routes.push(row)
        } else {
          if (index === -1) throw new AppError('INVALID_INPUT')
          if (next.routes[index].vendor !== row.vendor) throw new AppError('REVISION_CONFLICT')
          next.routes[index] = row
        }
        break
      }
      case 'modelRemove': {
        const index = next.routes.findIndex(row => row.id === cmd.id)
        if (index === -1) throw new AppError('INVALID_INPUT')
        next.routes.splice(index, 1)
        break
      }
      case 'modelProbe': throw new AppError('INVALID_INPUT')
    }
    checkRoutes(next)
    const checked = read(next)
    data.vendors = checked.vendors
    data.routes = checked.routes
  }

  let cached: { config: string; providers: readonly StudioProvider[] } | undefined
  function configuredProviders(data: Data): readonly StudioProvider[] {
    checkRoutes(data)
    // Checkpoints may parse the same state into a fresh object on every read.
    const config = JSON.stringify(data)
    if (cached?.config === config) return cached.providers

    const vendors = new Map(data.vendors.map(row => [row.id, row]))
    const routes: ModelGatewayRoute[] = []
    for (const { vendor: vendorId, tokenField, ...model } of data.routes) {
      const vendor = vendors.get(vendorId)!
      const { protocol, baseURL } = vendor
      if (protocol === 'openai' && !allowedURLs.has(baseURL!)) continue
      const fields = { ...model, apiKey: () => open(vendor).toString('utf8') }
      routes.push(protocol === 'openai' ? { ...fields, protocol, baseURL: baseURL!, tokenField } : { ...fields, protocol })
    }
    const gateways = routes.length ? createModelGateway({ tenant, routes }).providers : Object.freeze([])
    const wrapped = wrapProviders && gateways.length ? wrapProviders(gateways) : gateways
    if (!Array.isArray(wrapped) || wrapped.length !== routes.length) throw new AppError('INVALID_INPUT')
    const providers = [...wrapped]
    const expectedIds = new Set(routes.map(row => row.id))
    if (providers.some(row => !expectedIds.delete(row?.id) || typeof row.execute !== 'function'))
      throw new AppError('INVALID_INPUT')
    cached = { config, providers: Object.freeze(providers) }
    return cached.providers
  }

  function providers(data: Data) {
    return configuredProviders(read(data))
  }

  async function probe(
    data: Data, modelId: string, principal: Principal, signal: AbortSignal,
    checkAccess: () => Promise<void>, requestId: string = randomUUID(),
  ) {
    const who = identity(principal)
    if (who.tenant !== tenant) throw new AppError('DENIED')
    if (signal.aborted) throw new AppError('ABORTED')
    if (!id.safeParse(requestId).success) throw new AppError('INVALID_INPUT')
    const snapshot = read(data)
    const route = snapshot.routes.find(row => row.id === modelId)
    if (!route) throw new AppError('NOT_CONFIGURED')
    const provider = configuredProviders(snapshot).find(row => row.id === modelId)
    if (!provider) throw new AppError('NOT_CONFIGURED')
    const app = route.apps?.[0] ?? 'catalog-probe'
    await checkAccess()
    if (signal.aborted) throw new AppError('ABORTED')
    const start = performance.now()
    let result
    try {
      result = await provider.execute({
        principal: who, app, requestId, nodeId: 'catalog-probe',
        instruction: 'Reply with OK.', input: 'Ping.', signal, checkAccess,
      }, { revision: 1, id: requestId })
    } finally {
      await checkAccess()
    }
    if (signal.aborted) throw new AppError('ABORTED')
    if (result?.usage == null) throw new AppError('MISSING_RECEIPT')
    const received = usage.safeParse(result.usage)
    if (!received.success) throw new AppError('INVALID_OUTPUT')
    return { latencyMs: Math.round(performance.now() - start), usage: received.data, requestId, app }
  }

  return { view, providers, change, probe }
}
