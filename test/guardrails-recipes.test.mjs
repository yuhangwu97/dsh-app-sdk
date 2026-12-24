import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  WRITE_RECIPES,
  createMemoryReceiptStore,
  createRecipeTool,
  createRecipeTools,
  createWriteGuardrail,
  getRecipe,
  loadRecipeFile,
  loadRecipes,
  parseRecipe,
  recipeCatalog,
} from '../guardrails/dist/index.js'
import { startMockErp } from '../examples/guardrails/mock-erp.mjs'

const execute = promisify(execFile)
const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const recipeDir = resolve('guardrails/recipes')

function sampleInput(tool, key = 'KEY-1') {
  const args = {}
  for (const field of tool.input) {
    if (field.name === tool.idempotencyKey?.field) args[field.name] = key
    else if (field.required) {
      if (field.type === 'string') args[field.name] = field.name === 'currency' ? 'USD' : 'X1'
      else if (field.type === 'integer' || field.type === 'number') args[field.name] = field.min ?? 1
      else args[field.name] = true
    }
  }
  return args
}

async function json(response) {
  return response.json()
}

test('recipe library validates all contract skeletons and stays in sync with the JSON files', async () => {
  const recipes = loadRecipes()
  assert.equal(recipes.length, 11)
  assert.equal(new Set(recipes.map((recipe) => recipe.id)).size, recipes.length)
  const systems = recipes.map((recipe) => recipe.system).join(' | ')
  for (const name of ['SAP S/4HANA', 'Oracle NetSuite', 'Microsoft Dynamics 365', 'Salesforce', '金蝶', '用友', '钉钉', '企微', '飞书', 'Jira', 'ServiceNow', 'Payment / Refund'])
    assert.equal(systems.includes(name), true, 'missing system ' + name)
  for (const recipe of recipes) {
    assert.equal(recipe.status, 'contract-skeleton')
    assert.equal(recipe.verified, false)
    assert.ok(recipe.notes.length > 0)
    assert.ok(recipe.tools.some((tool) => tool.write))
    assert.ok(recipe.tools.some((tool) => tool.readOnly && !tool.write))
    for (const tool of recipe.tools) {
      assert.equal(tool.write, !tool.readOnly)
      if (tool.write) {
        assert.ok(tool.idempotencyKey)
        assert.ok(tool.receipt)
        assert.ok(tool.input.some((field) => field.name === tool.idempotencyKey.field))
      }
    }
    assert.equal(JSON.stringify(recipe).includes('://'), false, 'recipes must not contain URLs')
    assert.equal(JSON.stringify(recipe).includes('Bearer '), false)
  }
  const files = (await readdir(recipeDir)).filter((name) => name.endsWith('.json')).sort()
  assert.deepEqual(files, recipes.map((recipe) => recipe.id + '.json').sort())
  for (const file of files) {
    const loaded = await loadRecipeFile(join(recipeDir, file))
    const built = recipes.find((recipe) => recipe.id + '.json' === file)
    assert.deepEqual(loaded, built, file + ' drifted from the built-in recipe')
  }
  const catalog = recipeCatalog()
  assert.equal(catalog.length, recipes.length)
  assert.equal(JSON.stringify(catalog).includes('purchase-orders'), false, 'catalog must not expose paths')
  assert.deepEqual(getRecipe('payment-refund'), recipes.find((recipe) => recipe.id === 'payment-refund'))
  assert.throws(() => getRecipe('missing'), { code: 'NOT_FOUND' })
})

test('invalid recipes, files, secrets and unsafe fields fail closed with INVALID_INPUT', async (t) => {
  const sap = structuredClone(getRecipe('sap-s4hana'))
  const cases = [
    { ...sap, verified: true },
    { ...sap, status: 'verified' },
    { ...sap, apiKey: 'secret-value' },
    { ...sap, notes: ['Contact https://vendor.example for access'] },
    { ...sap, notes: ['Bearer abc'] },
    { ...sap, sandbox: { ...sap.sandbox, basePath: '/../escape' } },
    { ...sap, risk: { ...sap.risk, level: 'critical' } },
    { ...sap, approval: { ...sap.approval, mode: 'threshold', thresholds: [] } },
    { ...sap, approval: { ...sap.approval, reviewerRoles: ['Manager'] } },
    { ...sap, tools: [{ ...sap.tools[0], receipt: { ...sap.tools[0].receipt, method: 'POST' } }] },
    { ...sap, tools: [sap.tools[2]] },
    { ...sap, tools: [{ ...sap.tools[2], idempotencyKey: { field: 'purchaseOrderId', description: 'x' } }] },
    { ...sap, tools: [{ ...sap.tools[0], path: '/sap-s4hana/../purchase-orders' }] },
    { ...sap, tools: [{ ...sap.tools[0], input: [...sap.tools[0].input, { name: 'vendorId', type: 'string', required: true, description: 'x' }] }] },
    { ...sap, tools: [{ ...sap.tools[0], idempotencyKey: { field: 'missingKey', description: 'x' } }] },
  ]
  for (const value of cases) {
    assert.throws(() => parseRecipe(value), (error) => error.code === 'INVALID_INPUT')
  }
  // Receipt status maps must be disjoint and known.
  const badMap = structuredClone(sap)
  badMap.tools[0].receipt.statusMap.failed.push('completed')
  assert.throws(() => parseRecipe(badMap), { code: 'INVALID_INPUT' })
  // Read-only tools cannot carry idempotency/receipt contracts.
  const readWithReceipt = structuredClone(sap)
  readWithReceipt.tools[2].receipt = structuredClone(sap.tools[0].receipt)
  assert.throws(() => parseRecipe(readWithReceipt), { code: 'INVALID_INPUT' })

  const dir = await mkdtemp(join(tmpdir(), 'dsh-recipes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(loadRecipeFile(join(dir, 'missing.json')), { code: 'INVALID_INPUT' })
  const badJson = join(dir, 'bad.json')
  await writeFile(badJson, '{ not json')
  await assert.rejects(loadRecipeFile(badJson), { code: 'INVALID_INPUT' })
  const secretJson = join(dir, 'secret.json')
  await writeFile(secretJson, JSON.stringify({ ...sap, token: 'x' }))
  await assert.rejects(loadRecipeFile(secretJson), { code: 'INVALID_INPUT' })
  const huge = join(dir, 'huge.json')
  await writeFile(huge, 'x'.repeat(300 * 1024))
  await assert.rejects(loadRecipeFile(huge), { code: 'INVALID_INPUT' })
})

test('mock ERP implements create/receipt/list/update/approve/cancel with idempotency and lost reply', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  const url = mock.baseURL
  const call = async (method, path, { key, body, headers = {} } = {}) => {
    const response = await fetch(url + path, {
      method,
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(key !== undefined && { 'idempotency-key': key }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
  const create = await call('POST', '/payment-refund/refunds', {
    key: 'RF-1',
    body: { refundId: 'RF-1', orderId: 'O-1', amountCents: 100 },
  })
  assert.equal(create.status, 200)
  assert.equal(create.body.status, 'completed')
  assert.deepEqual(create.body.output, { refundId: 'RF-1', orderId: 'O-1', amountCents: 100 })
  const replay = await call('POST', '/payment-refund/refunds', {
    key: 'RF-1',
    body: { refundId: 'RF-1', orderId: 'O-2', amountCents: 999 },
  })
  assert.equal(replay.status, 200)
  assert.deepEqual(replay.body.output, create.body.output, 'same key must replay the stored receipt')
  const receipt = await call('GET', '/payment-refund/refunds/RF-1')
  assert.equal(receipt.status, 200)
  assert.equal(receipt.body.status, 'completed')
  assert.equal((await call('GET', '/payment-refund/refunds')).body.items.length, 1)

  const update = await call('PATCH', '/salesforce/opportunities/OPP-1', {
    key: 'OPP-1',
    body: { opportunityId: 'OPP-1', stage: 'won', amountCents: 100 },
  })
  assert.equal(update.body.status, 'completed')
  const updateReplay = await call('PATCH', '/salesforce/opportunities/OPP-1', {
    key: 'OPP-1',
    body: { opportunityId: 'OPP-1', stage: 'lost', amountCents: 1 },
  })
  assert.deepEqual(updateReplay.body.output, update.body.output)
  assert.equal((await call('GET', '/salesforce/opportunities/OPP-1')).body.status, 'completed')

  const pending = await call('POST', '/payment-refund/refunds', {
    key: 'RF-P',
    body: { refundId: 'RF-P', orderId: 'O-P', amountCents: 100 },
    headers: { 'x-mock-status': 'pending' },
  })
  assert.equal(pending.body.status, 'pending')
  const approved = await call('POST', '/payment-refund/refunds/RF-P/approve', {
    key: 'RF-P',
    body: { refundId: 'RF-P' },
  })
  assert.equal(approved.body.status, 'approved')
  assert.equal((await call('GET', '/payment-refund/refunds/RF-P')).body.status, 'approved')
  const cancelled = await call('POST', '/payment-refund/refunds/RF-P/cancel', {
    key: 'RF-P',
    body: { refundId: 'RF-P' },
  })
  assert.equal(cancelled.body.status, 'cancelled')
  assert.equal((await call('POST', '/payment-refund/refunds/RF-MISSING/approve', { key: 'RF-MISSING' })).status, 404)

  assert.equal((await call('GET', '/payment-refund/refunds/RF-MISSING')).status, 404)
  assert.equal((await call('POST', '/payment-refund/refunds', { body: { refundId: 'RF-X' } })).status, 400)
  await assert.rejects(
    fetch(url + '/payment-refund/refunds', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'RF-LOST', 'x-mock-lost-reply': '1' },
      body: JSON.stringify({ refundId: 'RF-LOST', orderId: 'O-L', amountCents: 100 }),
    }),
  )
  const lostReceipt = await call('GET', '/payment-refund/refunds/RF-LOST')
  assert.equal(lostReceipt.status, 200)
  assert.equal(lostReceipt.body.status, 'completed')
  assert.equal(lostReceipt.body.output.refundId, 'RF-LOST')
})

test('every recipe write tool executes through the kernel and mock ERP and records a receipt', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  for (const recipe of loadRecipes()) {
    const tools = createRecipeTools(recipe, {
      baseURL: mock.baseURL,
      authorize: (principal) => principal.tenant === 'shop',
    })
    const guardrail = createWriteGuardrail({
      tenant: 'shop',
      receiptStore: createMemoryReceiptStore(),
      tools,
    })
    const write = recipe.tools.find((tool) => tool.write)
    const read = recipe.tools.find((tool) => tool.readOnly)
    const args = sampleInput(write)
    let result = await guardrail.call(owner, write.name, args)
    if (result.status === 'pending_approval') {
      assert.equal(result.approval.tenant, 'shop')
      result = await guardrail.decide(manager, result.requestId, 'approve')
    }
    assert.equal(result.status, 'completed', recipe.id + '/' + write.name)
    assert.deepEqual(result.output, args, recipe.id + ' should return the mock output body')
    const readResult = await guardrail.call(owner, read.name, {})
    assert.equal(readResult.status, 'completed')
    assert.equal(readResult.readOnly, true)
    assert.ok(Array.isArray(readResult.output.items))
  }
})

test('payment thresholds gate approval, isolate reviewers and reject without executing', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  const recipe = getRecipe('payment-refund')
  const tools = createRecipeTools(recipe, {
    baseURL: mock.baseURL,
    authorize: (principal) => principal.tenant === 'shop',
    reviewerRoles: (who) => (who.user === 'manager' ? ['manager'] : []),
  })
  const guardrail = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools,
  })
  const args = { refundId: 'RF-APPROVAL', orderId: 'O-1', amountCents: 20000, currency: 'USD' }
  const pending = await guardrail.call(owner, 'payment.refund.create', args)
  assert.equal(pending.status, 'pending_approval')
  assert.match(pending.approval.summary, /payment\.refund\.create/)
  assert.match(pending.approval.summary, /RF-APPROVAL/)
  assert.equal(pending.approval.summary.includes('USD'), false)
  await assert.rejects(guardrail.decide(owner, pending.requestId, 'approve'), { code: 'DENIED' })
  await assert.rejects(
    guardrail.decide({ tenant: 'other', user: 'manager' }, pending.requestId, 'approve'),
    { code: 'DENIED' },
  )
  const approved = await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  assert.deepEqual(approved.output, args)
  assert.equal([...mock.store.get('/payment-refund/refunds').values()].length, 1)

  const rejected = await guardrail.call(owner, 'payment.refund.create', {
    ...args,
    refundId: 'RF-REJECT',
  })
  assert.equal(rejected.status, 'pending_approval')
  assert.equal((await guardrail.decide(manager, rejected.requestId, 'reject')).status, 'rejected')
  assert.equal([...mock.store.get('/payment-refund/refunds').values()].length, 1)

  // Below the threshold the write executes directly with a business key and receipt.
  const direct = await guardrail.call(owner, 'payment.refund.create', {
    refundId: 'RF-SMALL',
    orderId: 'O-2',
    amountCents: 100,
    currency: 'USD',
  })
  assert.equal(direct.status, 'completed')
  assert.equal(direct.idempotent, undefined)
  assert.deepEqual(direct.output, {
    refundId: 'RF-SMALL',
    orderId: 'O-2',
    amountCents: 100,
    currency: 'USD',
  })
  assert.equal([...mock.store.get('/payment-refund/refunds').values()].length, 2)
})

test('lost replies reconcile from the mock receipt without resubmitting or double-writing', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  const recipe = getRecipe('payment-refund')
  const tools = createRecipeTools(recipe, {
    baseURL: mock.baseURL,
    authorize: (principal) => principal.tenant === 'shop',
    lostReply: true,
  })
  const guardrail = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools,
  })
  // Direct (below threshold) lost reply: unknown/pending, reconcile resolves from the receipt.
  const lost = await guardrail.call(owner, 'payment.refund.create', {
    refundId: 'RF-LOST',
    orderId: 'O-1',
    amountCents: 100,
    currency: 'USD',
  })
  assert.equal(lost.status, 'pending')
  assert.equal(lost.needsReconcile, true)
  assert.equal([...mock.store.get('/payment-refund/refunds').values()].length, 1)
  const resolved = await guardrail.reconcile(manager, lost.requestId)
  assert.equal(resolved.status, 'completed')
  assert.deepEqual(resolved.output, {
    refundId: 'RF-LOST',
    orderId: 'O-1',
    amountCents: 100,
    currency: 'USD',
  })
  assert.equal([...mock.store.get('/payment-refund/refunds').values()].length, 1)
  assert.equal(guardrail.auditEvents().some((event) => event.type === 'reconcile'), true)

  // Approval-gated lost reply: approve executes once; reconcile resolves without a second write.
  const pending = await guardrail.call(owner, 'payment.refund.create', {
    refundId: 'RF-LOST-BIG',
    orderId: 'O-2',
    amountCents: 20000,
    currency: 'USD',
  })
  assert.equal(pending.status, 'pending_approval')
  const unknown = await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.error, 'TOOL_FAILED')
  assert.equal(unknown.needsReconcile, true)
  const records = [...mock.store.get('/payment-refund/refunds').values()]
  assert.equal(records.length, 2)
  assert.equal(records.filter((record) => record.idempotencyKey === 'RF-LOST-BIG').length, 1)
  const settled = await guardrail.reconcile(manager, pending.requestId)
  assert.equal(settled.status, 'completed')
  assert.equal(settled.output.refundId, 'RF-LOST-BIG')
  assert.equal([...mock.store.get('/payment-refund/refunds').values()].length, 2)
})

test('same business key with different args is rejected by the kernel without a second write', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  const recipe = getRecipe('sap-s4hana')
  const tools = createRecipeTools(recipe, {
    baseURL: mock.baseURL,
    authorize: (principal) => principal.tenant === 'shop',
  })
  const guardrail = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools,
  })
  const first = await guardrail.call(owner, 'sap.purchaseOrder.create', {
    purchaseOrderId: 'PO-KEY-1',
    vendorId: 'V-1',
    amountCents: 100,
    currency: 'USD',
  })
  assert.equal(first.status, 'pending_approval')
  const approved = await guardrail.decide(manager, first.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  await assert.rejects(
    guardrail.call(owner, 'sap.purchaseOrder.create', {
      purchaseOrderId: 'PO-KEY-1',
      vendorId: 'V-999',
      amountCents: 999,
      currency: 'EUR',
    }),
    { code: 'INVALID_INPUT' },
  )
  assert.equal([...mock.store.get('/sap-s4hana/purchase-orders').values()].length, 1)
})

test('same args with different business keys are separate writes; tenant and scope isolate keys', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  const recipe = getRecipe('netsuite')
  const tools = createRecipeTools(recipe, {
    baseURL: mock.baseURL,
    authorize: (principal) => principal.tenant === 'shop' || principal.tenant === 'other',
  })
  const guardrail = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools,
  })
  const args = { vendorId: 'V-1', amountCents: 100, currency: 'USD' }
  const first = await guardrail.call(owner, 'netsuite.purchaseOrder.create', {
    ...args,
    purchaseOrderId: 'PO-1',
  })
  const firstApproved =
    first.status === 'pending_approval'
      ? await guardrail.decide(manager, first.requestId, 'approve')
      : first
  assert.equal(firstApproved.status, 'completed')
  const second = await guardrail.call(owner, 'netsuite.purchaseOrder.create', {
    ...args,
    purchaseOrderId: 'PO-2',
  })
  const secondApproved =
    second.status === 'pending_approval'
      ? await guardrail.decide(manager, second.requestId, 'approve')
      : second
  assert.equal(secondApproved.status, 'completed')
  assert.notDeepEqual(secondApproved.output, firstApproved.output)
  assert.equal([...mock.store.get('/netsuite/purchase-orders').values()].length, 2)

  // A different tenant gets a different kernel lease; same recipe and business key.
  const other = createWriteGuardrail({
    tenant: 'other',
    receiptStore: createMemoryReceiptStore(),
    tools: createRecipeTools(recipe, {
      baseURL: mock.baseURL,
      authorize: (principal) => principal.tenant === 'other',
    }),
  })
  const otherOwner = { tenant: 'other', user: 'lin' }
  const otherManager = { tenant: 'other', user: 'manager' }
  const otherResult = await other.call(otherOwner, 'netsuite.purchaseOrder.create', {
    ...args,
    purchaseOrderId: 'PO-1',
  })
  const otherApproved =
    otherResult.status === 'pending_approval'
      ? await other.decide(otherManager, otherResult.requestId, 'approve')
      : otherResult
  assert.equal(otherApproved.status, 'completed')
  // The mock ERP is single-tenant and dedupes by raw Idempotency-Key; the kernel
  // receipt key still includes the tenant, so the shop and other leases differ.
  const shopAuditKey = guardrail.auditEvents().find((event) => event.type === 'execute')?.key
  const otherAuditKey = other.auditEvents().find((event) => event.type === 'execute')?.key
  assert.ok(shopAuditKey)
  assert.ok(otherAuditKey)
  assert.notEqual(shopAuditKey, otherAuditKey)
  assert.equal([...mock.store.get('/netsuite/purchase-orders').values()].length, 2)
  const otherSeparate = await other.call(otherOwner, 'netsuite.purchaseOrder.create', {
    ...args,
    purchaseOrderId: 'PO-OTHER',
  })
  const otherSeparateApproved =
    otherSeparate.status === 'pending_approval'
      ? await other.decide(otherManager, otherSeparate.requestId, 'approve')
      : otherSeparate
  assert.equal(otherSeparateApproved.status, 'completed')
  assert.equal([...mock.store.get('/netsuite/purchase-orders').values()].length, 3)
})

test('invalid arguments, options, SSRF base URLs, headers and keys fail closed before any write', async (t) => {
  const mock = await startMockErp()
  t.after(() => mock.close())
  const recipe = getRecipe('payment-refund')
  const base = {
    baseURL: mock.baseURL,
    authorize: (principal) => principal.tenant === 'shop',
  }
  const guardrail = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools: createRecipeTools(recipe, base),
  })
  const good = { refundId: 'RF-OK', orderId: 'O-1', amountCents: 100, currency: 'USD' }
  for (const args of [
    { ...good, refundId: undefined },
    { ...good, unknown: true },
    { ...good, amountCents: '100' },
    { ...good, refundId: 'bad key' },
  ]) {
    await assert.rejects(guardrail.call(owner, 'payment.refund.create', args), { code: 'INVALID_INPUT' })
  }
  assert.equal((mock.store.get('/payment-refund/refunds') ?? new Map()).size, 0)

  for (const options of [
    { baseURL: 'http://example.com' },
    { baseURL: 'http://user:pass@127.0.0.1:1' },
    { baseURL: 'ftp://127.0.0.1:1' },
    { baseURL: mock.baseURL, headers: { 'idempotency-key': 'override' } },
    { baseURL: mock.baseURL, headers: { 'x-mock-lost-reply': '1' } },
    { baseURL: mock.baseURL, headers: { Authorization: 'bad\r\nvalue' } },
    { baseURL: mock.baseURL, allowRemote: 'yes' },
  ]) {
    assert.throws(() => createRecipeTool(recipe, 'payment.refund.create', options), {
      code: 'INVALID_INPUT',
    })
  }
  // Non-loopback is accepted only with explicit allowRemote opt-in.
  assert.equal(
    typeof createRecipeTool(recipe, 'payment.refund.create', {
      baseURL: 'http://example.com',
      allowRemote: true,
      authorize: (principal) => principal.tenant === 'shop',
    }).execute,
    'function',
  )
  // Without a host authorize predicate the default is fail-closed DENIED.
  const deniedTool = createRecipeTool(recipe, 'payment.refund.create', { baseURL: mock.baseURL })
  const denied = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools: [deniedTool],
  })
  await assert.rejects(denied.call(owner, 'payment.refund.create', good), { code: 'DENIED' })
  assert.equal((mock.store.get('/payment-refund/refunds') ?? new Map()).size, 0)

  // A bad business-key override fails closed with INVALID_INPUT.
  const badKey = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools: createRecipeTools(recipe, {
      ...base,
      idempotencyKey: () => 'bad key',
    }),
  })
  await assert.rejects(badKey.call(owner, 'payment.refund.create', good), { code: 'INVALID_INPUT' })
  assert.equal((mock.store.get('/payment-refund/refunds') ?? new Map()).size, 0)

  // An injectable fetch is used and host secrets in headers are never audited.
  let fetches = 0
  const audit = []
  const injectable = createWriteGuardrail({
    tenant: 'shop',
    audit: (event) => audit.push(event),
    receiptStore: createMemoryReceiptStore(),
    tools: createRecipeTools(recipe, {
      ...base,
      headers: { Authorization: 'Bearer host-secret-token' },
      fetch: async (...args) => {
        fetches++
        return fetch(...args)
      },
    }),
  })
  const read = await injectable.call(owner, 'payment.refund.list', {})
  assert.equal(read.status, 'completed')
  assert.equal(fetches, 1)
  JSON.stringify(audit)
  assert.equal(JSON.stringify(audit).includes('host-secret-token'), false)
  assert.equal(JSON.stringify(audit).includes('authorization'), false)
})

test('mock ERP CLI --demo and --port 0 run offline and exit cleanly', async () => {
  const { stdout } = await execute(process.execPath, ['examples/guardrails/mock-erp.mjs', '--demo'], {
    timeout: 30000,
  })
  const demo = JSON.parse(stdout.trim())
  assert.equal(demo.ok, true)
  assert.equal(demo.demo.created, 'completed')
  assert.equal(demo.demo.receipt, 'completed')
  assert.equal(demo.demo.approved, 'approved')
  assert.equal(demo.demo.listed, 1)

  const child = spawn(process.execPath, ['examples/guardrails/mock-erp.mjs', '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    const line = await new Promise((resolveLine, rejectLine) => {
      let buffer = ''
      const timer = setTimeout(() => rejectLine(new Error('mock ERP did not print its port')), 10000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        buffer += chunk
        if (buffer.includes('\n')) {
          clearTimeout(timer)
          resolveLine(buffer.trim().split('\n')[0])
        }
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        rejectLine(error)
      })
    })
    const started = JSON.parse(line)
    assert.equal(started.ok, true)
    assert.equal(started.port > 0, true)
    assert.equal(started.baseURL.startsWith('http://127.0.0.1:'), true)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolveExit) => child.once('exit', resolveExit))
  }
})
