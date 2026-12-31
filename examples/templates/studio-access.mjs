// Production, one tenant per deployment. Secrets are mounted at runtime only.
// For a live directory, replace client.resolveUser and allow with current host lookups.
import { z, AppError } from '@yuhangwu97/dsh-app-sdk'
import {
  createEnterpriseSso,
  createSharedEnterpriseSso,
  createStudioBudget,
  createModelGateway,
  parseStudioConnectorSettings,
  parseStudioKnowledgeSettings,
} from '@yuhangwu97/dsh-app-studio'

function invalid() { throw new AppError('INVALID_INPUT') }
function entries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return Object.entries(value)
}
const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)

// This template owns the private file. Only named DSH grants leave the host.
export const stagingCredentials = z.array(z.strictObject({
  alias: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  baseURL: z.string().max(2048).regex(/^https:\/\/(?!\/)[^\\\s@?#\p{C}]+$/u).url(),
  connectors: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/).refine(id => id !== 'demo'))
    .min(1).max(48).refine(ids => new Set(ids).size === ids.length),
  authHeader: z.enum(['X-API-Key', 'X-Access-Token']).optional(),
  trialWrite: z.literal(true).optional(),
  token: z.string().max(8192).regex(/^[!-~]+$/),
}).refine(row => row.authHeader || /^[a-zA-Z0-9._~+/-]+=*$/.test(row.token))).max(64)
  .refine(rows => new Set(rows.map(r => r.alias)).size === rows.length)
  .refine(rows => rows.every(row => !row.trialWrite || (row.connectors.length >= 2 &&
    !rows.some(other => !other.trialWrite && other.token === row.token))))

function stagingSources(settings, sessionSecrets, loadStaging) {
  const parsed = stagingCredentials.safeParse(settings.stagingCredentials)
  if (!parsed.success || !settings.modelManagement) invalid()
  const { modelManagement, recovery, queue, sharedSso, sso, vectors, connectors, routes, knowledgeSources, webhooks } = settings
  const protectedSecrets = new Set([...sessionSecrets, modelManagement.key, recovery, queue?.key, sharedSso?.key,
    sso?.console?.clientSecret, sso?.app?.clientSecret, vectors?.apiKey])
  for (const [rows, field] of [[routes, 'apiKey'], [knowledgeSources, 'apiKey'], [connectors, 'token'],
    [webhooks?.sources, 'secret'], [webhooks?.targets, 'secret']])
    for (const row of rows ?? []) protectedSecrets.add(row[field])
  const values = new Map()
  const grants = parsed.data.map(({ token, ...grant }, index) => {
    if (protectedSecrets.has(token)) invalid()
    const ref = 'STUDIO_STAGING_' + index
    if (!loadStaging) values.set(ref, token)
    return { ...grant, ref }
  })
  for (const { alias, baseURL, connectors } of grants) {
    if ([alias, baseURL, ...connectors].some(field =>
      parsed.data.some(({ token }) => field === token || (token.length >= 12 && field.includes(token))))) invalid()
  }
  return {
    grants,
    provider: {
      async resolve(ref) {
        if (loadStaging) {
          // No fallback to the initial file, even if the credential vanished
          // or the operator changed its destination, scheme or connector scope.
          const pinned = grants.find(row => row.ref === ref)
          if (!pinned) return
          const next = stagingCredentials.safeParse(await loadStaging())
          if (!next.success) return
          const live = next.data.find(row => row.alias === pinned.alias)
          if (!live || live.baseURL !== pinned.baseURL || live.authHeader !== pinned.authHeader ||
              live.trialWrite !== pinned.trialWrite ||
              live.connectors.length !== pinned.connectors.length ||
              live.connectors.some((id, i) => pinned.connectors[i] !== id) || protectedSecrets.has(live.token)) return
          return { value: live.token, source: 'studio-staging' }
        }
        const value = values.get(ref)
        if (value) return { value, source: 'studio-staging' }
      },
    },
  }
}

function client(settings, origin) {
  const { users, ...config } = settings ?? {}
  const members = new Map(entries(users))
  for (const [subject, user] of members)
    if (!subject.trim() || subject !== subject.trim() || subject.length > 1024 || !valid(user)) invalid()
  return { ...config, origin, resolveUser: subject => members.get(subject) ?? null }
}

export function bindResources(settings, sessionSecrets = [], loadStaging, checkKnowledgeReader) {
  const { tenant, store, routes = [], budget, connectors = [], knowledgeSources = [], recovery } = settings
  if (!Array.isArray(routes)) invalid()
  const modelManagement = bindModelManagement(settings, sessionSecrets)
  const providers = routes.length ? createModelGateway({ tenant, routes }).providers : []
  const billing = budget === undefined ? undefined : createStudioBudget({ tenant, store, providers, budget,
    managedRoutes: modelManagement !== undefined })
  return {
    providers: billing?.providers ?? providers, billing,
    ...(modelManagement && { modelManagement }),
    ...(settings.stagingCredentials !== undefined && {
      connectorStagingSources: stagingSources(settings, sessionSecrets, loadStaging),
    }),
    connectors: parseStudioConnectorSettings(connectors),
    studio: { recovery, knowledgeRegistry: parseStudioKnowledgeSettings(tenant, knowledgeSources, checkKnowledgeReader) },
  }
}

function bindModelManagement(settings, sessionSecrets) {
  const { modelManagement: config, tenant, store, recovery, queue, sharedSso, sso,
    routes, budget, vectors, connectors, knowledgeSources, webhooks } = settings
  if (config === undefined) return
  if (entries(config).some(([name]) => !['key', 'openAIBaseURLs', 'connectorOrigins', 'connectorDocumentOrigins', 'connectorIssuers'].includes(name))) invalid()
  const { key, openAIBaseURLs, connectorOrigins, connectorDocumentOrigins, connectorIssuers } = config
  if (connectorOrigins !== undefined && (!Array.isArray(connectorOrigins) ||
      connectorOrigins.some(origin => typeof origin !== 'string' || !origin.startsWith('https://') ||
        !URL.canParse(origin) || new URL(origin).origin !== origin))) invalid()
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) ||
      (openAIBaseURLs !== undefined && (!Array.isArray(openAIBaseURLs) ||
        !openAIBaseURLs.every(url => typeof url === 'string')))) invalid()

  if ([...sessionSecrets, recovery, queue?.key, sharedSso?.key, sso?.console?.clientSecret, sso?.app?.clientSecret,
    vectors?.apiKey].includes(key)) invalid()
  for (const [rows, field] of [[routes, 'apiKey'], [knowledgeSources, 'apiKey'], [connectors, 'token'],
    [webhooks?.sources, 'secret'], [webhooks?.targets, 'secret']]) {
    if (Array.isArray(rows) && rows.some(row => row?.[field] === key)) invalid()
  }

  return {
    key, openAIBaseURLs, connectorOrigins, connectorDocumentOrigins, connectorIssuers,
    ...(budget !== undefined && {
      wrapProviders: providers => createStudioBudget({ tenant, store, providers, budget, managedRoutes: true }).providers,
    }),
  }
}

export function access({ tenant, origin, publishOrigin, store, settings, loadStaging, checkKnowledgeReader }) {
  const { sso: identity, sharedSso, budget, grants, routes = [], apiKeys = false,
    schedules = false, queue, connectors = [], knowledgeSources = [], recovery, vectors, webhooks,
    modelManagement, stagingCredentials, ...unknown } = settings ?? {}
  if (Object.keys(unknown).length || !Array.isArray(routes) || typeof apiKeys !== 'boolean') invalid()
  if (typeof schedules !== 'boolean' || (recovery !== undefined &&
      (typeof recovery !== 'string' || !/^[a-f0-9]{64}$/.test(recovery)))) invalid()
  if (queue !== undefined && (!queue || !recovery || queue.key === recovery)) invalid()
  const { console: consoleClient, app: appClient, ...config } = identity ?? {}
  const clients = {
    ...config, tenant, console: client(consoleClient, origin), app: client(appClient, publishOrigin),
  }
  if (sharedSso !== undefined && (entries(sharedSso).length !== 1 || !sharedSso.key ||
      [recovery, queue?.key, consoleClient?.clientSecret, appClient?.clientSecret].includes(sharedSso.key))) invalid()
  const sso = sharedSso === undefined ? createEnterpriseSso(clients)
    : createSharedEnterpriseSso(clients, { store, key: sharedSso.key })
  if (!Object.keys(consoleClient.users).length) invalid()
  const allowed = new Map()
  for (const [user, apps] of entries(grants)) {
    if (!valid(user) || !Array.isArray(apps) || !apps.every(valid) ||
        !Object.values(appClient.users).includes(user)) invalid()
    allowed.set(user, new Set(apps))
  }
  return {
    vectors, webhooks, schedules, queue,
    ...bindResources({ tenant, store, routes, budget, connectors, knowledgeSources, recovery,
      modelManagement, stagingCredentials, queue, sharedSso, sso: identity, vectors, webhooks }, [], loadStaging, checkKnowledgeReader),
    consoleUsers: [...new Set(Object.values(consoleClient.users))],
    sso, sharedSsoEnabled: sharedSso !== undefined, authenticate: sso.authenticate, authenticateApp: sso.authenticateApp, apiKeys,
    allow: (who, app, signal) => !signal.aborted && who.tenant === tenant && allowed.get(who.user)?.has(app) === true,
  }
}
