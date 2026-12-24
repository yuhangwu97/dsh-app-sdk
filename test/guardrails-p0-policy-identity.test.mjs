import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  authorize,
  canApprove,
  createAgentIdentity,
  createCedarPolicyAdapter,
  createFilePolicyStore,
  createGuardrailPolicy,
  createMemoryPolicyStore,
  createOpaPolicyAdapter,
  createServiceIdentity,
  delegate,
  evaluate,
  expensePolicy,
  explain,
  fromOidcClaims,
  fromScimUser,
  onBehalfOf,
  procurementPolicy,
  refundPolicy,
  simulate,
} from '../guardrails/dist/index.js'

const owner = 'alice'
const manager = createAgentIdentity({ agent: 'agent-manager', user: 'manager', tenant: 'shop', roles: ['manager'] })
const buyer = createAgentIdentity({ agent: 'agent-buyer', user: 'buyer', tenant: 'shop', roles: ['buyer'] })
const finance = createAgentIdentity({ agent: 'agent-finance', user: 'finance', tenant: 'shop', roles: ['finance'] })
const agentAlice = createAgentIdentity({
  agent: 'agent-alice', user: owner, tenant: 'shop', roles: ['manager'], delegatedBy: owner, delegationChain: [owner],
})

test('policy conditions cover tenant, roles, args, amount, time window, risk, tool pattern and default deny', () => {
  const policy = createGuardrailPolicy({
    name: 'conditions', version: 'v2',
    rules: [
      { id: 'lookup', conditions: { tool: 'lookup*' }, outcome: 'allow' },
      { id: 'admin-deny', priority: 100, conditions: { tenant: 'shop', roles: { any: ['admin'] } }, outcome: 'deny', reason: 'ADMIN_DENY' },
      {
        id: 'purchase-review', priority: 5,
        conditions: {
          tenant: 'shop', tool: 'purchase*', roles: ['buyer'],
          args: { currency: 'CNY', 'customer.tier': { in: ['vip', 'gold'] }, quantity: { gte: 2 } },
          amount: { gte: 50_000, lte: 100_000 }, risk: 'high',
        },
        outcome: 'require_approval', roles: ['buyer'], reason: 'PURCHASE_REVIEW',
      },
    ],
  })
  assert.equal(evaluate(policy, { tool: 'lookupOrder', readOnly: true }).outcome, 'allow')
  assert.deepEqual(evaluate(policy, { tool: 'write' }), { outcome: 'deny', reason: 'DEFAULT_DENY', policyVersion: 'v2' })
  assert.equal(evaluate(policy, { tool: 'write', write: false }).reason, 'DEFAULT_ALLOW')
  const base = {
    tenant: 'shop', tool: 'purchaseLaptop', roles: ['employee', 'buyer'], risk: 'high', amount: 60_000,
    args: { currency: 'CNY', quantity: 2, customer: { tier: 'vip' } },
  }
  const approved = evaluate(policy, base)
  assert.equal(approved.outcome, 'require_approval')
  assert.equal(approved.ruleId, 'purchase-review')
  assert.equal(approved.reason, 'PURCHASE_REVIEW')
  assert.deepEqual(approved.chain, [{ level: 1, reviewers: undefined, roles: ['buyer'], requiredCount: 1 }].map(({ reviewers: _r, ...rest }) => rest))
  assert.equal(evaluate(policy, { ...base, args: { ...base.args, currency: 'USD' } }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, args: { ...base.args, quantity: 1 } }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, args: { ...base.args, customer: { tier: 'basic' } } }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, amount: 49_999 }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, amount: 100_001 }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, risk: 'medium' }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, roles: ['admin'] }).outcome, 'deny')
  assert.equal(evaluate(policy, { ...base, tenant: 'other' }).outcome, 'deny')

  // time windows: clock, wrapping clock, instant and weekdays
  const timePolicy = createGuardrailPolicy({ rules: [
    { id: 'hours', conditions: { time: { from: '09:00', to: '17:00' } }, outcome: 'allow' },
  ] })
  assert.equal(evaluate(timePolicy, { tool: 't', time: '2026-01-01T10:00:00Z' }).outcome, 'allow')
  assert.equal(evaluate(timePolicy, { tool: 't', time: '2026-01-01T20:00:00Z' }).outcome, 'deny')
  const wrapPolicy = createGuardrailPolicy({ rules: [
    { id: 'night', conditions: { time: { from: '22:00', to: '06:00' } }, outcome: 'allow' },
  ] })
  assert.equal(evaluate(wrapPolicy, { tool: 't', time: '2026-01-01T23:00:00Z' }).outcome, 'allow')
  assert.equal(evaluate(wrapPolicy, { tool: 't', time: '2026-01-01T12:00:00Z' }).outcome, 'deny')
  const instantPolicy = createGuardrailPolicy({ rules: [
    { id: 'date', conditions: { time: { from: '2026-01-01T00:00:00Z', to: '2026-01-31T23:59:59Z', daysOfWeek: [1, 2, 3, 4, 5] } }, outcome: 'allow' },
  ] })
  assert.equal(evaluate(instantPolicy, { tool: 't', time: '2026-01-05T10:00:00Z' }).outcome, 'allow')
  assert.equal(evaluate(instantPolicy, { tool: 't', time: '2026-02-01T10:00:00Z' }).outcome, 'deny')
  assert.equal(evaluate(instantPolicy, { tool: 't', time: '2026-01-04T10:00:00Z' }).outcome, 'deny')
  assert.equal(evaluate(timePolicy, { tool: 't', time: 'not-a-time' }).outcome, 'deny')

  // priority: higher priority wins; equal priority deny overrides
  const priority = createGuardrailPolicy({ rules: [
    { id: 'allow-low', priority: 1, conditions: { tool: 'x' }, outcome: 'allow' },
    { id: 'deny-high', priority: 5, conditions: { tool: 'x' }, outcome: 'deny' },
  ] })
  assert.equal(evaluate(priority, { tool: 'x' }).outcome, 'deny')
  const allowHigher = createGuardrailPolicy({ rules: [
    { id: 'allow-high', priority: 10, conditions: { tool: 'x' }, outcome: 'allow' },
    { id: 'deny-low', priority: 1, conditions: { tool: 'x' }, outcome: 'deny' },
  ] })
  assert.equal(evaluate(allowHigher, { tool: 'x' }).outcome, 'allow')
  const equalPriority = createGuardrailPolicy({ rules: [
    { id: 'allow', conditions: { tool: 'x' }, outcome: 'allow' },
    { id: 'deny', conditions: { tool: 'x' }, outcome: 'deny' },
  ] })
  assert.equal(evaluate(equalPriority, { tool: 'x' }).outcome, 'deny')
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'a', outcome: 'nope' }] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'a', conditions: { unknown: true }, outcome: 'allow' }] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'a', outcome: 'deny', roles: ['x'] }] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'a', outcome: 'require_approval', levels: [] }] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'a', outcome: 'require_approval', requiredCount: 2, reviewers: ['only'] }] }), { code: 'INVALID_INPUT' })
})

test('approval chains, dual control, owner SoD and templates', () => {
  const policy = createGuardrailPolicy({
    name: 'approvals',
    rules: [
      { id: 'buyer-then-finance', conditions: { tool: 'chain' }, outcome: 'chain', levels: [{ name: 'buyer', roles: ['buyer'] }, { name: 'finance', roles: ['finance'], requiredCount: 1 }] },
      { id: 'dual', conditions: { tool: 'dual' }, outcome: 'dual_control', roles: ['manager'] },
      { id: 'explicit', conditions: { tool: 'explicit' }, outcome: 'require_approval', reviewers: ['alice', 'bob'] },
      { id: 'owner-only', conditions: { tool: 'owner-only' }, outcome: 'dual_control', reviewers: ['alice', 'bob'] },
    ],
  })
  const chain = evaluate(policy, { tool: 'chain', owner: 'alice' })
  assert.equal(chain.outcome, 'chain')
  assert.deepEqual(chain.chain, [
    { level: 1, name: 'buyer', roles: ['buyer'], requiredCount: 1 },
    { level: 2, name: 'finance', roles: ['finance'], requiredCount: 1 },
  ])
  const dual = evaluate(policy, { tool: 'dual', owner: 'alice' })
  assert.equal(dual.outcome, 'dual_control')
  assert.equal(dual.chain.length, 1)
  assert.equal(dual.chain[0].requiredCount, 2)
  assert.deepEqual(dual.chain[0].roles, ['manager'])
  const explicit = evaluate(policy, { tool: 'explicit', owner: 'alice' })
  assert.deepEqual(explicit.chain, [{ level: 1, reviewers: ['bob'], requiredCount: 1 }])
  // owner-only dual control cannot satisfy 2 distinct non-owner reviewers.
  const ownerOnly = evaluate(policy, { tool: 'owner-only', owner: 'alice' })
  assert.equal(ownerOnly.outcome, 'deny')
  assert.equal(ownerOnly.reason, 'SOD_OWNER_CANNOT_APPROVE')
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'x', outcome: 'chain', levels: [{ reviewers: ['a'] }, { reviewers: ['a'] }] }] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createGuardrailPolicy({ rules: [{ id: 'x', outcome: 'dual_control', levels: [{ reviewers: ['a'] }] }] }), { code: 'INVALID_INPUT' })

  const procurement = procurementPolicy()
  const small = evaluate(procurement, { tool: 'requestPurchase', amount: 50_000, owner: owner })
  assert.equal(small.outcome, 'require_approval')
  assert.deepEqual(small.chain.map((level) => level.roles), [['buyer']])
  const large = evaluate(procurement, { tool: 'requestPurchase', amount: 50_001, owner: owner })
  assert.equal(large.outcome, 'dual_control')
  assert.deepEqual(large.chain.map((level) => level.roles), [['buyer'], ['finance']])
  assert.equal(evaluate(procurement, { tool: 'other', amount: 10 }).outcome, 'deny')
  assert.equal(evaluate(procurementPolicy({ thresholdCents: 100 }), { tool: 'requestPurchase', amount: 101 }).outcome, 'dual_control')

  const expense = expensePolicy()
  assert.equal(evaluate(expense, { tool: 'submitExpense', amount: 100_000 }).outcome, 'require_approval')
  assert.deepEqual(evaluate(expense, { tool: 'submitExpense', amount: 100_000 }).chain[0].roles, ['finance'])
  assert.equal(evaluate(expense, { tool: 'submitExpense', amount: 100_001 }).outcome, 'dual_control')

  const refund = refundPolicy()
  assert.equal(evaluate(refund, { tool: 'issueRefund', amount: 50_000 }).outcome, 'allow')
  const refundReview = evaluate(refund, { tool: 'issueRefund', amount: 50_001 })
  assert.equal(refundReview.outcome, 'require_approval')
  assert.deepEqual(refundReview.chain[0].roles, ['manager'])
  assert.equal(canApprove(agentAlice, { owner, tool: 'issueRefund', roles: ['manager'] }), false)
  assert.equal(canApprove(manager, { owner, tool: 'issueRefund', roles: ['manager'] }), true)
  assert.equal(canApprove(manager, { owner, tool: 'issueRefund', roles: ['finance'] }), false)
})

test('budgets use host-provided usage only; invalid usage/config fails INVALID_INPUT', () => {
  const policy = createGuardrailPolicy({
    name: 'budgets',
    rules: [{ id: 'purchase', conditions: { tool: 'purchase*' }, outcome: 'allow' }],
    budgets: {
      daily: { amount: 100_000, count: 2 },
      monthly: { amount: 500_000 },
    },
  })
  assert.equal(evaluate(policy, { tool: 'purchase', amount: 60_000, usage: { daily: { amount: 50_000, count: 1 }, monthly: { amount: 100_000 } } }).outcome, 'deny')
  assert.equal(evaluate(policy, { tool: 'purchase', amount: 10_000, usage: { daily: { amount: 50_000, count: 1 }, monthly: { amount: 100_000 } } }).outcome, 'allow')
  const countOver = evaluate(policy, { tool: 'purchase', amount: 1, usage: { daily: { amount: 0, count: 2 }, monthly: { amount: 0 } } })
  assert.equal(countOver.reason, 'BUDGET_EXCEEDED')
  assert.equal(countOver.outcome, 'deny')
  const monthlyOver = evaluate(policy, { tool: 'purchase', amount: 10_000, usage: { daily: { amount: 0, count: 0 }, monthly: { amount: 495_000 } } })
  assert.equal(monthlyOver.reason, 'BUDGET_EXCEEDED')
  assert.throws(() => evaluate(policy, { tool: 'purchase', amount: 10 }), { code: 'INVALID_INPUT' })
  assert.throws(() => evaluate(policy, { tool: 'purchase', amount: 10, usage: { daily: { amount: -1 } } }), { code: 'INVALID_INPUT' })
  assert.throws(() => evaluate(policy, { tool: 'purchase', amount: -1, usage: { daily: { amount: 0 } } }), { code: 'INVALID_INPUT' })
  assert.throws(() => createGuardrailPolicy({ rules: [], budgets: { daily: { amount: -5 } } }), { code: 'INVALID_INPUT' })

  const escalate = createGuardrailPolicy({
    rules: [{ id: 'allow', conditions: { tool: 'purchase*' }, outcome: 'allow' }],
    budgets: { daily: { count: 1, outcome: 'require_approval', roles: ['manager'] } },
  })
  const over = evaluate(escalate, { tool: 'purchase', amount: 1, usage: { daily: { count: 1 } } })
  assert.equal(over.outcome, 'require_approval')
  assert.equal(over.reason, 'BUDGET_EXCEEDED')
  assert.deepEqual(over.chain[0].roles, ['manager'])

  const ruleBudget = createGuardrailPolicy({
    rules: [{ id: 'allow', conditions: { tool: 'purchase*' }, outcome: 'allow', budgets: { daily: { amount: 100 } } }],
  })
  assert.equal(evaluate(ruleBudget, { tool: 'purchase', amount: 60, usage: { daily: { amount: 50 } } }).reason, 'BUDGET_EXCEEDED')
  assert.equal(evaluate(ruleBudget, { tool: 'purchase', amount: 50, usage: { daily: { amount: 50 } } }).outcome, 'allow')
})

test('simulate and explain return bounded summaries without leaking arguments', () => {
  const policy = createGuardrailPolicy({
    name: 'sim', version: '7',
    rules: [
      { id: 'allow', conditions: { tool: 'lookup*' }, outcome: 'allow' },
      { id: 'review', conditions: { tool: 'refund*' }, outcome: 'require_approval', roles: ['manager'] },
    ],
  })
  const results = simulate(policy, [
    { tool: 'lookupOrder', readOnly: true },
    { tool: 'refund', args: { secret: 'super-secret-value' }, owner: 'alice' },
    { tool: 'write' },
  ])
  assert.equal(results.length, 3)
  assert.deepEqual(results.map((result) => result.outcome), ['allow', 'require_approval', 'deny'])
  assert.equal(results.results, results)
  assert.deepEqual(results.summary, { allow: 1, deny: 1, require_approval: 1, dual_control: 0, chain: 0, total: 3 })
  assert.equal(results.policyVersion, '7')
  const explanation = explain(policy, { tool: 'refund', args: { secret: 'super-secret-value' }, owner: 'alice' })
  assert.equal(explanation.outcome, 'require_approval')
  assert.equal(explanation.ruleId, 'review')
  assert.equal(explanation.matchedRuleIds.length, 1)
  assert.equal(explanation.evaluatedRules.length, 2)
  assert.equal(explanation.budget.checked, false)
  assert.match(explanation.explanation, /Matched rule review/)
  assert.doesNotMatch(JSON.stringify(explanation), /super-secret-value/)
  assert.doesNotMatch(JSON.stringify(simulate(policy, [{ tool: 'refund', args: { secret: 'super-secret-value' } }])), /super-secret-value/)
  assert.throws(() => simulate(policy, 'nope'), { code: 'INVALID_INPUT' })
})

test('policy version/revision CAS works in memory and file stores', async () => {
  const root = await mkdtemp(join(tmpdir(), 'guardrail-policy-'))
  try {
    const store = createMemoryPolicyStore()
    assert.equal(await store.read(), null)
    const v1 = await store.compareAndSwap(null, {
      name: 'p', version: '1', rules: [{ id: 'allow', conditions: { tool: 'x' }, outcome: 'allow' }],
    })
    assert.equal(v1.version, '1')
    assert.equal(v1.revision, 1)
    assert.equal(await store.compareAndSwap(null, { rules: [{ id: 'a', outcome: 'deny' }] }), false)
    const v2 = await store.compareAndSwap(1, {
      name: 'p', version: '2', rules: [{ id: 'deny', conditions: { tool: 'x' }, outcome: 'deny' }],
    })
    assert.equal(v2.revision, 2)
    assert.equal(v2.version, '2')
    assert.equal(v2.evaluate({ tool: 'x' }).outcome, 'deny')
    assert.equal(await store.compareAndSwap(1, { rules: [{ id: 'a', outcome: 'allow' }] }), false)
    assert.equal((await store.compareAndSwap('p', v2, { name: 'p', version: '3', rules: [{ id: 'a', conditions: { tool: 'x' }, outcome: 'allow' }] })).revision, 3)
    assert.equal((await store.read('p')).version, '3')
    assert.equal(await store.read('other'), null)

    const file = join(root, 'policy.json')
    const fileStore = createFilePolicyStore(file)
    assert.equal(await fileStore.read(), null)
    const f1 = await fileStore.compareAndSwap(null, { name: 'f', version: 'a', rules: [{ id: 'r', conditions: { tool: 'x' }, outcome: 'allow' }] })
    assert.equal(f1.revision, 1)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(stored.version, 1)
    assert.equal(stored.policy.revision, 1)
    assert.equal(await fileStore.compareAndSwap(null, { rules: [{ id: 'n', outcome: 'deny' }] }), false)
    assert.equal((await fileStore.compareAndSwap(1, { name: 'f', version: 'b', rules: [{ id: 'r', conditions: { tool: 'x' }, outcome: 'deny' }] })).revision, 2)
    const reopened = createFilePolicyStore(file)
    assert.equal((await reopened.read()).version, 'b')
    assert.equal((await reopened.read()).evaluate({ tool: 'x' }).outcome, 'deny')
    await writeFile(file, '{bad', 'utf8')
    await assert.rejects(createFilePolicyStore(file).read(), { code: 'INVALID_OUTPUT' })
    assert.throws(() => createFilePolicyStore('relative.json'), { code: 'INVALID_INPUT' })
    await assert.rejects(createMemoryPolicyStore().compareAndSwap('bad', null, {}), { code: 'INVALID_INPUT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('OPA and Cedar structural adapters use injected fetch only and keep errors fixed', async () => {
  const calls = []
  const opa = createOpaPolicyAdapter({
    url: 'http://opa.test/v1/data/guardrails/decision', policyVersion: 'opa-1',
    headers: { authorization: 'Bearer secret-opa-token' },
    fetch: async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ result: { outcome: 'dual_control', chain: [{ roles: ['buyer'] }, { roles: ['finance'] }] } }), { status: 200 })
    },
  })
  const result = await opa.evaluate({ tenant: 'shop', tool: 'purchase', amount: 60_000, roles: ['buyer'] })
  assert.equal(result.outcome, 'dual_control')
  assert.equal(result.reason, 'OPA_DUAL_CONTROL')
  assert.equal(result.policyVersion, 'opa-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://opa.test/v1/data/guardrails/decision')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret-opa-token')
  assert.equal(JSON.parse(calls[0].init.body).input.tool, 'purchase')
  assert.equal((await opa({ tool: 'x' })).outcome, 'dual_control')

  const opaAllow = createOpaPolicyAdapter({ url: 'https://opa.test/v1/data/p', fetch: async () => new Response(JSON.stringify({ result: true }), { status: 200 }) })
  assert.equal((await opaAllow.evaluate({ tool: 'x' })).outcome, 'allow')
  const opaDeny = createOpaPolicyAdapter({ url: 'https://opa.test/v1/data/p', fetch: async () => new Response(JSON.stringify({ result: false }), { status: 200 }) })
  assert.equal((await opaDeny.evaluate({ tool: 'x' })).outcome, 'deny')
  const opaError = createOpaPolicyAdapter({
    url: 'https://opa.test/v1/data/p', timeoutMs: 1000,
    fetch: async () => { throw new Error('secret upstream failure') },
  })
  await assert.rejects(opaError.evaluate({ tool: 'x' }), (error) => {
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.doesNotMatch(String(error.message), /secret/)
    return true
  })
  const opaBad = createOpaPolicyAdapter({ url: 'https://opa.test/v1/data/p', fetch: async () => new Response('not-json', { status: 200 }) })
  await assert.rejects(opaBad.evaluate({ tool: 'x' }), { code: 'INVALID_OUTPUT' })
  const opa500 = createOpaPolicyAdapter({ url: 'https://opa.test/v1/data/p', fetch: async () => new Response('secret body', { status: 500 }) })
  await assert.rejects(opa500.evaluate({ tool: 'x' }), (error) => {
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.doesNotMatch(String(error.message), /secret/)
    return true
  })
  assert.throws(() => createOpaPolicyAdapter({ url: 'https://opa.test/v1/data/p' }), { code: 'INVALID_INPUT' })
  assert.throws(() => createOpaPolicyAdapter({ url: 'https://user:pass@opa.test/x', fetch: async () => new Response('{}') }), { code: 'INVALID_INPUT' })

  const cedarCalls = []
  const cedar = createCedarPolicyAdapter({
    url: 'http://cedar.test/authorize', policyVersion: 'cedar-1',
    fetch: async (url, init) => {
      cedarCalls.push({ url, init })
      return new Response(JSON.stringify({ decision: 'ALLOW' }), { status: 200 })
    },
  })
  const allowed = await cedar.evaluate({ tenant: 'shop', tool: 'refund', user: 'alice', amount: 10, roles: ['manager'], args: { orderId: 'A1' } })
  assert.equal(allowed.outcome, 'allow')
  assert.equal(allowed.reason, 'CEDAR_ALLOW')
  const cedarBody = JSON.parse(cedarCalls[0].init.body)
  assert.equal(cedarBody.principal.id, 'alice')
  assert.equal(cedarBody.action.id, 'refund')
  assert.equal(cedarBody.resource.id, 'refund')
  assert.equal(cedarBody.context.tenant, 'shop')
  assert.equal(cedarBody.context.amount, 10)

  const cedarDeny = createCedarPolicyAdapter({ url: 'https://cedar.test/authorize', fetch: async () => new Response(JSON.stringify({ decision: 'DENY' }), { status: 200 }) })
  assert.equal((await cedarDeny.evaluate({ tool: 'x' })).outcome, 'deny')
  const cedarApproval = createCedarPolicyAdapter({
    url: 'https://cedar.test/authorize',
    fetch: async () => new Response(JSON.stringify({ outcome: 'require_approval', chain: [{ roles: ['manager'] }] }), { status: 200 }),
  })
  const cedarResult = await cedarApproval.evaluate({ tool: 'x' })
  assert.equal(cedarResult.outcome, 'require_approval')
  assert.deepEqual(cedarResult.chain[0].roles, ['manager'])
  const cedarBad = createCedarPolicyAdapter({ url: 'https://cedar.test/authorize', fetch: async () => new Response(JSON.stringify({ decision: 'MAYBE' }), { status: 200 }) })
  await assert.rejects(cedarBad.evaluate({ tool: 'x' }), { code: 'INVALID_OUTPUT' })
})

test('identity creation, on-behalf-of and bounded delegation never widen roles or cross tenant', () => {
  assert.equal(agentAlice.tenant, 'shop')
  assert.equal(agentAlice.agent, 'agent-alice')
  assert.equal(agentAlice.user, 'alice')
  assert.deepEqual(agentAlice.roles, ['manager'])
  assert.equal(agentAlice.onBehalfOf().user, 'alice')
  assert.equal(onBehalfOf(agentAlice).tenant, 'shop')
  assert.throws(() => createAgentIdentity({ agent: 'a', user: 'u', tenant: 't', delegationChain: ['u', 'a', 'u'] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgentIdentity({ agent: 'a', user: 'u', tenant: 't', delegationChain: [{ user: 'x', tenant: 'other' }] }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgentIdentity({ agent: 'a', user: 'u', tenant: 't', delegatedBy: 'a' }), { code: 'INVALID_INPUT' })
  assert.throws(() => createAgentIdentity({ agent: 'a', user: 'u', tenant: 't', delegationChain: Array.from({ length: 17 }, (_, i) => 'p' + i) }), { code: 'DELEGATION_LIMIT' })

  const delegated = delegate(agentAlice, { agent: 'agent-2' }, { roles: ['manager'] })
  assert.equal(delegated.agent, 'agent-2')
  assert.equal(delegated.user, 'alice')
  assert.deepEqual(delegated.roles, ['manager'])
  assert.equal(delegated.delegatedBy, 'agent-alice')
  assert.deepEqual(delegated.delegationChain, ['alice', 'agent-alice'])
  assert.equal(delegated.onBehalfOf().agent, 'agent-2')
  assert.throws(() => delegate(agentAlice, { agent: 'agent-2' }, { roles: ['admin'] }), { code: 'DENIED' })
  assert.throws(() => delegate(agentAlice, { agent: 'agent-alice' }), { code: 'DENIED' })
  assert.throws(() => delegate(agentAlice, { agent: 'agent-2', user: 'bob' }), { code: 'DENIED' })
  assert.throws(() => delegate(agentAlice, { agent: 'agent-2', tenant: 'other' }), { code: 'DENIED' })
  assert.throws(() => delegate(agentAlice, 'agent-alice'), { code: 'DENIED' })

  const viaPlain = delegate({ tenant: 'shop', user: 'alice', roles: ['manager'] }, 'agent-x', { roles: ['manager'] })
  assert.equal(viaPlain.agent, 'agent-x')
  assert.equal(viaPlain.user, 'alice')
  assert.deepEqual(viaPlain.delegationChain, ['alice'])

  const service = createServiceIdentity({ agent: 'svc-bot', tenant: 'shop', roles: ['service'], permissions: ['read'] })
  assert.equal(service.service, true)
  assert.equal(service.user, 'svc-bot')
  assert.equal(service.onBehalfOf().service, true)
  assert.equal(canApprove(service, { owner: 'alice', roles: ['service'] }), false)
  assert.throws(() => delegate(service, 'agent-2'), { code: 'DENIED' })
  assert.equal(authorize(service, 'lookup', { roles: ['service'], permissions: ['read'] }), true)
  assert.equal(authorize(service, 'lookup', { permissions: ['write'] }), false)
})

test('RBAC/ABAC authorization and approval authority enforce owner/role/tenant/distinctness', () => {
  assert.equal(authorize(manager, 'refund', { roles: ['manager'] }), true)
  assert.equal(authorize(manager, 'refund', { roles: ['finance'] }), false)
  assert.equal(authorize(manager, 'refund', { roles: { all: ['manager', 'finance'] } }), false)
  assert.equal(authorize(manager, 'refund', { roles: ['manager'], tenant: 'shop' }), true)
  assert.equal(authorize(manager, 'refund', { roles: ['manager'], tenant: 'other' }), false)
  assert.equal(authorize(manager, 'refund', { tools: ['refund*'] }), true)
  assert.equal(authorize(manager, 'refund', { tools: ['purchase*'] }), false)
  assert.equal(authorize(manager, 'refund', { attributes: { department: 'finance' } }), false)
  const financeAgent = createAgentIdentity({
    agent: 'agent-fin', user: 'fin', tenant: 'shop', roles: ['finance'], permissions: ['refund:approve'],
    claims: { scope: 'read write', department: 'finance' }, attributes: { region: 'cn' },
  })
  assert.equal(authorize(financeAgent, 'refund', { permissions: ['refund:approve'], attributes: { department: 'finance', 'region': { in: ['cn', 'us'] } } }), true)
  assert.equal(authorize(financeAgent, 'refund', { permissions: ['refund:write'] }), false)
  assert.equal(authorize(financeAgent, 'refund', { attributes: { department: 'ops' } }), false)
  assert.equal(authorize(financeAgent, 'refund', { attributes: (principal, tool) => principal.user === 'fin' && tool === 'refund' }), true)
  assert.equal(authorize(agentAlice, 'refund', { roles: ['manager'], attributes: { user: 'alice' } }), true)
  assert.equal(authorize({ tenant: 'shop', user: 'plain', roles: ['manager'] }, 'refund', { roles: ['manager'] }), true)

  // owner and agent-on-behalf-of self-approval are blocked; another manager can approve
  assert.equal(canApprove(agentAlice, { owner, roles: ['manager'] }), false)
  assert.equal(canApprove(agentAlice, { owner: { user: owner, tenant: 'shop' }, roles: ['manager'] }), false)
  assert.equal(canApprove(manager, { owner, roles: ['manager'] }), true)
  assert.equal(canApprove(manager, { owner, roles: ['finance'] }), false)
  assert.equal(canApprove(manager, { owner, reviewers: ['alice'] }), false)
  assert.equal(canApprove(manager, { owner, reviewers: ['manager'] }), true)
  assert.equal(canApprove(manager, { owner, tenant: 'other', roles: ['manager'] }), false)
  assert.equal(canApprove(manager, { owner: { user: owner, tenant: 'other' }, roles: ['manager'] }), false)
  assert.equal(canApprove(manager, { owner: 'agent-manager', roles: ['manager'] }), false)
  assert.equal(canApprove(agentAlice, { owner: 'bob', roles: ['manager'] }), true)

  // distinct reviewers (dual control): same principal is blocked once recorded
  assert.equal(canApprove(manager, { owner, requiredCount: 2, roles: ['manager'], approvedBy: [] }), true)
  assert.equal(canApprove(manager, { owner, requiredCount: 2, roles: ['manager'], approvedBy: ['manager'] }), false)
  assert.equal(canApprove(buyer, { owner, requiredCount: 2, roles: ['manager', 'buyer'], approvedBy: ['manager'] }), true)
  assert.equal(canApprove(finance, { owner, requiredCount: 2, roles: ['manager'], approvedBy: [{ user: 'manager', agent: 'agent-manager' }] }), false)

  // chain levels: buyer level then finance level, with global distinctness
  const chain = [{ roles: ['buyer'] }, { roles: ['finance'] }]
  assert.equal(canApprove(buyer, { owner, chain, level: 1, approvedBy: [] }), true)
  assert.equal(canApprove(finance, { owner, chain, level: 1, approvedBy: [] }), false)
  assert.equal(canApprove(finance, { owner, chain, level: 2, approvedBy: ['buyer'] }), true)
  assert.equal(canApprove(buyer, { owner, chain, level: 2, approvedBy: ['buyer'] }), false)
  assert.equal(canApprove(buyer, { owner, chain: [{ roles: ['buyer'] }, { roles: ['finance'] }], approvedBy: ['buyer'] }), false)
  assert.equal(canApprove(buyer, { owner, chain, level: 3 }), false)

  // the human behind a delegated agent is the same reviewer
  assert.equal(canApprove(agentAlice, { owner: 'bob', roles: ['manager'], approvedBy: ['alice'] }), false)
  assert.equal(canApprove(manager, { owner: 'bob', roles: ['manager'], approvedBy: ['agent-manager'] }), false)
})

test('OIDC/SCIM structural mapping is offline and strips token fields', () => {
  const oidc = fromOidcClaims({
    sub: 'alice', tenant: 'shop', roles: ['manager'], groups: ['ops'], scope: 'read write',
    access_token: 'secret-token', refresh_token: 'secret-refresh', department: 'finance',
  })
  assert.equal(oidc.tenant, 'shop')
  assert.equal(oidc.user, 'alice')
  assert.equal(oidc.agent, 'alice')
  assert.deepEqual(oidc.roles, ['manager', 'ops'])
  assert.deepEqual(oidc.permissions, ['read', 'write'])
  assert.equal(oidc.claims.access_token, undefined)
  assert.equal(oidc.claims.refresh_token, undefined)
  assert.equal(oidc.claims.sub, 'alice')
  assert.equal(authorize(oidc, 'refund', { permissions: ['write'], attributes: { department: 'finance' } }), true)
  assert.equal(canApprove(oidc, { owner: 'bob', roles: ['manager'] }), true)
  assert.equal(canApprove(oidc, { owner: 'alice', roles: ['manager'] }), false)
  assert.equal(fromOidcClaims({ sub: 'bob', tenant: 'shop', realm_access: { roles: ['finance'] } }).roles[0], 'finance')
  assert.throws(() => fromOidcClaims({ sub: 'x', access_token: 'secret' }), { code: 'INVALID_INPUT' })

  const scim = fromScimUser({
    id: 'u1', userName: 'alice', tenant: 'shop', active: true,
    emails: [{ value: 'alice@example.test', primary: true }],
    roles: [{ value: 'manager' }], groups: [{ display: 'ops' }],
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { department: 'finance', organization: 'shop' },
  })
  assert.equal(scim.tenant, 'shop')
  assert.equal(scim.user, 'alice')
  assert.deepEqual(scim.roles, ['manager', 'ops'])
  assert.equal(scim.attributes.department, 'finance')
  assert.equal(authorize(scim, 'refund', { attributes: { department: 'finance' } }), true)
  assert.equal(canApprove(scim, { owner: 'bob', roles: ['manager'] }), true)
  assert.equal(canApprove(scim, { owner: 'alice', roles: ['manager'] }), false)
  assert.throws(() => fromScimUser({ id: 'u1', userName: 'alice', tenant: 'shop', active: false }), { code: 'DENIED' })
  assert.throws(() => fromScimUser({ id: 'u1', userName: 'alice' }), { code: 'INVALID_INPUT' })
})
