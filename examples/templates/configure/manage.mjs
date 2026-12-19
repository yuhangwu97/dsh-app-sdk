// This module is only loaded by the authenticated loopback setup process.
import { createHmac, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { z } from '@yuhangwu97/dsh-app-sdk'

const dir = '.studio'
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const target = { kind: z.enum(['connector', 'knowledge']), id, confirmed: z.literal(true) }
const change = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ ...target, type: z.literal('revoke'), user: id }),
  z.strictObject({ ...target, type: z.literal('rotate'), credential: z.string().max(8192).regex(/^[!-~]+$/) }),
  z.strictObject({ ...target, type: z.literal('remove') }),
  z.strictObject({ ...target, type: z.literal('restore'), preview: z.string().regex(/^[a-f0-9]{32}$/) }),
])
const previews = new WeakMap()
const keyOf = (kind, row) => kind === 'connector' ? row.id : row.ref
const collection = kind => kind === 'connector' ? 'connectors' : 'knowledgeSources'
const secretOf = kind => kind === 'connector' ? 'token' : 'apiKey'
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
export function backupName(current, sessions) {
  const time = String(Date.now())
  const tag = stamp(current, time, current.raw, JSON.stringify(sessions, null, 2) + '\n')
  return dir + '/sessions.previous-' + time + (tag ? '-' + tag : '') + '.json'
}
function predecessor(current) {
  const latest = readdirSync(dir).filter(name => /^sessions\.previous-\d{13}(?:-[a-f0-9]{64})?\.json$/.test(name))
    .sort().at(-1)
  if (!latest) return
  const match = /^sessions\.previous-(\d{13})-([a-f0-9]{64})\.json$/.exec(latest)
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
    if (stamp(current, match[1], raw, current.raw) !== match[2]) return
    return { latest, time: Number(match[1]), resources: resourcesOf(current.settings, JSON.parse(raw)) }
  } finally { closeSync(fd) }
}

// Never send credentials, the input document, constant parameters, record IDs,
// user subjects, file names or file content to the browser.
function describe(kind, row) {
  if (!row) return
  const users = row.readers ?? row.grants.map(grant => grant.user)
  return {
    name: row.name, type: row.kind ?? row.provider, revision: row.revision, apps: row.apps, users,
    host: row.baseURL && new URL(row.baseURL).host,
    scope: row.scope, operationId: row.operationId,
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
  const items = []
  for (const kind of ['connector', 'knowledge']) {
    const index = resources => new Map((resources?.[collection(kind)] ?? []).map(row => [keyOf(kind, row), row]))
    const active = index(current.resources)
    const history = index(previous?.resources)
    for (const id of new Set([...active.keys(), ...history.keys()])) {
      const row = active.get(id), prior = history.get(id)
      const changed = prior && JSON.stringify(row) !== JSON.stringify(prior)
      items.push({ kind, id, current: describe(kind, row),
        ...(changed && { prior: describe(kind, prior), changedKey: row?.[secretOf(kind)] !== prior[secretOf(kind)] }) })
    }
  }
  const preview = randomBytes(16).toString('hex')
  previews.set(current, { preview, latest: previous?.latest })
  return { items, preview, time: previous?.time }
}
function bump(kind, row, prior) {
  // Never revive a release or connector approval just by restoring an old snapshot.
  if (kind === 'connector') row.revision = randomBytes(12).toString('hex')
  else row.revision = Math.max(row.revision, prior?.revision ?? 0) + 1
}

export function manageResources({ current, action, validate, save }) {
  if (!current) reject()
  const cmd = change.parse(action)
  if (cmd.type === 'list') {
    validate(current.sessions)
    return list(current)
  }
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
    if (cmd.type === 'rotate') {
      const key = secretOf(kind)
      if (active[key] === cmd.credential) reject()
      active[key] = cmd.credential
    } else if (cmd.type === 'revoke') {
      const grants = active.readers ?? active.grants
      const slot = grants.findIndex(item => (active.readers ? item : item.user) === cmd.user)
      if (slot < 0) reject()
      grants.splice(slot, 1)
      if (!grants.length) row = undefined
    } else if (cmd.type === 'remove') row = undefined
  }
  if (row) {
    bump(kind, row, active)
    if (index < 0) rows.push(row)
    else rows[index] = row
  } else rows.splice(index, 1)
  validate(sessions)
  save({ settings: current.settings, sessions })
  previews.delete(current)
  return { saved: true, operation: cmd.type, kind, id, removed: !row }
}
