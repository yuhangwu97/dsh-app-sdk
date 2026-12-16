import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { identity, type Principal } from '../../contracts/principal.js'
import type { CheckpointStore } from '../../contracts/storage.js'
import type { GatewayEvent } from '../../contracts/gateway.js'
import { parseEnterpriseReport } from '../enterprise/report.js'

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
const action = z.discriminatedUnion('type', [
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
  action: z.enum([
    'bootstrap',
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
  approvals: z.array(approval).max(5000).refine(distinct),
  charges: z.array(charge).max(10000).refine(distinct),
  events: z.array(event).max(1000),
  report: z.unknown(),
})
type Data = z.infer<typeof state>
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
export function createEnterpriseConsole(options: { tenant: string; store: CheckpointStore }) {
  const tenant = valid(id, options.tenant)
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
  ) {
    data.events.unshift({ actor, action, target, at: new Date().toISOString() })
    data.events.length = Math.min(1000, data.events.length)
  }
  async function bootstrap(initial: ConsoleSeed) {
    const data: Data = {
      ...valid(seed, initial),
      tenant,
      version: 1,
      approvals: [],
      charges: [],
      events: [],
      report: null,
    }
    record(data, 'system', 'bootstrap', tenant)
    if ((await store.compareAndSwap(key, null, JSON.stringify(data))) !== true) conflict()
  }
  async function load() {
    const raw = await store.read(key)
    if (raw === null) throw new AppError('NOT_CONFIGURED')
    try {
      const data = state.parse(JSON.parse(raw))
      if (data.tenant !== tenant) throw Error()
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
    data.version++
    totals(data)
    const next = JSON.stringify(valid(state, data))
    await guard?.()
    if ((await store.compareAndSwap(key, raw, next)) !== true) conflict()
    return data.version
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
      apps: totals(data),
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
          case 'member': {
            const { version, type, ...item } = cmd
            if (item.id === user.id && (!item.active || item.role !== 'admin')) deny()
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
            replace(data.apps, app)
            record(data, user.id, type, app.id)
            break
          }
          case 'review': {
            const task = data.approvals.find((row) => row.id === cmd.id)
            if (!task || task.applicant === user.id) deny()
            if (task.status !== 'pending') conflict()
            if (cmd.decision === 'approve') {
              if (!data.apps.some((a) => a.id === task.app && a.enabled)) deny()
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
  return Object.freeze({ tenant, bootstrap, view, apply, submit, decision, grant, reserve, settle })
}
export type EnterpriseConsole = ReturnType<typeof createEnterpriseConsole>
