import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Context } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { readConnector, type ConnectorPolicy } from '../connectors/index.js'
import { createOrganizationPolicy } from '../governance/organization.js'

interface Decision {
  decision: string
  value?: number
}
const count = z.int().nonnegative().max(1_000_000)
const positive = count.min(1)
const flag = z.boolean()

// Rules run on trusted, projected scalar fields. A result is a suggestion, never a write.
function pilot<S extends z.ZodObject>(
  id: string,
  title: string,
  titleEn: string,
  input: S,
  evaluate: (data: z.output<S>) => Decision,
  examples: [z.input<S>, Decision][],
) {
  const fields = Object.freeze(Object.keys(input.shape))
  return {
    card: Object.freeze({ id, title, titleEn, fields }),
    examples,
    decide(data: Readonly<Record<string, unknown>>) {
      if (!fields.every((field) => Object.hasOwn(data, field))) throw new AppError('DENIED')
      const result = input.safeParse(data)
      if (!result.success) throw new AppError('INVALID_OUTPUT')
      return evaluate(result.data)
    },
  }
}

const rules = [
  pilot(
    'office',
    '行政 · 会议室匹配',
    'Office · Room availability',
    z.object({ free: flag, seats: positive, attendees: positive }),
    (r) => ({ decision: r.free && r.attendees <= r.seats ? 'available' : 'find_alternative' }),
    [
      [{ free: true, seats: 6, attendees: 6 }, { decision: 'available' }],
      [{ free: true, seats: 6, attendees: 7 }, { decision: 'find_alternative' }],
      [{ free: false, seats: 6, attendees: 4 }, { decision: 'find_alternative' }],
    ],
  ),
  pilot(
    'hr',
    '人资 · 假期余额',
    'HR · Leave balance',
    z.object({ balance: count, days: positive }),
    (r) =>
      r.days > r.balance
        ? { decision: 'insufficient_balance' }
        : { decision: 'request_review', value: r.balance - r.days },
    [
      [
        { balance: 4, days: 3 },
        { decision: 'request_review', value: 1 },
      ],
      [{ balance: 0, days: 1 }, { decision: 'insufficient_balance' }],
    ],
  ),
  pilot(
    'finance',
    '财务 · 住宿报销',
    'Finance · Hotel reimbursement',
    z.object({ amount: positive, limit: positive, days: count, deadline: positive }),
    (r) =>
      r.days > r.deadline
        ? { decision: 'late_review' }
        : { decision: 'eligible_amount', value: Math.min(r.amount, r.limit) },
    [
      [
        { amount: 350, limit: 400, days: 7, deadline: 7 },
        { decision: 'eligible_amount', value: 350 },
      ],
      [
        { amount: 450, limit: 400, days: 6, deadline: 7 },
        { decision: 'eligible_amount', value: 400 },
      ],
      [{ amount: 350, limit: 400, days: 8, deadline: 7 }, { decision: 'late_review' }],
    ],
  ),
  pilot(
    'education',
    '教育 · 课程进度',
    'Education · Course progress',
    z.object({ completed: count, total: positive }).refine((r) => r.completed <= r.total),
    (r) =>
      r.total === r.completed
        ? { decision: 'ready_for_review' }
        : { decision: 'remaining_lessons', value: r.total - r.completed },
    [
      [{ completed: 4, total: 4 }, { decision: 'ready_for_review' }],
      [
        { completed: 3, total: 4 },
        { decision: 'remaining_lessons', value: 1 },
      ],
    ],
  ),
  pilot(
    'engineering',
    '研发 · 发布前检查',
    'Engineering · Release readiness',
    z.object({ testsPassed: flag, reviewers: count, required: positive }),
    (r) => ({
      decision: !r.testsPassed
        ? 'fix_tests'
        : r.reviewers < r.required
          ? 'more_reviews'
          : 'ready_for_release_review',
    }),
    [
      [{ testsPassed: true, reviewers: 2, required: 2 }, { decision: 'ready_for_release_review' }],
      [{ testsPassed: false, reviewers: 2, required: 2 }, { decision: 'fix_tests' }],
      [{ testsPassed: true, reviewers: 1, required: 2 }, { decision: 'more_reviews' }],
    ],
  ),
  pilot(
    'sales',
    '销售 · 跟进提醒',
    'Sales · Follow-up reminder',
    z.object({ consent: flag, elapsedDays: count, intervalDays: positive }),
    (r) => ({
      decision: !r.consent
        ? 'do_not_contact'
        : r.elapsedDays >= r.intervalDays
          ? 'follow_up_due'
          : 'wait',
    }),
    [
      [{ consent: true, elapsedDays: 7, intervalDays: 7 }, { decision: 'follow_up_due' }],
      [{ consent: false, elapsedDays: 8, intervalDays: 7 }, { decision: 'do_not_contact' }],
      [{ consent: true, elapsedDays: 6, intervalDays: 7 }, { decision: 'wait' }],
    ],
  ),
  pilot(
    'support',
    '客服 · 工单时限',
    'Support · Ticket deadline',
    z.object({ waitingMinutes: count, targetMinutes: positive }),
    (r) =>
      r.waitingMinutes >= r.targetMinutes
        ? { decision: 'escalate' }
        : { decision: 'minutes_left', value: r.targetMinutes - r.waitingMinutes },
    [
      [
        { waitingMinutes: 29, targetMinutes: 30 },
        { decision: 'minutes_left', value: 1 },
      ],
      [{ waitingMinutes: 30, targetMinutes: 30 }, { decision: 'escalate' }],
    ],
  ),
  pilot(
    'manufacturing',
    '制造 · 批次质检',
    'Manufacturing · Batch inspection',
    z
      .object({ inspected: positive, defects: count, allowedPercent: count.max(100) })
      .refine((r) => r.defects <= r.inspected),
    (r) => ({
      decision:
        r.defects * 100 > r.inspected * r.allowedPercent ? 'quality_review' : 'within_tolerance',
    }),
    [
      [{ inspected: 50, defects: 1, allowedPercent: 2 }, { decision: 'within_tolerance' }],
      [{ inspected: 50, defects: 2, allowedPercent: 2 }, { decision: 'quality_review' }],
    ],
  ),
  pilot(
    'government',
    '政务 · 材料清单',
    'Public services · Document checklist',
    z.object({ form: flag, attachments: flag }),
    (r) => ({
      decision: !r.form
        ? 'missing_form'
        : !r.attachments
          ? 'missing_attachments'
          : 'ready_for_manual_review',
    }),
    [
      [{ form: true, attachments: true }, { decision: 'ready_for_manual_review' }],
      [{ form: false, attachments: true }, { decision: 'missing_form' }],
      [{ form: true, attachments: false }, { decision: 'missing_attachments' }],
    ],
  ),
]

export const enterprisePilots = Object.freeze(rules.map((r) => r.card))

function select(id: string) {
  const rule = rules.find((r) => r.card.id === id)
  if (!rule) throw new AppError('INVALID_INPUT', 'Unknown enterprise pilot')
  return rule
}

/** Return editable sample facts without sharing the fixture used by verifyPilot. */
export function pilotFixture(id: string): Record<string, unknown> {
  return structuredClone(select(id).examples[0][0])
}

export interface PilotOptions {
  pilot: string
  policy: ReturnType<typeof createOrganizationPolicy>
  authorize: ConnectorPolicy['authorize']
  read: (id: string, context: Pick<Context, 'principal' | 'signal'>) => unknown
}

/** Host binds the industry rule and row source. The model can only request a row ID. */
export function createPilotTool({ pilot, policy, authorize, read }: PilotOptions): BusinessTool {
  const { card, decide } = select(pilot)
  if (typeof read !== 'function' || typeof authorize !== 'function')
    throw new AppError('INVALID_INPUT')
  return readConnector({
    name: 'pilot_' + pilot,
    description: card.titleEn + ' for one authorized record ID',
    tenant: policy.tenant,
    authorize: async (who, id) =>
      (await policy.authorizeOperation(who, 'run')) && (await authorize(who, id)),
    output: z.object({ decision: z.string(), value: count.optional() }),
    async read(id, ctx) {
      const row = await read(id, ctx)
      if (
        !row ||
        typeof row !== 'object' ||
        Object.getOwnPropertyDescriptor(row, 'id')?.value !== id
      )
        throw new AppError('DENIED')
      const fields = await policy.project(ctx.principal, pilot, row, ctx.signal)
      if (!fields) throw new AppError('DENIED')
      return decide(fields)
    },
  })
}

/** Exercise a deterministic rule with synthetic data, including denial and mid-read revocation. */
export async function verifyPilot(id: string) {
  const { card, examples } = select(id)
  const principal = { tenant: 'demo', user: 'reader' }
  let active = true
  const policy = createOrganizationPolicy({
    tenant: principal.tenant,
    member: () => ({
      ...principal,
      active,
      department: 'ops',
      position: 'staff',
      roles: ['reader'],
      groups: [],
    }),
    grants: [{ role: 'reader', operations: ['run'] }],
    resources: [{ role: 'reader', resource: id, scope: 'own', fields: card.fields }],
  })
  let reads = 0
  let revoke = false
  const connector = createPilotTool({
    pilot: id,
    policy,
    authorize: (_, key) => key === 'item',
    read(key) {
      if (revoke) active = false
      const [data] = examples[reads++ % examples.length]
      return { ...data, id: key, tenant: principal.tenant, owner: principal.user, notes: 'private' }
    },
  })
  const call = (tenant: string) =>
    connector.invoke(
      { id: 'item' },
      {
        principal: { ...principal, tenant },
        signal: new AbortController().signal,
      },
    )
  const denied = async (tenant: string) => {
    try {
      await call(tenant)
      return false
    } catch (error) {
      return error instanceof AppError && error.code === 'DENIED'
    }
  }
  const decisions: string[] = []
  const tests: boolean[] = []
  for (const [, expected] of examples) {
    const actual = await call(principal.tenant)
    tests.push(actual === JSON.stringify(expected))
    decisions.push(JSON.parse(actual).decision)
  }
  tests.push((await denied('other')) && reads === examples.length)
  revoke = true
  tests.push((await denied(principal.tenant)) && !active)
  return { id, checks: tests.length, passed: tests.every(Boolean), decisions }
}
