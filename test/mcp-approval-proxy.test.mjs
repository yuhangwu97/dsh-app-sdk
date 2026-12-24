import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import {
  classifyMcpTool,
  createFileReceiptStore,
  createMcpApprovalProxy,
  createMemoryReceiptStore,
  summarizeArgs,
} from '../examples/guardrails/mcp-approval-proxy.mjs'

const run = promisify(execFile)
const fixture = fileURLToPath(new URL('../examples/guardrails/fixtures/fake-mcp-server.mjs', import.meta.url))
const demoScript = fileURLToPath(new URL('../examples/guardrails/mcp-approval-proxy.mjs', import.meta.url))
const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof AppError, 'expected AppError, got ' + String(error))
    assert.equal(error.code, code)
    return true
  })
}

async function readLedger(file) {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

async function startProxy(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'guardrail-test-'))
  const ledger = join(dir, 'ledger.jsonl')
  const reconcile =
    overrides.reconcile === undefined
      ? async (_principal, request) => {
          const lines = await readLedger(ledger)
          const orderId = request.args.orderId
          const found = lines.find((line) => line.tool === request.tool && line.orderId === orderId)
          return found ? { status: 'completed', output: JSON.stringify({ reference: 'R-' + orderId, orderId }) } : null
        }
      : overrides.reconcile
  const proxy = await createMcpApprovalProxy({
    transport: { command: process.execPath, args: [fixture, '--ledger', ledger] },
    tenant: 'shop',
    authorize: (principal) => ['lin', 'manager'].includes(principal.user),
    reconcile,
    ...overrides,
  })
  t.after(async () => {
    await proxy.close().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })
  return { proxy, dir, ledger }
}

const writeArgs = (orderId, extra = {}) => ({
  orderId,
  idempotencyKey: 'refund-' + orderId,
  amount: 10,
  ...extra,
})

test('conservative MCP classification, argument summary and policy validation are safe by default', () => {
  assert.deepEqual(classifyMcpTool({ name: 'a', annotations: { readOnlyHint: true } }), {
    name: 'a', classification: 'read', reason: 'MCP readOnlyHint',
  })
  assert.equal(classifyMcpTool({ name: 'b', annotations: { destructiveHint: true } }).classification, 'write')
  assert.equal(classifyMcpTool({ name: 'c' }).classification, 'write')
  assert.equal(classifyMcpTool({ name: 'c' }).reason, 'unknown annotations treated as write')
  assert.equal(classifyMcpTool({ name: 'd', annotations: { readOnlyHint: true, destructiveHint: true } }).classification, 'write')
  assert.equal(classifyMcpTool({ name: 'a', annotations: { readOnlyHint: true } }, { writeTools: ['a'] }).classification, 'write')
  assert.equal(classifyMcpTool({ name: 'c' }, { readTools: ['c'] }).classification, 'read')
  assert.throws(() => classifyMcpTool({ name: 'a' }, { readTools: ['a'], writeTools: ['a'] }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => classifyMcpTool({ name: '' }), (e) => e.code === 'INVALID_INPUT')

  const summary = summarizeArgs({ orderId: 'A41', token: 'super-secret-token', nested: { x: 1 }, note: 'Refund A41' })
  assert.match(summary, /orderId=A41/)
  assert.match(summary, /token=\[redacted\]/)
  assert.match(summary, /nested=\[object\]/)
  assert.doesNotMatch(summary, /super-secret-token/)
  assert.equal(summarizeArgs(null), '')
  assert.ok(summarizeArgs({ text: 'x'.repeat(500) }).length <= 300)

  // Invalid configuration fails closed before any MCP connection.
  const bad = [
    {},
    { transport: { url: 'https://example.com/mcp' } },
    { transport: { url: 'https://user:pass@example.com/mcp' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp' }, authorize: () => true, readTools: ['x'], writeTools: ['x'] },
    { transport: { url: 'https://example.com/mcp' }, authorize: () => true, maxOutputBytes: 10 },
    { transport: { url: 'https://example.com/mcp' }, authorize: () => true, timeoutMs: 5 },
    { transport: { command: 'node', url: 'https://example.com/mcp' }, authorize: () => true },
    { transport: { url: 'ftp://example.com/mcp' }, authorize: () => true },
    { transport: { url: 'https://example.com/mcp' }, authorize: () => true, receiptStore: {} },
    { transport: { url: 'https://example.com/mcp' }, authorize: () => true, tenant: '' },
  ]
  return Promise.all(bad.map((options) => rejectsWith(createMcpApprovalProxy(options), 'INVALID_INPUT')))
})

test('listTools classifies annotations conservatively and host policy overrides both ways', async (t) => {
  const { proxy } = await startProxy(t)
  const tools = await proxy.listTools()
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
  assert.equal(byName['orders.lookup'].classification, 'read')
  assert.equal(byName['orders.lookup'].reason, 'MCP readOnlyHint')
  assert.equal(byName['orders.dump'].classification, 'read')
  assert.equal(byName['orders.write'].classification, 'write')
  assert.equal(byName['orders.write'].reason, 'MCP annotations')
  assert.equal(byName['orders.unannotated'].classification, 'write')
  assert.equal(byName['orders.unannotated'].reason, 'unknown annotations treated as write')
  assert.equal(byName['orders.unannotated'].annotations, undefined)
  assert.equal(byName['orders.lookup'].annotations.readOnlyHint, true)

  const { proxy: policyProxy } = await startProxy(t, {
    readTools: ['orders.unannotated'],
    writeTools: ['orders.lookup'],
  })
  const policyTools = Object.fromEntries((await policyProxy.listTools()).map((tool) => [tool.name, tool]))
  assert.equal(policyTools['orders.unannotated'].classification, 'read')
  assert.equal(policyTools['orders.unannotated'].reason, 'host readTools policy')
  assert.equal(policyTools['orders.lookup'].classification, 'write')
  assert.equal(policyTools['orders.lookup'].reason, 'host writeTools policy')
  assert.equal(policyTools['orders.dump'].classification, 'read')
})

test('reads, authorization, tenant isolation, unknown tools and bad input fail closed with clean audits', async (t) => {
  const { proxy, ledger } = await startProxy(t)
  const read = await proxy.call(owner, 'orders.lookup', { id: 'A41' })
  assert.equal(read.status, 'completed')
  assert.equal(read.readOnly, true)
  assert.deepEqual(JSON.parse(read.output), { id: 'A41', state: 'delivered' })
  assert.equal((await readLedger(ledger)).length, 0)

  // Authorization callback deny and tenant mismatch never reach the MCP server.
  await rejectsWith(proxy.call({ tenant: 'shop', user: 'zoe' }, 'orders.lookup', { id: 'A41' }), 'DENIED')
  await rejectsWith(proxy.call({ tenant: 'other', user: 'lin' }, 'orders.lookup', { id: 'A41' }), 'DENIED')
  // Unknown tools and malformed/business-key-less arguments fail closed.
  await rejectsWith(proxy.call(owner, 'orders.missing', {}), 'NOT_FOUND')
  await rejectsWith(proxy.call(owner, 'orders.lookup', null), 'INVALID_INPUT')
  await rejectsWith(proxy.call(owner, 'orders.write', { amount: 1 }), 'INVALID_INPUT')
  assert.equal((await readLedger(ledger)).length, 0)

  const audit = proxy.auditEvents()
  const text = JSON.stringify(audit)
  assert.equal(text.includes('A41'), false, 'audit must not contain argument values')
  assert.equal(text.includes('"args"'), false)
  assert.equal(text.includes('delivered'), false, 'audit must not contain tool output')
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'DENIED'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'NOT_FOUND'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'INVALID_INPUT'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.readOnly === true && event.status === 'completed'))
  assert.ok(audit.every((event) => typeof event.at === 'string' && event.type !== 'args'))

  // A pending write request is tenant-scoped: another tenant cannot approve or reconcile it.
  const pending = await proxy.call(owner, 'orders.write', writeArgs('A41'))
  assert.equal(pending.status, 'pending_approval')
  await rejectsWith(proxy.decide({ tenant: 'other', user: 'manager' }, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(proxy.reconcile({ tenant: 'other', user: 'lin' }, pending.requestId), 'DENIED')
  assert.equal((await readLedger(ledger)).length, 0)
  assert.equal(proxy.approvals().find((row) => row.requestId === pending.requestId).status, 'pending')
})

test('write approval flow: owner cannot self-approve, reject never executes, approve executes exactly once', async (t) => {
  const { proxy, ledger } = await startProxy(t)
  const secret = 'super-secret-token'
  const args = writeArgs('A42', { note: 'Refund A42', token: secret })
  const pending = await proxy.call(owner, 'orders.write', args)
  assert.equal(pending.status, 'pending_approval')
  assert.equal(typeof pending.requestId, 'string')
  assert.match(pending.approval.summary, /orders\.write/)
  assert.match(pending.approval.summary, /orderId=A42/)
  assert.match(pending.approval.summary, /token=\[redacted\]/)
  assert.doesNotMatch(pending.approval.summary, /super-secret-token/)
  assert.equal((await readLedger(ledger)).length, 0, 'requesting approval must not call the write tool')

  // Owner self-approval and a non-shop reviewer are denied; the request stays pending.
  await rejectsWith(proxy.decide(owner, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(proxy.decide({ tenant: 'other', user: 'manager' }, pending.requestId, 'approve'), 'DENIED')
  assert.equal((await readLedger(ledger)).length, 0)
  assert.equal(proxy.approvals().find((row) => row.requestId === pending.requestId).status, 'pending')

  const rejected = await proxy.decide(manager, pending.requestId, 'reject')
  assert.deepEqual(rejected, { status: 'rejected', requestId: pending.requestId, tool: 'orders.write' })
  assert.equal((await readLedger(ledger)).length, 0)
  await rejectsWith(proxy.decide(manager, pending.requestId, 'approve'), 'DENIED')
  assert.equal((await proxy.call(owner, 'orders.write', args)).status, 'rejected')
  assert.equal((await readLedger(ledger)).length, 0)

  const second = await proxy.call(owner, 'orders.write', writeArgs('A43', { note: 'Refund A43' }))
  const approved = await proxy.decide(manager, second.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  assert.equal(approved.requestId, second.requestId)
  assert.equal(approved.receipt.status, 'completed')
  assert.equal(approved.receipt.revision, 2)
  assert.equal(approved.receipt.tenant, 'shop')
  assert.equal(approved.receipt.user, 'lin')
  assert.equal(approved.receipt.tool, 'orders.write')
  assert.deepEqual(JSON.parse(approved.output), { reference: 'R-A43', orderId: 'A43' })
  assert.equal((await readLedger(ledger)).length, 1)

  // Replay/retry of the same business key returns the stored receipt without another MCP call.
  const replay = await proxy.call(owner, 'orders.write', writeArgs('A43', { note: 'Refund A43' }))
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.deepEqual(replay.receipt, approved.receipt)
  assert.equal((await readLedger(ledger)).length, 1)
  const replayDecision = await proxy.decide(manager, second.requestId, 'approve')
  assert.equal(replayDecision.status, 'completed')
  assert.equal(replayDecision.idempotent, true)
  assert.equal((await readLedger(ledger)).length, 1)
  await rejectsWith(proxy.decide(manager, second.requestId, 'reject'), 'DENIED')
  assert.equal((await readLedger(ledger)).length, 1)

  const audit = proxy.auditEvents()
  const text = JSON.stringify(audit)
  for (const forbidden of [secret, 'A42', 'A43', 'Refund A42', 'Refund A43', '"args"', 'R-A43'])
    assert.equal(text.includes(forbidden), false, `audit must not contain ${forbidden}`)
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'approved'))
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'rejected'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.replayed === true))
  assert.ok(proxy.approvals().every((row) => !('args' in row)))
  assert.equal(JSON.stringify(proxy.approvals()).includes(secret), false)
})

test('tools without annotations are writes and require approval before one execution', async (t) => {
  const { proxy, ledger } = await startProxy(t)
  const args = { orderId: 'U1', idempotencyKey: 'unannotated-U1' }
  const pending = await proxy.call(owner, 'orders.unannotated', args)
  assert.equal(pending.status, 'pending_approval')
  assert.match(pending.approval.summary, /orders\.unannotated/)
  assert.equal((await readLedger(ledger)).length, 0)
  const result = await proxy.decide(manager, pending.requestId, 'approve')
  assert.equal(result.status, 'completed')
  assert.equal(result.receipt.status, 'completed')
  assert.deepEqual(JSON.parse(result.output), { reference: 'U-U1' })
  assert.equal((await readLedger(ledger)).length, 1)
  const replay = await proxy.call(owner, 'orders.unannotated', args)
  assert.equal(replay.idempotent, true)
  assert.equal((await readLedger(ledger)).length, 1)
})

test('lost reply stays unknown, is reconciled from the host system and never resubmits', async (t) => {
  const { proxy, ledger } = await startProxy(t)
  const args = writeArgs('A43', { amount: 30, simulate: 'lost-reply' })
  const pending = await proxy.call(owner, 'orders.write', args)
  const unknown = await proxy.decide(manager, pending.requestId, 'approve')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.error, 'TOOL_FAILED')
  assert.equal(unknown.needsReconcile, true)
  assert.equal(unknown.receipt.status, 'pending')
  assert.equal(unknown.receipt.revision, 1)
  assert.equal((await readLedger(ledger)).length, 1, 'the server wrote once before the reply was lost')

  // Replays and repeated approvals do not resubmit while the outcome is pending.
  const retry = await proxy.call(owner, 'orders.write', args)
  assert.equal(retry.status, 'pending')
  assert.equal(retry.needsReconcile, true)
  const again = await proxy.decide(manager, pending.requestId, 'approve')
  assert.equal(again.status, 'pending')
  assert.equal(again.needsReconcile, true)
  assert.equal((await readLedger(ledger)).length, 1)

  // Reconcile reads the receipt store and the host system; no MCP tools/call is made.
  const reconciled = await proxy.reconcile(owner, pending.requestId)
  assert.equal(reconciled.status, 'completed')
  assert.equal(reconciled.receipt.status, 'completed')
  assert.equal(reconciled.receipt.revision, 2)
  assert.deepEqual(JSON.parse(reconciled.output), { reference: 'R-A43', orderId: 'A43' })
  assert.equal((await readLedger(ledger)).length, 1)
  const replay = await proxy.call(owner, 'orders.write', args)
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.deepEqual(replay.receipt, reconciled.receipt)
  assert.equal((await readLedger(ledger)).length, 1)

  const audit = proxy.auditEvents()
  assert.ok(audit.some((event) => event.type === 'reconcile' && event.status === 'completed'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.status === 'pending' && event.code === 'TOOL_FAILED'))
  assert.equal(JSON.stringify(audit).includes('A43'), false)
})

test('output is bounded and oversized/malformed reads fail closed without storing receipts', async (t) => {
  const { proxy, ledger } = await startProxy(t, { maxOutputBytes: 1024 })
  const small = await proxy.call(owner, 'orders.dump', { size: 512 })
  assert.equal(small.status, 'completed')
  assert.equal(small.output.length, 512)
  await rejectsWith(proxy.call(owner, 'orders.dump', { size: 4096 }), 'INVALID_OUTPUT')
  const audit = proxy.auditEvents()
  assert.equal(JSON.stringify(audit).includes('x'.repeat(32)), false)
  assert.equal((await readLedger(ledger)).length, 0)
})

test('receipt stores use CAS revisions, persist file receipts with 0600, and isolate tenants by key', async (t) => {
  const memory = createMemoryReceiptStore()
  assert.equal(await memory.read('k'), null)
  const one = await memory.compareAndSwap('k', null, {
    key: 'k', tool: 't', tenant: 'shop', user: 'lin', status: 'pending', output: null,
  })
  assert.equal(one.revision, 1)
  const stale = { ...one }
  const two = await memory.compareAndSwap('k', one, { ...one, status: 'completed', output: 'ok' })
  assert.equal(two.revision, 2)
  assert.equal(await memory.compareAndSwap('k', stale, { ...stale, status: 'failed', output: null }), false)
  assert.equal((await memory.read('k')).status, 'completed')

  const dir = await mkdtemp(join(tmpdir(), 'guardrail-store-'))
  t.after(async () => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'receipts.json')
  const store = createFileReceiptStore(file)
  assert.equal(await store.read('k'), null)
  const created = await store.compareAndSwap('k', null, {
    key: 'k', tool: 't', tenant: 'shop', user: 'lin', status: 'pending', output: null,
  })
  assert.equal(created.revision, 1)
  const completed = await store.compareAndSwap('k', created, { ...created, status: 'completed', output: 'ok' })
  assert.equal(completed.revision, 2)
  assert.equal(await store.compareAndSwap('k', created, { ...created, status: 'failed', output: null }), false)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const reopened = createFileReceiptStore(file)
  assert.equal((await reopened.read('k')).output, 'ok')
  assert.deepEqual((await readdir(dir)).filter((name) => name.includes('.tmp')), [])
  await writeFile(file, '{"version":1,"receipts":[]}\n')
  await rejectsWith(reopened.read('k'), 'INVALID_OUTPUT')
  assert.throws(() => createFileReceiptStore('relative.json'), (e) => e.code === 'INVALID_INPUT')

  // The same business key in two tenants maps to different receipt keys and receipts.
  const shop = await startProxy(t)
  const other = await startProxy(t, { tenant: 'other' })
  const shopPending = await shop.proxy.call(owner, 'orders.write', writeArgs('A50'))
  const shopResult = await shop.proxy.decide(manager, shopPending.requestId, 'approve')
  const otherPending = await other.proxy.call({ tenant: 'other', user: 'lin' }, 'orders.write', writeArgs('A50'))
  const otherResult = await other.proxy.decide({ tenant: 'other', user: 'manager' }, otherPending.requestId, 'approve')
  assert.equal(shopResult.status, 'completed')
  assert.equal(otherResult.status, 'completed')
  assert.notEqual(shopResult.receipt.key, otherResult.receipt.key)
  assert.equal(shopResult.receipt.tenant, 'shop')
  assert.equal(otherResult.receipt.tenant, 'other')
  assert.equal((await readLedger(shop.ledger)).length, 1)
  assert.equal((await readLedger(other.ledger)).length, 1)
  const isolated = await shop.proxy.call(owner, 'orders.write', writeArgs('A50'))
  assert.equal(isolated.idempotent, true)
  assert.equal(isolated.receipt.tenant, 'shop')
  assert.equal((await readLedger(shop.ledger)).length, 1)
})

test('the offline demo runs a complete read/approval/reject/approve/reconcile flow without leaking secrets', async () => {
  const { stdout, stderr } = await run(process.execPath, [demoScript, '--demo'], {
    cwd: process.cwd(),
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  })
  assert.equal(stderr, '')
  const result = JSON.parse(stdout)
  assert.equal(result.ok, true)
  const steps = Object.fromEntries(result.steps.map((step) => [step.step, step]))
  assert.equal(steps.read.status, 'completed')
  assert.equal(steps['write-requested'].status, 'pending_approval')
  assert.equal(steps['owner-self-approve'].denied, true)
  assert.equal(steps.rejected.status, 'rejected')
  assert.equal(steps.rejected.ledgerWrites, 0)
  assert.equal(steps.approved.status, 'completed')
  assert.equal(steps.approved.ledgerWrites, 1)
  assert.equal(steps['idempotent-replay'].idempotent, true)
  assert.equal(steps['idempotent-replay'].ledgerWrites, 1)
  assert.equal(steps['lost-reply'].status, 'unknown')
  assert.equal(steps['lost-reply'].needsReconcile, true)
  assert.equal(steps.reconcile.status, 'completed')
  assert.equal(steps.reconcile.ledgerWrites, 2)
  assert.equal(result.ledgerWrites, 2)
  assert.equal(result.auditNoArgs, true)
  assert.equal(stdout.includes('super-secret-token'), false)
  assert.equal(Object.values(result.fileReceipt).every((receipt) => receipt.status === 'completed'), true)
})
