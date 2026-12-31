// This module is only loaded by the authenticated loopback setup process.
import { createHmac, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { z } from '@yuhangwu97/dsh-app-sdk'

const dir = '.studio'
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const target = { kind: z.enum(['connector', 'knowledge', 'staging']), id, confirmed: z.literal(true) }
const change = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ ...target, type: z.literal('revoke'), user: id }),
  z.strictObject({ ...target, type: z.literal('rotate'), credential: z.string().max(8192).regex(/^[!-~]+$/) }),
  z.strictObject({
    ...target, kind: z.literal('knowledge'), type: z.literal('update'),
    changes: z.strictObject({
      name: z.string().trim().min(1).max(100).optional(),
      baseURL: z.string().max(2048).optional(),
      datasetId: z.string().max(256).optional(),
      timeoutMs: z.int().min(1).max(60000).nullable().optional(),
      sources: z.array(id).min(2).max(8).optional(),
    }).refine(value => Object.keys(value).length > 0),
  }),
  z.strictObject({ ...target, type: z.literal('remove') }),
  z.strictObject({ ...target, type: z.literal('restore'), preview: z.string().regex(/^[a-f0-9]{32}$/) }),
])
const previews = new WeakMap()
const resources = {
  connector: { list: 'connectors', key: 'id', secret: 'token' },
  knowledge: { list: 'knowledgeSources', key: 'ref', secret: 'apiKey' },
  staging: { list: 'stagingCredentials', key: 'alias', secret: 'token' },
}
const keyOf = (kind, row) => row[resources[kind].key]
const collection = kind => resources[kind].list
const secretOf = kind => resources[kind].secret
const resourcesOf = (settings, sessions) => settings.mode === 'local' ? sessions.resources : sessions
const reject = () => { throw Error('Invalid resource change') }

// Keep backups directly usable for manual recovery. Only accept a signed predecessor
// of the exact current snapshot in this deployment for the single-resource UI.
function stamp(current, time, previous, next) {
  const { recovery } = current.sessions
  if (typeof recovery !== 'string' || !/^[a-f0-9]{64}$/.test(recovery)) return
  return createHmac('sha256', Buffer.from(recovery, 'hex'))
    .update(JSON.stringify(['studio.backup.v1', realpathSync(dir), current.config, time, previous, next]))
    .digest('hex')
}
export function backupName(current, sessions, stagingBackup) {
  const time = String(Date.now())
  const next = JSON.stringify(sessions, null, 2) + '\n'
  const tag = stagingBackup === undefined
    ? stamp(current, time, current.raw, next)
    : stamp(current, time, stagingBackup, [current.raw, next])
  const kind = stagingBackup === undefined ? 'sessions' : 'staging'
  return dir + '/' + kind + '.previous-' + time + (tag ? '-' + tag : '') + '.json'
}
function predecessor(current) {
  const latest = readdirSync(dir).filter(name => /^(?:sessions|staging)\.previous-\d{13}(?:-[a-f0-9]{64})?\.json$/.test(name))
    .sort((a, b) => a.slice(a.indexOf('.')).localeCompare(b.slice(b.indexOf('.')))).at(-1)
  if (!latest) return
  const match = /^(?:sessions|staging)\.previous-(\d{13})-([a-f0-9]{64})\.json$/.exec(latest)
  if (!match) return
  const path = dir + '/' + latest
  const file = lstatSync(path)
  if (!file.isFile() || file.nlink !== 1 || file.size > 32 * 1024 * 1024 ||
      (process.platform !== 'win32' && (file.uid !== process.getuid() || file.mode & 0o077))) return
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.dev !== file.dev || opened.ino !== file.ino) return
    const raw = readFileSync(fd, 'utf8')
    const staging = latest.startsWith('staging.')
    if (staging && !current.staging) return
    if (stamp(current, match[1], raw, staging ? [current.raw, current.staging] : current.raw) !== match[2]) return
    const resources = staging ? { stagingCredentials: JSON.parse(raw) } : resourcesOf(current.settings, JSON.parse(raw))
    return { latest, time: Number(match[1]), resources }
  } finally { closeSync(fd) }
}

// Never send credentials, the input document, constant parameters, record IDs,
// user subjects, file names or file content to the browser.
function describe(kind, row, all, denied) {
  if (!row) return
  if (kind === 'staging') return {
    name: row.alias, type: 'staging', host: new URL(row.baseURL).host,
    auth: row.authHeader ?? 'Bearer', connectors: row.connectors, ...(row.trialWrite && { trialWrite: true }),
  }
  if (kind === 'knowledge' && row.scope === 'federated') {
    const readers = row.sources.map(ref => {
      const member = all.get(ref)
      return new Set((member?.readers ?? member?.grants?.map(grant => grant.user) ?? [])
        .filter(user => !denied(ref, user)))
    })
    return {
      name: row.name, type: '组合知识源', scope: 'federated', revision: row.revision, apps: row.apps,
      users: [...(readers[0] ?? [])].filter(user => readers.every(set => set.has(user))),
      count: row.sources.length, sources: [...row.sources],
    }
  }
  const users = (row.readers ?? row.grants.map(grant => grant.user))
    .filter(user => kind !== 'knowledge' || !denied(row.ref, user))
  return {
    name: row.name, type: row.kind ?? row.provider, revision: row.revision, apps: row.apps, users,
    host: row.baseURL && new URL(row.baseURL).host,
    scope: row.scope, timeoutMs: kind === 'knowledge' ? row.timeoutMs : undefined, operationId: row.operationId,
    count: row.grants?.reduce((sum, grant) => sum + (kind === 'connector' ? grant.ids : grant.documents).length, 0),
    fields: row.fields,
    ...(row.kind === 'openapi' && {
      inputs: row.inputs.map(({ name, from }) => ({ name, from })),
      owner: { tenant: row.owner.tenant, user: row.owner.user, id: row.owner.id },
      outputs: row.outputs.map(({ field, alias }) => ({ field, alias })),
    }),
  }
}
function list(current) {
  let previous
  try { previous = predecessor(current) } catch { /* an unreadable backup cannot be restored */ }
  const revocations = new Set((current.revocations?.revoked ?? []).map(({ ref, user }) => ref + '/' + user))
  const denied = (ref, user) => revocations.has(ref + '/' + user)
  const items = []
  for (const kind of Object.keys(resources)) {
    const index = resources => new Map((resources?.[collection(kind)] ?? []).map(row => [keyOf(kind, row), row]))
    const active = index(current.resources)
    const history = index(previous?.resources)
    for (const id of new Set([...active.keys(), ...history.keys()])) {
      const row = active.get(id), prior = history.get(id)
      const changed = prior && JSON.stringify(row) !== JSON.stringify(prior)
      items.push({ kind, id, current: describe(kind, row, active, denied),
        ...(changed && { prior: describe(kind, prior, history, denied), changedKey: row?.[secretOf(kind)] !== prior[secretOf(kind)] }) })
    }
  }
  const preview = randomBytes(16).toString('hex')
  previews.set(current, { preview, latest: previous?.latest })
  return { items, preview, time: previous?.time, liveStaging: !!current.staging, liveKnowledge: !!current.revocations }
}
function bump(kind, row, prior) {
  if (kind === 'staging') return
  // Never revive a release or connector approval just by restoring an old snapshot.
  if (kind === 'connector') row.revision = randomBytes(12).toString('hex')
  else row.revision = Math.max(row.revision, prior?.revision ?? 0) + 1
}

function prepareChange(current, cmd) {
  const { kind, id } = cmd
  const sessions = structuredClone(current.sessions)
  const target = resourcesOf(current.settings, sessions)
  const rows = target[collection(kind)] ??= []
  const index = rows.findIndex(row => keyOf(kind, row) === id)
  const active = rows[index]
  let row = active
  if (cmd.type === 'restore') {
    const preview = previews.get(current)
    const history = predecessor(current)
    if (!history || preview?.preview !== cmd.preview || preview.latest !== history.latest) reject()
    row = history.resources[collection(kind)]?.find(item => keyOf(kind, item) === id)
    if (!row || JSON.stringify(row) === JSON.stringify(active)) reject()
  } else {
    if (!active) reject()
    const group = kind === 'knowledge' && active.scope === 'federated'
    if (group && (cmd.type === 'rotate' || cmd.type === 'revoke')) reject()
    if (cmd.type === 'update') {
      const { name, baseURL, datasetId, timeoutMs, sources } = cmd.changes
      if (group ? baseURL !== undefined || datasetId !== undefined || timeoutMs !== undefined : sources !== undefined)
        reject()
      if (name !== undefined) active.name = name
      if (baseURL !== undefined) active.baseURL = baseURL
      if (datasetId !== undefined) active.datasetId = datasetId
      if (sources !== undefined) active.sources = sources
      if (timeoutMs === null) delete active.timeoutMs
      else if (timeoutMs !== undefined) active.timeoutMs = timeoutMs
      if (JSON.stringify(active) === JSON.stringify(current.resources.knowledgeSources[index])) reject()
    } else if (cmd.type === 'rotate') {
      const key = secretOf(kind)
      if (active[key] === cmd.credential) reject()
      active[key] = cmd.credential
    } else if (cmd.type === 'revoke') {
      if (kind === 'staging') reject()
      const grants = active.readers ?? active.grants
      const slot = grants.findIndex(item => (active.readers ? item : item.user) === cmd.user)
      if (slot < 0) reject()
      grants.splice(slot, 1)
      if (!grants.length && kind !== 'knowledge') row = undefined
    } else if (cmd.type === 'remove') row = undefined
  }
  if (row) {
    if (kind !== 'knowledge' || cmd.type !== 'rotate') bump(kind, row, active)
    if (index < 0) rows.push(row)
    else rows[index] = row
  } else rows.splice(index, 1)
  return { sessions, target, removed: !row }
}

function knowledgeImpact(current, target, cmd) {
  const refs = new Set([cmd.id])
  const before = current.resources.knowledgeSources ?? []
  const after = target.knowledgeSources ?? []
  // Groups have individual members only. Include old and new group membership.
  for (const source of [...before, ...after]) if (source.sources?.includes(cmd.id)) refs.add(source.ref)
  const candidates = [...new Set([...before, ...after]
    .filter(source => refs.has(source.ref)).flatMap(source => source.apps))].sort()
  return { references: [...refs], configuredApps: candidates,
    requiresRepublish: cmd.type !== 'rotate', requiresRebind: cmd.type === 'remove' }
}

// Validate and probe a prospective source without updating the deployment files.
export function draftKnowledgeChange(current, action, validate) {
  if (!current) reject()
  const cmd = change.parse(action)
  if (!['update', 'rotate'].includes(cmd.type) || cmd.kind !== 'knowledge') reject()
  const { sessions, target } = prepareChange(current, cmd)
  validate(sessions)
  return target.knowledgeSources
}

export function manageResources({ current, action, validate, save }) {
  if (!current) reject()
  const cmd = change.parse(action)
  if (cmd.type === 'list') {
    validate(current.sessions)
    return list(current)
  }
  const { sessions, target, removed } = prepareChange(current, cmd)
  validate(sessions)
  const { kind, id } = cmd
  const impact = kind === 'knowledge' ? knowledgeImpact(current, target, cmd) : undefined
  save({ settings: current.settings, sessions })
  previews.delete(current)
  return { saved: true, operation: cmd.type, kind, id, removed, impact, liveStaging: kind === 'staging' && !!current.staging }
}
