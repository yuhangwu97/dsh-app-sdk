// Production, one tenant per deployment. Secrets are mounted at runtime only.
// For a live directory, replace client.resolveUser and allow with current host lookups.
import {
  AppError, createEnterpriseSso, createSharedEnterpriseSso, createStudioBudget, createModelGateway, parseStudioConnectorSettings, parseStudioKnowledgeSettings,
} from '@yuhangwu97/dsh-app-sdk'

function invalid() { throw new AppError('INVALID_INPUT') }
function entries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return Object.entries(value)
}
const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)

function client(settings, origin) {
  const { users, ...config } = settings ?? {}
  const members = new Map(entries(users))
  for (const [subject, user] of members)
    if (!subject.trim() || subject !== subject.trim() || subject.length > 1024 || !valid(user)) invalid()
  return { ...config, origin, resolveUser: subject => members.get(subject) ?? null }
}

export function bindResources(settings, sessionSecrets = []) {
  const { tenant, store, routes = [], budget, connectors = [], knowledgeSources = [], recovery } = settings
  if (!Array.isArray(routes)) invalid()
  const modelManagement = bindModelManagement(settings, sessionSecrets)
  const providers = routes.length ? createModelGateway({ tenant, routes }).providers : []
  const billing = budget === undefined ? undefined : createStudioBudget({ tenant, store, providers, budget,
    managedRoutes: modelManagement !== undefined })
  return {
    providers: billing?.providers ?? providers, billing,
    ...(modelManagement && { modelManagement }),
    connectors: parseStudioConnectorSettings(connectors),
    studio: { recovery, knowledgeRegistry: parseStudioKnowledgeSettings(tenant, knowledgeSources) },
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

export function access({ tenant, origin, publishOrigin, store, settings }) {
  const { sso: identity, sharedSso, budget, grants, routes = [], apiKeys = false,
    schedules = false, queue, connectors = [], knowledgeSources = [], recovery, vectors, webhooks,
    modelManagement, ...unknown } = settings ?? {}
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
      modelManagement, queue, sharedSso, sso: identity, vectors, webhooks }),
    consoleUsers: [...new Set(Object.values(consoleClient.users))],
    sso, sharedSsoEnabled: sharedSso !== undefined, authenticate: sso.authenticate, authenticateApp: sso.authenticateApp, apiKeys,
    allow: (who, app, signal) => !signal.aborted && who.tenant === tenant && allowed.get(who.user)?.has(app) === true,
  }
}
