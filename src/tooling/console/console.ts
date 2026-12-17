import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { identity, type Principal } from '../../contracts/principal.js'
import type { CheckpointStore } from '../../contracts/storage.js'
import type { GatewayEvent } from '../../contracts/gateway.js'
import { parseEnterpriseReport } from '../enterprise/report.js'

import { modelCenter, modelData, type StudioProvider } from './cost.js'
import {
  studioRuntime, studioData, install, flow, grant as pluginGrant, preview, invocation,
  type StudioInvocation, type StudioOptions, type StudioPreview,
} from './studio.js'
export type { StudioProvider } from './cost.js'
export type { StudioContext, StudioOptions, StudioPlugin, StudioStep, StudioPreview, StudioInvocation } from './studio.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((s) => !/[\p{C}]/u.test(s))
const amount = z.int().nonnegative()
const version = z.int().positive()
const member = z.strictObject({
  id,
  name: label,
  department: label,
  active: z.boolean(),
  role: z.enum(['admin', 'auditor', 'reviewer', 'member']),
})
const application = z.strictObject({ id, name: label, enabled: z.boolean(), budget: amount })
const submission = z.strictObject({ id, app: id, summary: label, amount })
const approval = submission.extend({
  applicant: id,
  status: z.enum(['pending', 'approved', 'rejected']),
  reviewer: id.optional(),
})
// maxBudget caps the sum of all assigned application budgets, in integer micro-units.
const quotas = z.strictObject({
  maxApps: z.int().min(0).max(500),
  maxSeats: z.int().min(1).max(1000),
  maxBudget: amount.nullable(),
})
const policy = quotas.extend({ paused: z.boolean() })
const defaultPolicy = { maxApps: 500, maxSeats: 1000, maxBudget: null, paused: false }
const percent = z.int().min(1).max(99)
const action = z.discriminatedUnion('type', [
  install, flow, pluginGrant,
  z.strictObject({ type: z.literal('provider'), id, version }),
  quotas.extend({ type: z.literal('quota'), version }),
  z.strictObject({ type: z.literal('pause'), version }),
  z.strictObject({ type: z.literal('resume'), version }),
  z.strictObject({ type: z.literal('unpublish'), id, version }),
  z.strictObject({ type: z.literal('rollout'), id, version, percent }),
  z.strictObject({ type: z.literal('promote'), id, version }),
  z.strictObject({ type: z.literal('cancelRollout'), id, version }),
  z.strictObject({ type: z.literal('rollback'), id, version, revision: version }),
  member.extend({ version, type: z.literal('member') }),
  application.extend({ version, type: z.literal('app') }),
  z.strictObject({
    version,
    type: z.literal('review'),
    id,
    decision: z.enum(['approve', 'reject']),
  }),
  z.strictObject({ version, type: z.literal('report'), report: z.unknown() }),
])
const charge = z.strictObject({
  id,
  app: id,
  actor: id,
  reserved: z.int().positive(),
  billed: amount.nullable(),
})
const event = z.strictObject({
  actor: id,
  at: z.iso.datetime(),
  target: id,
  policy: policy.optional(),
  revision: version.optional(),
  sourceRevision: version.optional(),
  percent: percent.optional(),
  action: z.enum([
    'quota', 'pause', 'resume',
    'bootstrap', 'install', 'draft', 'publish', 'grant', 'revoke', 'unpublish', 'run',
    'provider', 'rollout', 'promote', 'cancelRollout', 'rollback',
    'member',
    'app',
    'approve',
    'reject',
    'submit',
    'reserve',
    'settle',
    'report',
  ]),
})
const distinct = (items: { id: string }[]) => new Set(items.map((x) => x.id)).size === items.length
const seed = z.strictObject({
  policy: policy.default(defaultPolicy),
  members: z
    .array(member)
    .max(1000)
    .refine(distinct)
    .refine((rows) => rows.some((r) => r.active && r.role === 'admin')),
  apps: z.array(application).max(500).refine(distinct),
})
const state = seed.extend({
  tenant: id,
  version,
  lastPause: amount.default(0),
  lastRestrictions: z.array(z.strictObject({ id, version })).max(1000).refine(distinct).optional(),
  approvals: z.array(approval).max(5000).refine(distinct),
  charges: z.array(charge).max(10000).refine(distinct),
  events: z.array(event).max(1000),
  models: modelData.default({ changedAtVersion: 0, receipts: [] }),
  studio: studioData.default({ grants: [], installed: [] }),
  report: z.unknown(),
})
type Data = z.infer<typeof state>
type Installation = Data['studio']['installed'][number]
type Release = NonNullable<Installation['release']>
type ReleaseEvent = Pick<z.infer<typeof event>, 'revision' | 'sourceRevision' | 'percent'>
export type ConsolePolicy = z.infer<typeof policy>
export type ConsoleSeed = z.input<typeof seed>
export type ConsoleAction = z.input<typeof action>
export type ConsoleSubmission = z.input<typeof submission>
export type ConsoleMember = z.infer<typeof member>

function valid<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return parsed.data
}
function deny(): never {
  throw new AppError('DENIED')
}
function conflict(): never {
  throw new AppError('REVISION_CONFLICT')
}
// Only versions that reached full publication are valid rollback targets.
function archive(item: Installation) {
  if (!item.release) return
  item.history = [item.release, ...(item.history ?? [])].slice(0, 10)
  delete item.release
  delete item.canary
}
function bucket(tenant: string, app: string, user: string) {
  const hash = createHash('sha256').update(JSON.stringify([tenant, app, user])).digest('hex')
  return Number.parseInt(hash.slice(0, 8), 16) % 100
}
function enforceQuotas(data: Data) {
  const { maxApps, maxSeats, maxBudget } = data.policy
  if (
    data.apps.length > maxApps ||
    data.members.filter(member => member.active).length > maxSeats ||
    (maxBudget !== null && data.apps.reduce((sum, app) => sum + BigInt(app.budget), 0n) > BigInt(maxBudget))
  ) throw new AppError('QUOTA_EXCEEDED')
}
function enforceBudget(data: Data, additional = 0) {
  const cap = data.policy.maxBudget
  if (cap === null) return
  const committed = data.charges.reduce((sum, row) => sum + BigInt(row.billed ?? row.reserved), 0n)
  if (committed + BigInt(additional) > BigInt(cap)) throw new AppError('QUOTA_EXCEEDED')
}
function requireRunning(data: Data) {
  if (data.policy.paused) deny()
}
function totals(data: Data) {
  const apps = data.apps.map((app) => ({ ...app, held: 0, spent: 0 }))
  const map = new Map(apps.map((a) => [a.id, a]))
  for (const c of data.charges) {
    const app = map.get(c.app)
    if (!app) throw new AppError('RUNTIME_FAILED')
    if (c.billed === null) app.held += c.reserved
    else app.spent += c.billed
    if (!Number.isSafeInteger(app.held + app.spent)) throw new AppError('RUNTIME_FAILED')
  }
  return apps
}
function replace<T extends { id: string }>(rows: T[], item: T) {
  const i = rows.findIndex((r) => r.id === item.id)
  if (i === -1) rows.push(item)
  else rows[i] = item
}
function checkedReport(input: unknown) {
  try {
    return parseEnterpriseReport(input)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
}

/** One store-bound tenant. Only the trusted backend may bootstrap or supply a principal. */
export function createEnterpriseConsole(options: { tenant: string; store: CheckpointStore; studio?: StudioOptions; providers?: readonly StudioProvider[] }) {
  const tenant = valid(id, options.tenant)
  const center = modelCenter(options.providers)
  const studio = studioRuntime(tenant, options.studio)
  const store = options.store
  if (typeof store?.read !== 'function' || typeof store.compareAndSwap !== 'function')
    throw new AppError('INVALID_INPUT')
  if (store.tenant !== undefined && store.tenant !== tenant) deny()
  const key = 'console.v1.' + createHash('sha256').update(tenant).digest('hex')
  function record(
    data: Data,
    actor: string,
    action: z.infer<typeof event>['action'],
    target: string,
    release?: ReleaseEvent,
  ) {
    const changed = action === 'quota' || action === 'pause' || action === 'resume'
    data.events.unshift({
      actor, action, target, at: new Date().toISOString(), ...release,
      ...(changed ? { policy: { ...data.policy } } : {}),
    })
    data.events.length = Math.min(1000, data.events.length)
  }
  async function bootstrap(initial: ConsoleSeed) {
    const data: Data = {
      ...valid(seed, initial),
      tenant,
      version: 1,
      lastPause: 0,
      approvals: [],
      charges: [],
      events: [],
      models: { provider: center.initial, changedAtVersion: 0, receipts: [] },
      studio: { grants: [], installed: [] },
      report: null,
    }
    enforceQuotas(data)
    record(data, 'system', 'bootstrap', tenant)
    if ((await store.compareAndSwap(key, null, JSON.stringify(data))) !== true) conflict()
  }
  async function load() {
    const raw = await store.read(key)
    if (raw === null) throw new AppError('NOT_CONFIGURED')
    try {
      const data = state.parse(JSON.parse(raw))
      if (data.tenant !== tenant) throw Error()
      enforceQuotas(data)
      if (data.report !== null) data.report = parseEnterpriseReport(data.report)
      return { raw, data }
    } catch {
      throw new AppError('RUNTIME_FAILED')
    }
  }
  function access(data: Data, who: Principal) {
    const p = identity(who)
    if (p.tenant !== tenant) deny()
    return data.members.find((m) => m.active && m.id === p.user) ?? deny()
  }
  async function write(
    who: Principal,
    fn: (data: Data, user: ConsoleMember) => void,
    guard?: () => Promise<void>,
  ) {
    const p = identity(who)
    const { raw, data } = await load()
    fn(data, access(data, p))
    enforceQuotas(data)
    data.version++
    totals(data)
    const next = JSON.stringify(valid(state, data))
    await guard?.()
    if ((await store.compareAndSwap(key, raw, next)) !== true) conflict()
    return data.version
  }
  function current(data: Data, item: Installation, release: Release) {
    return studio.current({ ...item, release }, data.studio)
  }
  function versionView(data: Data, admin: boolean) {
    const snapshot = studio.view(data.studio, data.apps)
    const installed = snapshot.installed.map((row, i) => {
      const item = data.studio.installed[i]
      const describe = (release: Release) => ({
        revision: release.revision,
        steps: release.steps,
        current: current(data, item, release),
      })
      return {
        ...row,
        canary: item.canary && { ...describe(item.canary), percent: item.canary.percent },
        history: admin ? (item.history ?? []).map(describe) : undefined,
      }
    })
    return { ...snapshot, installed }
  }
  async function view(who: Principal) {
    const p = identity(who)
    const { data } = await load()
    const { role, id: actor } = access(data, p)
    if (role === 'member') deny()
    const { version, approvals, events, members } = data
    return {
      tenant,
      actor,
      role,
      version,
      approvals,
      members,
      events,
      policy: data.policy,
      apps: totals(data),
      models: center.view(data.models),
      studio: versionView(data, role === 'admin'),
      report: data.report === null ? null : checkedReport(data.report),
    }
  }
  async function apply(who: Principal, input: ConsoleAction, guard?: () => Promise<void>) {
    const cmd = valid(action, input)
    return write(
      who,
      (data, user) => {
        if (user.role !== 'admin' && !(user.role === 'reviewer' && cmd.type === 'review')) deny()
        if (data.version !== cmd.version) conflict()
        switch (cmd.type) {
          case 'provider':
            requireRunning(data)
            center.choose(data.models, cmd.id, data.version + 1)
            record(data, user.id, 'provider', cmd.id)
            break
          case 'quota': {
            const { maxApps, maxSeats, maxBudget } = cmd
            const previous = data.policy.maxBudget
            data.policy = { maxApps, maxSeats, maxBudget, paused: data.policy.paused }
            if (maxBudget !== null && (previous === null || maxBudget < previous)) enforceBudget(data)
            record(data, user.id, 'quota', tenant)
            break
          }
          case 'pause':
          case 'resume': {
            const paused = cmd.type === 'pause'
            if (data.policy.paused === paused) conflict()
            data.policy = { ...data.policy, paused }
            if (paused) data.lastPause = data.version + 1
            record(data, user.id, cmd.type, tenant)
            break
          }
          case 'unpublish': {
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item?.release) conflict()
            record(data, user.id, 'unpublish', item.id, { revision: item.release.revision })
            archive(item)
            break
          }
          case 'cancelRollout': {
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item?.canary) conflict()
            record(data, user.id, cmd.type, item.id, { revision: item.canary.revision })
            delete item.canary
            break
          }
          case 'rollout':
          case 'promote':
          case 'rollback': {
            requireApp(data, cmd.id)
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item?.release) conflict()
            if (!studio.current(item, data.studio)) deny()
            if (cmd.type === 'rollout') {
              if (item.canary) {
                if (!current(data, item, item.canary)) deny()
                if (cmd.percent === item.canary.percent) conflict()
                item.canary.percent = cmd.percent
              } else {
                if (JSON.stringify(item.steps) === JSON.stringify(item.release.steps)) conflict()
                item.canary = {
                  revision: data.version + 1, percent: cmd.percent, steps: item.steps,
                  grants: studio.dependencies(item.steps, data.studio),
                }
              }
              record(data, user.id, cmd.type, item.id, { revision: item.canary.revision, percent: cmd.percent })
              break
            }
            if (cmd.type === 'rollback' && item.canary) conflict()
            const source = cmd.type === 'promote' ? item.canary : item.history?.find(h => h.revision === cmd.revision)
            if (!source) conflict()
            if (!current(data, item, source)) deny()
            archive(item)
            // Promotion keeps the candidate's identity. A rollback always gets a fresh revision.
            const revision = cmd.type === 'promote' ? source.revision : data.version + 1
            item.release = { revision, steps: source.steps, grants: source.grants }
            record(data, user.id, cmd.type, item.id, { revision, sourceRevision: source.revision })
            break
          }
          case 'install': {
            const template = studio.catalog.find(t => t.id === cmd.template)
            if (!template) throw new AppError('INVALID_INPUT')
            if (data.apps.some(a => a.id === cmd.id)) conflict()
            data.apps.push({ id: cmd.id, name: cmd.name, enabled: true, budget: cmd.budget })
            data.studio.installed.push({ id: cmd.id, template: template.id, steps: structuredClone(template.steps) })
            record(data, user.id, 'install', cmd.id)
            break
          }
          case 'flow': {
            const item = data.studio.installed.find(i => i.id === cmd.id)
            if (!item) deny()
            const pins = studio.dependencies(cmd.steps, data.studio)
            item.steps = cmd.steps
            if (cmd.publish) {
              requireApp(data, item.id)
              if (item.canary) conflict()
              archive(item)
              item.release = { steps: cmd.steps, revision: data.version + 1, grants: pins }
              record(data, user.id, 'publish', cmd.id, { revision: item.release.revision })
            } else record(data, user.id, 'draft', cmd.id)
            break
          }
          case 'grant': {
            if (cmd.enabled) requireRunning(data)
            const plugin = studio.registry.get(cmd.id)
            if (!plugin?.available || plugin.pin !== cmd.pin) conflict()
            const previous = data.studio.grants.find(g => g.id === cmd.id)
            if (cmd.enabled && previous?.pin === plugin.pin) conflict()
            if (!cmd.enabled && !previous) conflict()
            data.studio.grants = data.studio.grants.filter(g => g.id !== cmd.id)
            if (cmd.enabled) data.studio.grants.push({ id: cmd.id, pin: plugin.pin })
            // A new version or later re-grant must never silently restore a release.
            for (const item of data.studio.installed) {
              if (item.release?.grants.some(g => g.id === cmd.id)) {
                record(data, user.id, 'unpublish', item.id, { revision: item.release.revision })
                archive(item)
              } else if (item.canary?.grants.some(g => g.id === cmd.id)) {
                record(data, user.id, 'cancelRollout', item.id, { revision: item.canary.revision })
                delete item.canary
              }
            }
            record(data, user.id, cmd.enabled ? 'grant' : 'revoke', cmd.id)
            break
          }
          case 'member': {
            const { version, type, ...item } = cmd
            if (item.id === user.id && (!item.active || item.role !== 'admin')) deny()
            if (!item.active || item.role === 'auditor')
              replace(data.lastRestrictions ??= [], { id: item.id, version: data.version + 1 })
            replace(data.members, item)
            record(data, user.id, type, item.id)
            break
          }
          case 'app': {
            const { version, type, ...app } = cmd
            const previous = totals(data).find((a) => a.id === app.id)
            if (
              previous &&
              app.budget < previous.held + previous.spent &&
              app.budget !== previous.budget
            )
              throw new AppError('QUOTA_EXCEEDED')
            if (!app.enabled && previous?.enabled) {
              const item = data.studio.installed.find(i => i.id === app.id)
              if (item) item.lastDisabled = data.version + 1
            }
            replace(data.apps, app)
            record(data, user.id, type, app.id)
            break
          }
          case 'review': {
            const task = data.approvals.find((row) => row.id === cmd.id)
            if (!task || task.applicant === user.id) deny()
            if (task.status !== 'pending') conflict()
            if (cmd.decision === 'approve') {
              requireApp(data, task.app)
              if (access(data, { tenant, user: task.applicant }).role === 'auditor') deny()
            }
            task.reviewer = user.id
            task.status = cmd.decision === 'approve' ? 'approved' : 'rejected'
            record(data, user.id, cmd.decision, cmd.id)
            break
          }
          case 'report':
            data.report = checkedReport(cmd.report)
            record(data, user.id, 'report', 'enterprise')
        }
      },
      guard,
    )
  }
  function requireApp(data: Data, app: string) {
    requireRunning(data)
    if (!data.apps.some((a) => a.enabled && a.id === app)) deny()
  }
  async function submit(who: Principal, submissionData: ConsoleSubmission) {
    const request = valid(submission, submissionData)
    return write(who, (data, user) => {
      if (user.role === 'auditor') deny()
      requireApp(data, request.app)
      if (data.approvals.some((item) => item.id === request.id)) conflict()
      data.approvals.unshift({ ...request, applicant: user.id, status: 'pending' })
      record(data, user.id, 'submit', request.id)
    })
  }
  async function decision(who: Principal, app: string, requestId: string) {
    const p = identity(who)
    const { data } = await load()
    if (access(data, p).role === 'auditor') deny()
    requireApp(data, app)
    const task = data.approvals.find(
      (item) => item.id === requestId && item.app === app && item.applicant === p.user,
    )
    if (!task) deny()
    return { ...task }
  }
  /** Bind an existing operation policy. Both checks are mandatory. */
  function grant(
    app: string,
    allow: (principal: Principal, op: GatewayEvent['operation']) => boolean | Promise<boolean>,
  ) {
    valid(id, app)
    return async (who: Principal, op: GatewayEvent['operation']) => {
      try {
        const p = identity(who)
        if ((await allow(p, op)) !== true) return false
        const { data } = await load()
        requireApp(data, app)
        return access(data, p).role !== 'auditor'
      } catch {
        return false
      }
    }
  }
  async function reserve(who: Principal, app: string, requestId: string, units: number) {
    const item = valid(charge, {
      id: requestId,
      app,
      actor: identity(who).user,
      reserved: units,
      billed: null,
    })
    return write(who, (data, user) => {
      requireApp(data, app)
      if (user.role === 'auditor') deny()
      if (data.charges.some((c) => c.id === item.id)) conflict()
      // A receipt may exceed the reservation. Keep the actual cost and enforce
      // both limits when admitting new reservations, even across applications.
      enforceBudget(data, units)
      const current = totals(data).find((a) => a.id === app)!
      if (units > current.budget - current.held - current.spent)
        throw new AppError('QUOTA_EXCEEDED')
      data.charges.push(item)
      record(data, user.id, 'reserve', app)
    })
  }
  // Server-only invoice reconciliation. No HTTP action accepts provider charges.
  async function settle(requestId: string, billed: number) {
    valid(id, requestId)
    valid(amount, billed)
    const { data, raw } = await load()
    const charge = data.charges.find((c) => c.id === requestId)
    if (!charge) throw new AppError('MISSING_RECEIPT')
    if (charge.billed === billed) return data.version
    if (charge.billed !== null) conflict()
    charge.billed = billed
    totals(data)
    data.version++
    record(data, 'system', 'settle', charge.app)
    if ((await store.compareAndSwap(key, raw, JSON.stringify(valid(state, data)))) !== true)
      conflict()
    return data.version
  }
  /** Preview accepts only a tenant administrator's own draft. No model, external calls or writes. */
  async function runStudio(who: Principal, input: StudioPreview, guard?: () => Promise<void>) {
    const request = valid(preview, input)
    const p = identity(who)
    const check = async () => {
      await guard?.()
      const { data } = await load()
      requireRunning(data)
      if (access(data, p).role !== 'admin' || !data.studio.installed.some(i => i.id === request.id)) deny()
      if (data.version !== request.version) conflict()
      studio.dependencies(request.steps, data.studio)
    }
    await check()
    return studio.run(request.steps, { ...request, requestId: 'preview' }, p, check, AbortSignal.timeout(15000), true)
  }

  /** Server-only entry. Revalidate the session, membership, publication and grants between nodes. */
  async function runPublished(
    who: Principal,
    input: StudioInvocation,
    authorize: (principal: Principal, app: string) => boolean | Promise<boolean>,
    signal: AbortSignal = AbortSignal.timeout(60000),
  ) {
    const request = valid(invocation, input)
    const p = identity(who)
    const checkSession = async () => {
      signal.throwIfAborted()
      if (typeof authorize !== 'function' || (await authorize(p, request.id)) !== true) deny()
      signal.throwIfAborted()
    }
    function release(data: Data) {
      requireApp(data, request.id)
      if (access(data, p).role === 'auditor') deny()
      const item = data.studio.installed.find(i => i.id === request.id)
      if (!item?.release || !studio.current(item, data.studio)) deny()
      const candidate = item.canary
      if (candidate && bucket(tenant, item.id, p.user) < candidate.percent) {
        if (!current(data, item, candidate)) deny()
        return candidate
      }
      return item.release
    }
    await checkSession()
    const { data } = await load()
    const active = release(data)
    const meter = center.begin(data.models, active.revision)
    const reviewing = active.steps.some(step => step.kind === 'review')
    if (reviewing && data.approvals.some(a => a.id === request.requestId)) conflict()
    // Brief revocations must still interrupt slow calls even if access was restored by the next check.
    const ensureCurrent = (next: Data) => {
      if (next.models.changedAtVersion !== data.models.changedAtVersion) deny()
      const item = next.studio.installed.find(i => i.id === request.id)
      const restricted = next.lastRestrictions?.find(m => m.id === p.user)
      if (next.lastPause !== data.lastPause || (item?.lastDisabled ?? 0) > data.version ||
        (restricted?.version ?? 0) > data.version || release(next).revision !== active.revision) deny()
    }
    const check = async () => {
      await checkSession()
      ensureCurrent((await load()).data)
    }
    const result = await studio.run(active.steps, request, p, check, signal, false, meter?.execute)
    await write(p, (next, user) => {
      ensureCurrent(next)
      meter?.commit(next.models)
      if (reviewing) {
        if (next.approvals.some(a => a.id === request.requestId)) conflict()
        next.approvals.unshift({
          id: request.requestId, app: request.id, applicant: p.user, amount: 0, status: 'pending',
          summary: `应用 ${request.id} · 版本 ${active.revision} · 结果复核`,
        })
        record(next, user.id, 'submit', request.requestId)
      }
      record(next, user.id, 'run', request.id, { revision: active.revision })
    }, checkSession)
    // Intermediate values may contain raw personal data or privileged retrievals.
    return {
      output: result.output,
      trace: result.trace.map(({ id, kind, label }) => ({ id, kind, label })),
      revision: active.revision,
      approvalId: reviewing ? request.requestId : null,
    }
  }
  return Object.freeze({ tenant, bootstrap, view, apply, submit, decision, grant, reserve, settle, runStudio, runPublished })
}
export type EnterpriseConsole = ReturnType<typeof createEnterpriseConsole>
