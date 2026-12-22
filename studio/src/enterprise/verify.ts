import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { targets, parseEnterpriseReport, type EnterpriseCheck } from './report.js'
import { createKnowledgeGovernance } from '@yuhangwu97/dsh-app-sdk/internal/governance/governance.js'
import { askKnowledge } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/answer.js'
import { createAuditJournal } from '@yuhangwu97/dsh-app-sdk/internal/governance/audit.js'
import { createBudget, createBudgetRouter } from '@yuhangwu97/dsh-app-sdk/internal/governance/budget.js'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/orchestration/checkpoint.js'
import { readConnector } from '@yuhangwu97/dsh-app-sdk/internal/connectors/index.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/memory.js'
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/internal/orchestration/durable.js'
import { createOrganizationPolicy } from '@yuhangwu97/dsh-app-sdk/internal/governance/organization.js'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/internal/gateway/tenant.js'

const owner = { tenant: 'alpha', user: 'employee' }
const reviewer = { tenant: 'alpha', user: 'finance' }
const other = { tenant: 'beta', user: 'employee' }
const person = (active = true) => ({
  ...owner,
  active,
  roles: ['reader'],
  groups: ['staff'],
  department: 'sales',
  position: 'assistant',
})
const doc = { id: 'hotel', revision: '2', tenant: 'alpha', text: 'hotel limit 400' }
const denied = { code: 'DENIED' }

async function access() {
  let active = true
  const policy = createOrganizationPolicy({
    tenant: owner.tenant,
    member: () => person(active),
    grants: [{ role: 'reader', department: 'sales', group: 'staff', operations: ['search'] }],
    resources: [{ role: 'reader', resource: 'claim', scope: 'own', fields: ['amount'] }],
  })
  const row = { tenant: 'alpha', owner: owner.user, amount: 350, bank: 'private' }
  assert.deepEqual(await policy.project(owner, 'claim', row), { amount: 350 })
  assert.equal(await policy.project(owner, 'claim', { ...row, owner: 'another' }), null)
  assert.equal(await policy.authorizeOperation(owner, 'sync'), false)
  const gateway = createTenantGateway<string>({
    authenticate: (token) => (token === 'local' ? owner : null),
    tenants: [
      {
        tenant: owner.tenant,
        agent: {},
        authorizeOperation: policy.authorizeOperation,
        knowledge: {
          async search() {
            active = false
            return [doc]
          },
        },
      },
    ],
  })
  await assert.rejects(gateway.search('unknown', 'hotel'), denied)
  await assert.rejects(gateway.search('local', 'hotel'), denied)
  assert.equal(active, false)
  assert.equal(await policy.authorizeOperation(owner, 'search'), false)
}

async function connector() {
  let enabled = true,
    reads = 0
  const tool = readConnector({
    name: 'claim',
    description: 'Read a test claim',
    tenant: 'alpha',
    authorize: (who, id) => enabled && who.user === owner.user && id === 'A',
    output: z.object({ amount: z.int() }),
    read() {
      reads++
      return { amount: 350, private: 'sensitive' }
    },
  })
  const invoke = (principal = owner) =>
    tool.invoke({ id: 'A' }, { principal, signal: new AbortController().signal })
  assert.deepEqual(JSON.parse(await invoke()), { amount: 350 })
  await assert.rejects(invoke(other), denied)
  enabled = false
  await assert.rejects(invoke(), denied)
  assert.equal(reads, 1)
}

async function answer() {
  const knowledge = textKnowledge([doc])
  const ask = (amount: number) =>
    askKnowledge(
      {
        knowledge,
        query: 'hotel',
        question: 'Claim for 350?',
        agent: {
          run: async () => ({ text: JSON.stringify({ answer: String(amount), citations: [1] }) }),
        },
        validateAnswer: (c) =>
          c.answer === String(Math.min(350, 400)) && c.citations[0].revision === '2',
      },
      owner,
    )
  await assert.rejects(ask(400), { code: 'INSUFFICIENT_EVIDENCE' })
  assert.deepEqual(await ask(350), { answer: '350', citations: [{ id: 'hotel', revision: '2' }] })
  return { cases: 2, correct: 2 }
}

async function audit() {
  const journal = createAuditJournal({
    tenant: 'alpha',
    store: memoryCheckpointStore(),
    secret: randomBytes(32).toString('hex'),
    authorizeRead: (p) => p.user === reviewer.user,
    authorizeRecord: (p) => p.user === reviewer.user,
  })
  const gateway = createTenantGateway<string>({
    authenticate: () => owner,
    tenants: [{ tenant: 'alpha', agent: {}, knowledge: textKnowledge([doc]), audit: journal }],
  })
  await gateway.search('synthetic', 'hotel')
  const rows = await journal.read(reviewer)
  assert.equal(rows.length, 2)
  assert.equal(rows[1].citations.length, 1)
  const requestId = rows[1].requestId
  await journal.record(reviewer, {
    requestId,
    kind: 'approval',
    reference: 'privateRef',
    status: 'approved',
  })
  await journal.record(reviewer, {
    requestId,
    kind: 'receipt',
    reference: 'privateRef',
    status: 'confirmed',
  })
  assert.equal((await journal.verify(reviewer)).count, 4)
  const events = await journal.read(reviewer, requestId)
  assert.deepEqual(
    events.map((r) => r.kind),
    ['started', 'completed', 'approval', 'receipt'],
  )
  assert.doesNotMatch(JSON.stringify(events), /employee|hotel|privateRef/)
  await assert.rejects(journal.read(owner), denied)
}

async function recovery() {
  const store = memoryCheckpointStore()
  let issued = 0
  const open = () =>
    durableWorkflow<{ amount: number }>({
      name: 'expenses',
      version: '1',
      store,
      authorize: ({ owner }) => owner.tenant === 'alpha',
    })
      .step('draft', (input) => input)
      .approval('review', (_, { reviewer: r }) => r.user === reviewer.user)
      .step('issue', (draft) => {
        issued++
        return draft
      })
  assert.equal((await open().start('job', { amount: 350 }, owner)).status, 'pending')
  const decision = { step: 'review', reviewer, decision: 'approve' as const }
  await assert.rejects(open().review('job', owner, { ...decision, reviewer: owner }), denied)
  assert.equal((await open().review('job', owner, decision)).status, 'completed')
  await assert.rejects(open().review('job', owner, decision), { code: 'INVALID_INPUT' })
  await open().resume('job', owner)
  assert.equal(issued, 1)
  assert.deepEqual(await open().result('job', owner), { amount: 350 })
}

async function budget() {
  const ledger = createBudget({
    tenant: 'alpha',
    period: 'test',
    ceiling: 50,
    store: memoryCheckpointStore(),
  })
  const rates = { inputPerMillion: 1, outputPerMillion: 2 }
  const router = createBudgetRouter({
    budget: ledger,
    routes: [
      { id: 'large', reserve: 80, rates, model: { script: () => 'unexpected' } },
      { id: 'small', reserve: 50, rates, model: { script: () => 'ok' } },
    ],
  })
  const allocation = { department: 'sales', application: 'support' }
  const { model, result } = await router.run('test', owner, 'job', allocation)
  assert.equal(model, 'small')
  assert.equal(result.text, 'ok')
  const { spent } = await ledger.snapshot()
  assert.equal(spent, 20)
  await assert.rejects(router.run('test', owner, 'next', allocation), { code: 'QUOTA_EXCEEDED' })
  return { estimatedMicrounits: spent }
}

async function governance() {
  let now = 10,
    withdrawn = false
  const { knowledge } = createKnowledgeGovernance({
    tenant: 'alpha',
    source: textKnowledge([doc]),
    now: () => now,
    versions: () => [
      { policy: 'travel', revision: '2', passages: ['hotel'], from: 10, until: 20, withdrawn },
    ],
  })
  assert.equal((await knowledge.search('hotel', owner)).length, 1)
  withdrawn = true
  assert.deepEqual(await knowledge.search('hotel', owner), [])
  withdrawn = false
  now = 20
  assert.deepEqual(await knowledge.search('hotel', owner), [])
}

async function isolation() {
  const tenants = ['alpha', 'beta']
  const knowledge = textKnowledge(
    tenants.map((tenant) => ({ ...doc, tenant, text: 'hotel ' + tenant })),
  )
  const gateway = createTenantGateway<string>({
    authenticate: (tenant) => ({ tenant, user: 'employee' }),
    tenants: tenants.map((tenant) => ({ tenant, knowledge, agent: {}, maxConcurrent: 50 })),
  })
  const times = await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      const tenant = tenants[i % 2]
      const start = performance.now()
      const rows = await gateway.search(tenant, 'hotel')
      assert.deepEqual(rows, [{ id: 'hotel', revision: '2', text: 'hotel ' + tenant }])
      return performance.now() - start
    }),
  )
  return { concurrent: times.length, p95Ms: Math.ceil(times.sort((a, b) => a - b)[94]) }
}

const local = { access, connector, answer, audit, recovery, budget, governance, isolation }
type Target = (typeof targets)[number]
type Probe = (signal: AbortSignal) => boolean | Promise<boolean>
export interface EnterpriseVerification {
  /** Trusted host checks. They must verify the actual response and return exactly true. */
  probes?: Partial<Record<Target, Probe>>
  requireTarget?: boolean
  timeoutMs?: number
  maxP95Ms?: number
}
type Check = EnterpriseCheck
async function runProbe(probe: Probe, timeoutMs: number) {
  const start = performance.now()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false)
      controller.abort()
    }, timeoutMs)
  })
  try {
    const passed = await Promise.race([timeout, probe(controller.signal)])
    if (performance.now() - start >= timeoutMs) controller.abort()
    return !controller.signal.aborted && passed === true
  } finally {
    clearTimeout(timer)
  }
}

/** Always report unconfigured target probes, independently of the local exit policy. */
export async function verifyEnterprise(options: EnterpriseVerification = {}) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (k) => !['probes', 'requireTarget', 'timeoutMs', 'maxP95Ms'].includes(k),
    )
  )
    throw new AppError('INVALID_INPUT')
  const { probes = {}, requireTarget = false, timeoutMs = 30000, maxP95Ms } = options
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 87_000_000 ||
    (maxP95Ms !== undefined && (!Number.isSafeInteger(maxP95Ms) || maxP95Ms < 0)) ||
    typeof requireTarget !== 'boolean' ||
    !probes ||
    typeof probes !== 'object' ||
    Array.isArray(probes) ||
    Object.keys(probes).some(
      (k) => !targets.includes(k as Target) || typeof probes[k as Target] !== 'function',
    )
  )
    throw new AppError('INVALID_INPUT')
  const checks: Check[] = []
  for (const id of Object.keys(local) as (keyof typeof local)[]) {
    const start = performance.now()
    let status: Check['status'] = 'failed'
    let metrics: Check['metrics']
    try {
      metrics = (await local[id]()) || undefined
      if (id !== 'isolation' || maxP95Ms === undefined || (metrics?.p95Ms ?? Infinity) <= maxP95Ms)
        status = 'passed'
    } catch {
      /* Never serialize payloads, exceptions or assertion diffs. */
    }
    checks.push({
      id,
      scope: 'local',
      status,
      durationMs: Math.ceil(performance.now() - start),
      ...(metrics ? { metrics } : {}),
    })
  }
  for (const id of targets) {
    const start = performance.now()
    const probe = Object.hasOwn(probes, id) ? probes[id] : undefined
    let status: Check['status'] = 'pending'
    if (probe) {
      try {
        status = (await runProbe(probe, timeoutMs)) ? 'passed' : 'failed'
      } catch {
        status = 'failed'
      }
    }
    checks.push({ id, scope: 'target', status, durationMs: Math.ceil(performance.now() - start) })
  }
  const complete = checks.every((c) => c.status === 'passed')
  const ok = checks.every(
    (c) => c.status === 'passed' || (!requireTarget && c.status === 'pending'),
  )
  return parseEnterpriseReport({
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    ok,
    complete,
    requireTarget,
    maxP95Ms,
    checks,
  })
}
