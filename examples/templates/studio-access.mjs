// Production, one tenant per deployment. Secrets are mounted at runtime only.
// For a live directory, replace client.resolveUser and allow with current host lookups.
import {
  AppError, createEnterpriseSso, createModelGateway, parseStudioConnectorSettings, parseStudioKnowledgeSettings,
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

export function access({ tenant, origin, publishOrigin, settings }) {
  const { sso: identity, grants, routes = [], apiKeys = false,
    schedules = false, queue, connectors = [], knowledgeSources = [], recovery, vectors, webhooks, ...unknown } = settings ?? {}
  if (Object.keys(unknown).length || !Array.isArray(routes) || typeof apiKeys !== 'boolean') invalid()
  if (typeof schedules !== 'boolean' || (recovery !== undefined &&
      (typeof recovery !== 'string' || !/^[a-f0-9]{64}$/.test(recovery)))) invalid()
  if (queue !== undefined && (!queue || !recovery || queue.key === recovery)) invalid()
  const { console: consoleClient, app: appClient, ...config } = identity ?? {}
  const sso = createEnterpriseSso({
    ...config, tenant, console: client(consoleClient, origin), app: client(appClient, publishOrigin),
  })
  if (!Object.keys(consoleClient.users).length) invalid()
  const allowed = new Map()
  for (const [user, apps] of entries(grants)) {
    if (!valid(user) || !Array.isArray(apps) || !apps.every(valid) ||
        !Object.values(appClient.users).includes(user)) invalid()
    allowed.set(user, new Set(apps))
  }
  return {
    vectors, webhooks, schedules, queue, connectors: parseStudioConnectorSettings(connectors),
    studio: { recovery, knowledgeRegistry: parseStudioKnowledgeSettings(tenant, knowledgeSources) },
    consoleUsers: [...new Set(Object.values(consoleClient.users))],
    sso, authenticate: sso.authenticate, authenticateApp: sso.authenticateApp, apiKeys,
    allow: (who, app, signal) => !signal.aborted && who.tenant === tenant && allowed.get(who.user)?.has(app) === true,
    providers: routes.length ? createModelGateway({ tenant, routes }).providers : [],
  }
}
