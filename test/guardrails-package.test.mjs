import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  GUARDRAIL_ERROR_CODES,
  GuardrailError,
  createFileReceiptStore,
  createMemoryReceiptStore,
  createWriteGuardrail,
  defaultIdempotencyKey,
  identity,
  isGuardrailErrorCode,
  summarizeArgs,
} from '../guardrails/dist/index.js'
import {
  classifyMcpTool,
  createMcpApprovalProxy,
  summarizeArgs as mcpSummarizeArgs,
} from '../guardrails/dist/mcp.js'
import { guardrailToVercelTool } from '../guardrails/dist/adapters/vercel-ai-sdk.js'
import { guardrailToMastraTool, mastraSuspendFromResult } from '../guardrails/dist/adapters/mastra.js'
import {
  guardrailToLangGraphNode,
  guardrailToLangGraphTool,
  langGraphInterruptFromResult,
} from '../guardrails/dist/adapters/langgraph.js'
import { createDifyApprovalClient, createDifyGuardrail } from '../guardrails/dist/adapters/dify.js'

const run = promisify(execFile)
const packageRoot = resolve('guardrails')
const fixture = fileURLToPath(new URL('../guardrails/test/fixtures/fake-mcp-server.mjs', import.meta.url))
const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }
const otherOwner = { tenant: 'other', user: 'lin' }
const otherManager = { tenant: 'other', user: 'manager' }

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GuardrailError, 'expected GuardrailError, got ' + String(error))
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

function createOrdersKernel(options = {}) {
  const state = { writes: [], reads: [] }
  const tools = [
    {
      name: 'orders.lookup',
      description: 'Read an order',
      readOnly: true,
      authorize: (principal, input) => ['lin', 'manager'].includes(principal.user) && typeof input.id === 'string',
      execute: async (input) => {
        state.reads.push(input)
        if (typeof input.size === 'number') return 'x'.repeat(input.size)
        return JSON.stringify({ id: input.id, state: 'delivered' })
      },
    },
    {
      name: 'orders.refund',
      description: 'Refund an order',
      destructive: true,
      authorize: (principal) => ['lin', 'manager'].includes(principal.user),
      approval: {
        idempotencyKey: (input) => input.idempotencyKey ?? (input.orderId ? 'order:' + input.orderId : undefined),
        reviewer: (principal) => principal.tenant === 'shop' && principal.user === 'manager',
      },
      reconcile: async (context) => {
        const hit = state.writes.find((write) => write.tool === 'orders.refund' && write.orderId === context.input.orderId)
        return hit
          ? { status: 'completed', output: JSON.stringify({ reference: 'R-' + context.input.orderId, orderId: context.input.orderId }) }
          : null
      },
      execute: async (input) => {
        if (input.simulate === 'known-failure') throw new GuardrailError('TOOL_FAILED', undefined, { knownFailure: true })
        state.writes.push({ tool: 'orders.refund', orderId: input.orderId, idempotencyKey: input.idempotencyKey })
        if (input.simulate === 'lost-reply') throw new GuardrailError('TOOL_FAILED')
        if (input.simulate === 'oversize') return 'x'.repeat(100_000)
        return JSON.stringify({ reference: 'R-' + input.orderId, orderId: input.orderId })
      },
    },
    {
      name: 'orders.auto',
      description: 'Auto-approved write',
      authorize: (principal) => principal.tenant === 'shop' && principal.user === 'lin',
      approval: {
        required: () => false,
        idempotencyKey: (input) => input.idempotencyKey,
      },
      execute: async (input) => {
        state.writes.push({ tool: 'orders.auto', orderId: input.orderId, idempotencyKey: input.idempotencyKey })
        return JSON.stringify({ reference: 'A-' + input.orderId })
      },
    },
    {
      name: 'orders.bad-predicate',
      authorize: () => true,
      approval: {
        required: () => 'yes',
        idempotencyKey: () => 'bad-predicate',
      },
      execute: async () => 'never',
    },
  ]
  return { guardrail: createWriteGuardrail({ tools, tenant: 'shop', ...options }), state }
}

async function startProxy(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'guardrail-pkg-'))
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

const writeArgs = (orderId, extra = {}) => ({ orderId, idempotencyKey: 'refund-' + orderId, amount: 10, ...extra })

// ---------------------------------------------------------------------------
// Package surface, standalone imports and error contract
// ---------------------------------------------------------------------------

test('guardrails package manifest, exports and built payload are standalone', async () => {
  const pkg = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@yuhangwu97/dsh-app-guardrails')
  assert.equal(pkg.version, '0.15.0-dev.1')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.engines.node, '>=22')
  assert.equal(pkg.repository.directory, 'guardrails')
  assert.deepEqual(pkg.publishConfig, {
    access: 'public',
    tag: 'latest',
    registry: 'https://registry.npmjs.org/',
  })
  assert.deepEqual(Object.keys(pkg.exports), ['.', './http', './conformance', './mcp', './adapters/*', './package.json'])
  assert.deepEqual(pkg.dependencies, { '@modelcontextprotocol/client': '2.2.0' })
  assert.equal(pkg.dependencies['@yuhangwu97/dsh-app-sdk'], undefined)
  assert.equal(pkg.dependencies['@deepseek-ai/dsh'], undefined)
  assert.equal(pkg.dependencies.zod, undefined)
  assert.deepEqual(Object.keys(pkg.peerDependencies ?? {}).sort(), ['@langchain/langgraph', '@mastra/core', 'ai'])
  for (const peer of Object.values(pkg.peerDependenciesMeta ?? {})) assert.equal(peer.optional, true)
  assert.deepEqual(pkg.files, ['dist', 'README.md', 'LICENSE', 'openapi.json'])
  for (const target of [
    'dist/index.js', 'dist/index.d.ts', 'dist/mcp.js', 'dist/mcp.d.ts',
    'dist/http.js', 'dist/http.d.ts', 'dist/conformance.js', 'dist/conformance.d.ts',
    'dist/adapters/vercel-ai-sdk.js', 'dist/adapters/vercel-ai-sdk.d.ts',
    'dist/adapters/mastra.js', 'dist/adapters/mastra.d.ts',
    'dist/adapters/langgraph.js', 'dist/adapters/langgraph.d.ts',
    'dist/adapters/dify.js', 'dist/adapters/dify.d.ts',
  ]) {
    const info = await stat(join(packageRoot, target))
    assert.equal(info.isFile(), true, target)
  }
  // Root entry is self-contained: no SDK/DSH/MCP/framework imports. Adapters import no framework packages.
  const rootJs = await readFile(join(packageRoot, 'dist/index.js'), 'utf8')
  assert.doesNotMatch(rootJs, /@yuhangwu97\/dsh-app-sdk|@deepseek-ai\/dsh|@modelcontextprotocol\/client/)
  for (const adapter of ['vercel-ai-sdk', 'mastra', 'langgraph', 'dify']) {
    const js = await readFile(join(packageRoot, `dist/adapters/${adapter}.js`), 'utf8')
    assert.doesNotMatch(js, /from ['"](?:ai|@mastra\/core|@langchain\/langgraph)['"]/, adapter)
    assert.doesNotMatch(js, /@yuhangwu97\/dsh-app-sdk|@deepseek-ai\/dsh/, adapter)
  }
  const mcpJs = await readFile(join(packageRoot, 'dist/mcp.js'), 'utf8')
  assert.match(mcpJs, /@modelcontextprotocol\/client/)
  assert.doesNotMatch(mcpJs, /@yuhangwu97\/dsh-app-sdk|@deepseek-ai\/dsh/)

  // npm pack --dry-run payload contains dist + README + LICENSE + package.json only.
  const packed = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: packageRoot,
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  })
  const report = JSON.parse(packed.stdout.slice(packed.stdout.indexOf('['), packed.stdout.lastIndexOf(']') + 1))[0]
  const files = report.files.map((entry) => entry.path)
  for (const required of ['package.json', 'README.md', 'LICENSE', 'openapi.json', 'dist/index.js', 'dist/mcp.js', 'dist/http.js', 'dist/conformance.js', 'dist/adapters/dify.js'])
    assert.ok(files.includes(required), `pack payload missing ${required}`)
  assert.equal(files.some((file) => file.startsWith('src/') || file.startsWith('test/')), false, 'tests/sources not packed')
  assert.equal(files.some((file) => file.endsWith('.tmp')), false)
})

test('error contract mirrors the 26 SDK code names and adds no 27th code', () => {
  assert.equal(GUARDRAIL_ERROR_CODES.length, 26)
  assert.deepEqual([...GUARDRAIL_ERROR_CODES].sort(), [...GUARDRAIL_ERROR_CODES])
  assert.equal(GUARDRAIL_ERROR_CODES.includes('CAPABILITY_UNAVAILABLE'), false)
  for (const code of ['DENIED', 'NOT_CONFIGURED', 'INVALID_INPUT', 'INVALID_OUTPUT', 'TOOL_FAILED', 'ABORTED', 'TENANT_BUSY', 'RUNTIME_FAILED'])
    assert.ok(GUARDRAIL_ERROR_CODES.includes(code), code)
  for (const code of GUARDRAIL_ERROR_CODES) assert.equal(isGuardrailErrorCode(code), true)
  assert.equal(isGuardrailErrorCode('CAPABILITY_UNAVAILABLE'), false)
  const error = new GuardrailError('TOOL_FAILED', 'lost reply')
  assert.equal(error.name, 'GuardrailError')
  assert.equal(error.code, 'TOOL_FAILED')
  assert.equal(error.status, 502)
  assert.equal(error.retryable, false)
  assert.equal(error.knownFailure, false)
  assert.equal(error.message, 'TOOL_FAILED · lost reply')
  assert.equal(new GuardrailError('DENIED').status, 403)
  assert.equal(new GuardrailError('NOT_CONFIGURED').status, 503)
  assert.equal(new GuardrailError('TOOL_FAILED', undefined, { knownFailure: true }).knownFailure, true)
  assert.throws(() => identity({ tenant: 'shop', user: ' ' }), (e) => e.code === 'DENIED')
  assert.deepEqual(identity({ tenant: 'shop', user: 'lin' }), { tenant: 'shop', user: 'lin' })
  assert.equal(mcpSummarizeArgs({ orderId: 'A41', token: 'secret-token' }), 'orderId=A41, token=[redacted]')
  assert.equal(summarizeArgs({ orderId: 'A1' }), 'orderId=A1')
  assert.equal(defaultIdempotencyKey('t', { orderId: 'A1' }), 'order:A1')
  assert.equal(defaultIdempotencyKey('t', { idempotencyKey: 'k1' }), 'k1')
})

// ---------------------------------------------------------------------------
// Kernel: authorize -> approve -> execute -> reconcile -> receipt/audit
// ---------------------------------------------------------------------------

test('kernel reads, authorization, tenant isolation, unknown tools and bad input fail closed with clean audits', async () => {
  const { guardrail, state } = createOrdersKernel()
  const read = await guardrail.call(owner, 'orders.lookup', { id: 'A41' })
  assert.equal(read.status, 'completed')
  assert.equal(read.readOnly, true)
  assert.deepEqual(JSON.parse(read.output), { id: 'A41', state: 'delivered' })
  assert.equal(state.writes.length, 0)

  await rejectsWith(guardrail.call({ tenant: 'shop', user: 'zoe' }, 'orders.lookup', { id: 'A41' }), 'DENIED')
  await rejectsWith(guardrail.call(otherOwner, 'orders.lookup', { id: 'A41' }), 'DENIED')
  await rejectsWith(guardrail.call(owner, 'orders.missing', {}), 'NOT_FOUND')
  await rejectsWith(guardrail.call(owner, 'orders.lookup', null), 'INVALID_INPUT')
  await rejectsWith(guardrail.call(owner, 'orders.refund', { amount: 1 }), 'INVALID_INPUT')
  assert.equal(state.writes.length, 0)

  const auditText = JSON.stringify(guardrail.auditEvents())
  assert.equal(auditText.includes('A41'), false)
  assert.equal(auditText.includes('delivered'), false)
  assert.equal(auditText.includes('"args"'), false)
  const audit = guardrail.auditEvents()
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'DENIED'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'NOT_FOUND'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'INVALID_INPUT'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.readOnly === true && event.status === 'completed'))

  const pending = await guardrail.call(owner, 'orders.refund', writeArgs('A41'))
  assert.equal(pending.status, 'pending_approval')
  await rejectsWith(guardrail.decide(otherManager, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(guardrail.reconcile(otherOwner, pending.requestId), 'DENIED')
  assert.equal(state.writes.length, 0)
  assert.equal(guardrail.approvals().find((row) => row.requestId === pending.requestId).status, 'pending')
})

test('kernel write flow: owner cannot self-approve, reject never executes, approve executes exactly once', async () => {
  const { guardrail, state } = createOrdersKernel()
  const secret = 'super-secret-token'
  const args = writeArgs('A42', { note: 'Refund A42', token: secret })
  const pending = await guardrail.call(owner, 'orders.refund', args)
  assert.equal(pending.status, 'pending_approval')
  assert.equal(typeof pending.requestId, 'string')
  assert.match(pending.approval.summary, /orders\.refund/)
  assert.match(pending.approval.summary, /orderId=A42/)
  assert.match(pending.approval.summary, /token=\[redacted\]/)
  assert.doesNotMatch(pending.approval.summary, /super-secret-token/)
  assert.equal(state.writes.length, 0)
  assert.equal(pending.approval.status, 'pending')

  await rejectsWith(guardrail.decide(owner, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(guardrail.decide(otherManager, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(guardrail.decide({ tenant: 'shop', user: 'zoe' }, pending.requestId, 'approve'), 'DENIED')
  assert.equal(state.writes.length, 0)

  const rejected = await guardrail.decide(manager, pending.requestId, 'reject')
  assert.deepEqual(rejected, { status: 'rejected', requestId: pending.requestId, tool: 'orders.refund' })
  assert.equal(state.writes.length, 0)
  await rejectsWith(guardrail.decide(manager, pending.requestId, 'approve'), 'DENIED')
  assert.equal((await guardrail.call(owner, 'orders.refund', args)).status, 'rejected')
  assert.equal(state.writes.length, 0)

  const second = await guardrail.call(owner, 'orders.refund', writeArgs('A43'))
  const approved = await guardrail.decide(manager, second.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  assert.equal(approved.receipt.status, 'completed')
  assert.equal(approved.receipt.revision, 2)
  assert.equal(approved.receipt.tenant, 'shop')
  assert.equal(approved.receipt.user, 'lin')
  assert.equal(approved.receipt.tool, 'orders.refund')
  assert.deepEqual(JSON.parse(approved.output), { reference: 'R-A43', orderId: 'A43' })
  assert.equal(state.writes.length, 1)

  const replay = await guardrail.call(owner, 'orders.refund', writeArgs('A43'))
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.deepEqual(replay.receipt, approved.receipt)
  assert.equal(state.writes.length, 1)
  const replayDecision = await guardrail.decide(manager, second.requestId, 'approve')
  assert.equal(replayDecision.status, 'completed')
  assert.equal(replayDecision.idempotent, true)
  assert.equal(state.writes.length, 1)
  await rejectsWith(guardrail.decide(manager, second.requestId, 'reject'), 'DENIED')
  assert.equal(state.writes.length, 1)

  const audit = guardrail.auditEvents()
  const text = JSON.stringify(audit)
  for (const forbidden of [secret, 'A42', 'A43', 'Refund A42', 'Refund A43', '"args"', 'R-A43'])
    assert.equal(text.includes(forbidden), false, `audit must not contain ${forbidden}`)
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'approved'))
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'rejected'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.replayed === true))
  assert.equal(JSON.stringify(guardrail.approvals()).includes(secret), false)
  const allowed = new Set(['type', 'at', 'tenant', 'user', 'tool', 'requestId', 'key', 'decision', 'status', 'code', 'readOnly', 'replayed'])
  for (const event of audit) assert.deepEqual(Object.keys(event).filter((key) => !allowed.has(key)), [])
})

test('kernel lost reply stays unknown, reconciles through the host and never resubmits', async (t) => {
  const { guardrail, state } = createOrdersKernel()
  const args = writeArgs('A43', { amount: 30, simulate: 'lost-reply' })
  const pending = await guardrail.call(owner, 'orders.refund', args)
  const unknown = await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.error, 'TOOL_FAILED')
  assert.equal(unknown.needsReconcile, true)
  assert.equal(unknown.receipt.status, 'pending')
  assert.equal(unknown.receipt.revision, 1)
  assert.equal(state.writes.length, 1)

  const retry = await guardrail.call(owner, 'orders.refund', args)
  assert.equal(retry.status, 'pending')
  assert.equal(retry.needsReconcile, true)
  const again = await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(again.status, 'pending')
  assert.equal(again.needsReconcile, true)
  assert.equal(state.writes.length, 1)

  const reconciled = await guardrail.reconcile(owner, pending.requestId)
  assert.equal(reconciled.status, 'completed')
  assert.equal(reconciled.receipt.status, 'completed')
  assert.equal(reconciled.receipt.revision, 2)
  assert.deepEqual(JSON.parse(reconciled.output), { reference: 'R-A43', orderId: 'A43' })
  assert.equal(state.writes.length, 1)
  const replay = await guardrail.call(owner, 'orders.refund', args)
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.deepEqual(replay.receipt, reconciled.receipt)
  assert.equal(state.writes.length, 1)
  const audit = guardrail.auditEvents()
  assert.ok(audit.some((event) => event.type === 'reconcile' && event.status === 'completed'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.status === 'pending' && event.code === 'TOOL_FAILED'))
  assert.equal(JSON.stringify(audit).includes('A43'), false)
  // Default reconcile (no callback) keeps an unknown outcome pending.
  let lostCalls = 0
  const noReconcile = createWriteGuardrail({
    tools: [{
      name: 'orders.lost',
      destructive: true,
      authorize: () => true,
      approval: { idempotencyKey: (input) => input.idempotencyKey },
      execute: async () => {
        lostCalls++
        throw new GuardrailError('TOOL_FAILED')
      },
    }],
  })
  const pending2 = await noReconcile.call(owner, 'orders.lost', { idempotencyKey: 'lost-1' })
  const unknown2 = await noReconcile.decide(manager, pending2.requestId, 'approve')
  assert.equal(unknown2.status, 'unknown')
  assert.equal((await noReconcile.reconcile(owner, pending2.requestId)).status, 'pending')
  assert.equal(lostCalls, 1)
})

test('kernel known failure records a failed receipt; oversize output stays pending and throws INVALID_OUTPUT', async () => {
  const { guardrail, state } = createOrdersKernel()
  const failedPending = await guardrail.call(owner, 'orders.refund', writeArgs('K1', { simulate: 'known-failure' }))
  const failed = await guardrail.decide(manager, failedPending.requestId, 'approve')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'TOOL_FAILED')
  assert.equal(failed.receipt.status, 'failed')
  assert.equal(failed.receipt.revision, 2)
  assert.equal(state.writes.length, 0)
  const failedReplay = await guardrail.call(owner, 'orders.refund', writeArgs('K1', { simulate: 'known-failure' }))
  assert.equal(failedReplay.status, 'failed')
  assert.equal(failedReplay.idempotent, true)
  assert.equal(state.writes.length, 0)

  const oversizePending = await guardrail.call(owner, 'orders.refund', writeArgs('O1', { simulate: 'oversize' }))
  await rejectsWith(guardrail.decide(manager, oversizePending.requestId, 'approve'), 'INVALID_OUTPUT')
  assert.equal(state.writes.length, 1, 'the write was dispatched before the output bound failed')
  assert.equal((await guardrail.call(owner, 'orders.refund', writeArgs('O1', { simulate: 'oversize' }))).status, 'pending')
  assert.equal((await guardrail.reconcile(owner, oversizePending.requestId)).status, 'completed')
  assert.equal(state.writes.length, 1)
})

test('kernel output bounds apply to reads; approval predicate false executes directly once; bad predicate fails closed', async () => {
  const { guardrail, state } = createOrdersKernel({ maxOutputBytes: 1024 })
  const small = await guardrail.call(owner, 'orders.lookup', { id: 'A1', size: 512 })
  assert.equal(small.status, 'completed')
  assert.equal(small.output.length, 512)
  await rejectsWith(guardrail.call(owner, 'orders.lookup', { id: 'A1', size: 4096 }), 'INVALID_OUTPUT')
  assert.equal(JSON.stringify(guardrail.auditEvents()).includes('x'.repeat(32)), false)

  const auto = await guardrail.call(owner, 'orders.auto', { orderId: 'D1', idempotencyKey: 'auto-D1' })
  assert.equal(auto.status, 'completed')
  assert.equal(auto.receipt.status, 'completed')
  assert.equal(auto.receipt.revision, 2)
  assert.equal(state.writes.length, 1)
  const autoReplay = await guardrail.call(owner, 'orders.auto', { orderId: 'D1', idempotencyKey: 'auto-D1' })
  assert.equal(autoReplay.status, 'completed')
  assert.equal(autoReplay.idempotent, true)
  assert.equal(state.writes.length, 1)
  assert.equal(guardrail.auditEvents().some((event) => event.type === 'approval' && event.tool === 'orders.auto'), false)

  await rejectsWith(guardrail.call(owner, 'orders.bad-predicate', { x: 1 }), 'INVALID_INPUT')
  assert.equal(state.writes.length, 1)
})

test('kernel receipt stores use CAS, persist file receipts at 0600 and isolate tenants by key', async (t) => {
  const memory = createMemoryReceiptStore()
  assert.equal(await memory.read('k'), null)
  const one = await memory.compareAndSwap('k', null, {
    key: 'k', tool: 't', tenant: 'shop', user: 'lin', status: 'pending', output: null, createdAt: 'x', updatedAt: 'x', revision: 0,
  })
  assert.equal(one.revision, 1)
  const stale = { ...one }
  const two = await memory.compareAndSwap('k', one, { ...one, status: 'completed', output: 'ok' })
  assert.equal(two.revision, 2)
  assert.equal(await memory.compareAndSwap('k', stale, { ...stale, status: 'failed', output: null }), false)
  assert.equal((await memory.read('k')).status, 'completed')
  await rejectsWith(memory.compareAndSwap('bad', null, { ...two, key: 'bad', status: 'bogus' }), 'INVALID_INPUT')

  const dir = await mkdtemp(join(tmpdir(), 'guardrail-store-'))
  t.after(async () => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'receipts.json')
  const store = createFileReceiptStore(file)
  const created = await store.compareAndSwap('k', null, {
    key: 'k', tool: 't', tenant: 'shop', user: 'lin', status: 'pending', output: null, createdAt: 'x', updatedAt: 'x', revision: 0,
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

  // The same business key in two tenants maps to different receipt keys/receipts.
  const sharedStore = createMemoryReceiptStore()
  const shop = createOrdersKernel({ receiptStore: sharedStore })
  const other = createWriteGuardrail({
    tools: [
      {
        name: 'orders.auto',
        readOnly: false,
        authorize: (principal) => principal.tenant === 'other' && principal.user === 'lin',
        approval: { required: () => false, idempotencyKey: (input) => input.idempotencyKey },
        execute: async (input) => JSON.stringify({ reference: 'O-' + input.orderId }),
      },
    ],
    tenant: 'other',
    receiptStore: sharedStore,
  })
  const shopResult = await shop.guardrail.call(owner, 'orders.auto', { orderId: 'S1', idempotencyKey: 'shared-key' })
  const otherResult = await other.call(otherOwner, 'orders.auto', { orderId: 'S1', idempotencyKey: 'shared-key' })
  assert.equal(shopResult.status, 'completed')
  assert.equal(otherResult.status, 'completed')
  assert.notEqual(shopResult.receipt.key, otherResult.receipt.key)
  assert.equal(shopResult.receipt.tenant, 'shop')
  assert.equal(otherResult.receipt.tenant, 'other')
})

test('kernel configuration validation fails closed and audit sinks are best-effort', async () => {
  const baseTool = {
    name: 't',
    authorize: () => true,
    approval: { idempotencyKey: () => 'k' },
    execute: async () => 'ok',
  }
  assert.throws(() => createWriteGuardrail(null), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createWriteGuardrail({ tools: 'bad' }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createWriteGuardrail({ tools: [] , extra: true }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createWriteGuardrail({ tools: [baseTool, { ...baseTool }] }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(
    () => createWriteGuardrail({ tools: [{ name: 'w', authorize: () => true, execute: async () => 'x' }] }),
    (e) => e.code === 'INVALID_INPUT',
  )
  assert.throws(
    () => createWriteGuardrail({ tools: [{ ...baseTool, approval: { idempotencyKey: 'x' } }] }),
    (e) => e.code === 'INVALID_INPUT',
  )
  assert.throws(
    () => createWriteGuardrail({ tools: [{ ...baseTool, approval: { required: false, idempotencyKey: () => 'k' } }] }),
    (e) => e.code === 'INVALID_INPUT',
  )
  assert.throws(() => createWriteGuardrail({ tools: [baseTool], maxOutputBytes: 10 }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createWriteGuardrail({ tools: [baseTool], tenant: '' }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createWriteGuardrail({ tools: [baseTool], receiptStore: {} }), (e) => e.code === 'INVALID_INPUT')
  assert.throws(() => createWriteGuardrail({ tools: [baseTool], audit: 'nope' }), (e) => e.code === 'INVALID_INPUT')

  const seen = []
  const { guardrail } = createOrdersKernel({
    audit: () => {
      seen.push(1)
      throw new Error('audit sink down')
    },
  })
  const read = await guardrail.call(owner, 'orders.lookup', { id: 'A1' })
  assert.equal(read.status, 'completed')
  assert.ok(seen.length > 0)
  assert.ok(guardrail.auditEvents().every((event) => typeof event.at === 'string' && typeof event.type === 'string'))
})

// ---------------------------------------------------------------------------
// MCP approval proxy (package build)
// ---------------------------------------------------------------------------

test('MCP proxy conservatively classifies tools, validates configuration and applies host policy', async (t) => {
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
  await Promise.all(bad.map((options) => rejectsWith(createMcpApprovalProxy(options), 'INVALID_INPUT')))

  const { proxy } = await startProxy(t)
  const tools = Object.fromEntries((await proxy.listTools()).map((tool) => [tool.name, tool]))
  assert.equal(tools['orders.lookup'].classification, 'read')
  assert.equal(tools['orders.write'].classification, 'write')
  assert.equal(tools['orders.unannotated'].classification, 'write')
  assert.equal(tools['orders.unannotated'].annotations, undefined)
  assert.equal(tools['orders.lookup'].annotations.readOnlyHint, true)

  const { proxy: policyProxy } = await startProxy(t, { readTools: ['orders.unannotated'], writeTools: ['orders.lookup'] })
  const policyTools = Object.fromEntries((await policyProxy.listTools()).map((tool) => [tool.name, tool]))
  assert.equal(policyTools['orders.unannotated'].classification, 'read')
  assert.equal(policyTools['orders.unannotated'].reason, 'host readTools policy')
  assert.equal(policyTools['orders.lookup'].classification, 'write')
  assert.equal(policyTools['orders.lookup'].reason, 'host writeTools policy')
})

test('MCP proxy reads, authorization, tenant isolation, unknown tools and bad input fail closed with clean audits', async (t) => {
  const { proxy, ledger } = await startProxy(t)
  const read = await proxy.call(owner, 'orders.lookup', { id: 'A41' })
  assert.equal(read.status, 'completed')
  assert.equal(read.readOnly, true)
  assert.deepEqual(JSON.parse(read.output), { id: 'A41', state: 'delivered' })
  assert.equal((await readLedger(ledger)).length, 0)

  await rejectsWith(proxy.call({ tenant: 'shop', user: 'zoe' }, 'orders.lookup', { id: 'A41' }), 'DENIED')
  await rejectsWith(proxy.call({ tenant: 'other', user: 'lin' }, 'orders.lookup', { id: 'A41' }), 'DENIED')
  await rejectsWith(proxy.call(owner, 'orders.missing', {}), 'NOT_FOUND')
  await rejectsWith(proxy.call(owner, 'orders.lookup', null), 'INVALID_INPUT')
  await rejectsWith(proxy.call(owner, 'orders.write', { amount: 1 }), 'INVALID_INPUT')
  assert.equal((await readLedger(ledger)).length, 0)

  const audit = proxy.auditEvents()
  const text = JSON.stringify(audit)
  assert.equal(text.includes('A41'), false)
  assert.equal(text.includes('"args"'), false)
  assert.equal(text.includes('delivered'), false)
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'DENIED'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'NOT_FOUND'))
  assert.ok(audit.some((event) => event.type === 'deny' && event.code === 'INVALID_INPUT'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.readOnly === true && event.status === 'completed'))

  const pending = await proxy.call(owner, 'orders.write', writeArgs('A41'))
  assert.equal(pending.status, 'pending_approval')
  await rejectsWith(proxy.decide(otherManager, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(proxy.reconcile(otherOwner, pending.requestId), 'DENIED')
  assert.equal((await readLedger(ledger)).length, 0)
  assert.equal(proxy.approvals().find((row) => row.requestId === pending.requestId).status, 'pending')
})

test('MCP proxy write approval flow: owner cannot self-approve, reject never executes, approve executes exactly once', async (t) => {
  const { proxy, ledger } = await startProxy(t)
  const secret = 'super-secret-token'
  const args = writeArgs('A42', { note: 'Refund A42', token: secret })
  const pending = await proxy.call(owner, 'orders.write', args)
  assert.equal(pending.status, 'pending_approval')
  assert.match(pending.approval.summary, /orders\.write/)
  assert.match(pending.approval.summary, /orderId=A42/)
  assert.match(pending.approval.summary, /token=\[redacted\]/)
  assert.doesNotMatch(pending.approval.summary, /super-secret-token/)
  assert.equal((await readLedger(ledger)).length, 0)

  await rejectsWith(proxy.decide(owner, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(proxy.decide(otherManager, pending.requestId, 'approve'), 'DENIED')
  const rejected = await proxy.decide(manager, pending.requestId, 'reject')
  assert.deepEqual(rejected, { status: 'rejected', requestId: pending.requestId, tool: 'orders.write' })
  await rejectsWith(proxy.decide(manager, pending.requestId, 'approve'), 'DENIED')
  assert.equal((await proxy.call(owner, 'orders.write', args)).status, 'rejected')
  assert.equal((await readLedger(ledger)).length, 0)

  const second = await proxy.call(owner, 'orders.write', writeArgs('A43', { note: 'Refund A43' }))
  const approved = await proxy.decide(manager, second.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  assert.equal(approved.receipt.status, 'completed')
  assert.equal(approved.receipt.revision, 2)
  assert.deepEqual(JSON.parse(approved.output), { reference: 'R-A43', orderId: 'A43' })
  assert.equal((await readLedger(ledger)).length, 1)
  const replay = await proxy.call(owner, 'orders.write', writeArgs('A43', { note: 'Refund A43' }))
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.deepEqual(replay.receipt, approved.receipt)
  assert.equal((await readLedger(ledger)).length, 1)
  const replayDecision = await proxy.decide(manager, second.requestId, 'approve')
  assert.equal(replayDecision.status, 'completed')
  assert.equal(replayDecision.idempotent, true)
  assert.equal((await readLedger(ledger)).length, 1)

  const audit = proxy.auditEvents()
  const text = JSON.stringify(audit)
  for (const forbidden of [secret, 'A42', 'A43', 'Refund A42', 'Refund A43', '"args"', 'R-A43'])
    assert.equal(text.includes(forbidden), false, `audit must not contain ${forbidden}`)
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'approved'))
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'rejected'))
  assert.ok(audit.some((event) => event.type === 'receipt' && event.replayed === true))
})

test('MCP proxy unknown annotations require approval; lost reply reconciles without resubmit; output is bounded', async (t) => {
  const { proxy, ledger } = await startProxy(t, { maxOutputBytes: 1024 })
  const unknownTool = await proxy.call(owner, 'orders.unannotated', { orderId: 'U1', idempotencyKey: 'unannotated-U1' })
  assert.equal(unknownTool.status, 'pending_approval')
  assert.match(unknownTool.approval.summary, /orders\.unannotated/)
  assert.equal((await readLedger(ledger)).length, 0)
  const unknownDone = await proxy.decide(manager, unknownTool.requestId, 'approve')
  assert.equal(unknownDone.status, 'completed')
  assert.deepEqual(JSON.parse(unknownDone.output), { reference: 'U-U1' })
  assert.equal((await readLedger(ledger)).length, 1)

  const small = await proxy.call(owner, 'orders.dump', { size: 512 })
  assert.equal(small.status, 'completed')
  assert.equal(small.output.length, 512)
  await rejectsWith(proxy.call(owner, 'orders.dump', { size: 4096 }), 'INVALID_OUTPUT')
  assert.equal(JSON.stringify(proxy.auditEvents()).includes('x'.repeat(32)), false)

  const lostArgs = writeArgs('A43', { amount: 30, simulate: 'lost-reply' })
  const pending = await proxy.call(owner, 'orders.write', lostArgs)
  const unknown = await proxy.decide(manager, pending.requestId, 'approve')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.error, 'TOOL_FAILED')
  assert.equal(unknown.needsReconcile, true)
  assert.equal(unknown.receipt.status, 'pending')
  assert.equal((await readLedger(ledger)).length, 2)

  const retry = await proxy.call(owner, 'orders.write', lostArgs)
  assert.equal(retry.status, 'pending')
  assert.equal(retry.needsReconcile, true)
  const again = await proxy.decide(manager, pending.requestId, 'approve')
  assert.equal(again.status, 'pending')
  assert.equal((await readLedger(ledger)).length, 2)

  const reconciled = await proxy.reconcile(owner, pending.requestId)
  assert.equal(reconciled.status, 'completed')
  assert.equal(reconciled.receipt.revision, 2)
  assert.deepEqual(JSON.parse(reconciled.output), { reference: 'R-A43', orderId: 'A43' })
  assert.equal((await readLedger(ledger)).length, 2)
  const replay = await proxy.call(owner, 'orders.write', lostArgs)
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.equal((await readLedger(ledger)).length, 2)
  assert.ok(proxy.auditEvents().some((event) => event.type === 'reconcile' && event.status === 'completed'))
  assert.equal(JSON.stringify(proxy.auditEvents()).includes('A43'), false)

})

// ---------------------------------------------------------------------------
// Structural framework adapters
// ---------------------------------------------------------------------------

test('Vercel AI SDK structural adapter wraps tool shape and returns kernel results', async () => {
  const { guardrail, state } = createOrdersKernel()
  assert.equal(typeof guardrailToVercelTool, 'function')
  const readTool = guardrailToVercelTool(guardrail, 'orders.lookup', {
    description: 'Read order', inputSchema: { type: 'object' }, principal: owner,
  })
  assert.deepEqual(Object.keys(readTool).sort(), ['description', 'execute', 'inputSchema'])
  assert.equal(readTool.description, 'Read order')
  const read = await readTool.execute({ id: 'V1' })
  assert.equal(read.status, 'completed')
  assert.deepEqual(JSON.parse(read.output), { id: 'V1', state: 'delivered' })

  const refund = guardrailToVercelTool(guardrail, 'orders.refund', {
    description: 'Refund', principal: (options) => options?.principal ?? owner,
  })
  const pending = await refund.execute({ orderId: 'V2', idempotencyKey: 'refund-V2', token: 'secret-token' })
  assert.equal(pending.status, 'pending_approval')
  assert.match(pending.approval.summary, /token=\[redacted\]/)
  assert.equal(state.writes.length, 0)
  await rejectsWith(refund.execute({ orderId: 'V2', idempotencyKey: 'refund-V2', token: 'secret-token' }, { principal: { tenant: 'shop', user: 'zoe' } }), 'DENIED')
  await guardrail.decide(manager, pending.requestId, 'approve')
  const done = await refund.execute({ orderId: 'V2', idempotencyKey: 'refund-V2' })
  assert.equal(done.status, 'completed')
  assert.equal(done.idempotent, true)
  assert.equal(state.writes.length, 1)

  const unbound = guardrailToVercelTool(guardrail, 'orders.lookup')
  await rejectsWith(unbound.execute({ id: 'V1' }), 'DENIED')
  await rejectsWith(guardrailToVercelTool(guardrail, 'orders.lookup', { principal: owner }).execute({ id: 'V1' }, { abortSignal: 'not-a-signal' }), 'INVALID_INPUT')
  assert.throws(() => guardrailToVercelTool(guardrail, ''), (e) => e.code === 'INVALID_INPUT')
})

test('Mastra structural adapter wraps tool shape, maps suspend payload and resolves runtime principal', async () => {
  const { guardrail, state } = createOrdersKernel()
  const refund = guardrailToMastraTool(guardrail, 'orders.refund', { description: 'Refund order', inputSchema: { type: 'object' } })
  assert.deepEqual(Object.keys(refund).sort(), ['description', 'execute', 'id', 'inputSchema'])
  assert.equal(refund.id, 'orders.refund')
  const pending = await refund.execute(
    { orderId: 'M1', idempotencyKey: 'refund-M1' },
    { runtimeContext: { principal: owner } },
  )
  assert.equal(pending.status, 'pending_approval')
  const suspended = mastraSuspendFromResult(pending)
  assert.equal(suspended.status, 'suspended')
  assert.equal(suspended.requestId, pending.requestId)
  assert.equal(suspended.tool, 'orders.refund')
  assert.equal(suspended.approval.summary, pending.approval.summary)
  assert.equal(mastraSuspendFromResult({ status: 'completed', tool: 'x', output: 'ok' }), null)
  await guardrail.decide(manager, pending.requestId, 'approve')
  assert.equal(state.writes.length, 1)
  const done = await refund.execute({ orderId: 'M1', idempotencyKey: 'refund-M1' }, { principal: owner })
  assert.equal(done.status, 'completed')
  assert.equal(done.idempotent, true)
  assert.equal(state.writes.length, 1)
  await rejectsWith(refund.execute({ orderId: 'M2', idempotencyKey: 'refund-M2' }), 'DENIED')
})

test('LangGraph structural adapter exposes tool and node functions with interrupt payload mapping', async () => {
  const { guardrail, state } = createOrdersKernel()
  const readTool = guardrailToLangGraphTool(guardrail, 'orders.lookup', { schema: { type: 'object' } })
  assert.deepEqual(Object.keys(readTool).sort(), ['description', 'invoke', 'name', 'schema'])
  assert.equal(readTool.name, 'orders.lookup')
  const read = await readTool.invoke({ id: 'L1' }, { configurable: { principal: owner } })
  assert.equal(read.status, 'completed')
  assert.deepEqual(JSON.parse(read.output), { id: 'L1', state: 'delivered' })

  const node = guardrailToLangGraphNode(guardrail, 'orders.refund')
  const pending = await node(
    { input: { orderId: 'L2', idempotencyKey: 'refund-L2' }, thread: 't1' },
    { configurable: { principal: owner } },
  )
  assert.equal(pending.tool, 'orders.refund')
  assert.equal(pending.thread, 't1')
  assert.equal(pending.guardrail.status, 'pending_approval')
  const payload = langGraphInterruptFromResult(pending.guardrail)
  assert.equal(payload.tool, 'orders.refund')
  assert.equal(payload.requestId, pending.guardrail.requestId)
  assert.equal(langGraphInterruptFromResult(read), null)
  assert.equal(state.writes.length, 0)
  await guardrail.decide(manager, pending.guardrail.requestId, 'approve')
  const done = await node({ toolInput: { orderId: 'L2', idempotencyKey: 'refund-L2' } }, { configurable: { principal: owner } })
  assert.equal(done.guardrail.status, 'completed')
  assert.equal(done.guardrail.idempotent, true)
  assert.equal(state.writes.length, 1)
  await rejectsWith(node({}, { configurable: { principal: owner } }), 'INVALID_INPUT')
  await rejectsWith(node({ input: { id: 'L1' } }), 'DENIED')
})

test('Dify structural adapter uses injectable fetch, keeps apiKey out of audit, and fences writes', async (t) => {
  const ledger = []
  const calls = []
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, init })
    assert.equal(init.headers.authorization, 'Bearer dify-secret-key')
    if (String(url).endsWith('/tools') && init.method === 'GET') {
      return new Response(JSON.stringify({
        tools: [
          { name: 'orders.lookup', description: 'Read order', readOnly: true, inputSchema: { type: 'object' } },
          { name: 'orders.write', description: 'Write order', destructive: true },
          { name: 'orders.unknown', description: 'No hints' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (String(url).endsWith('/tools/call') && init.method === 'POST') {
      const body = JSON.parse(init.body)
      if (body.tool === 'orders.lookup') return new Response(JSON.stringify({ output: JSON.stringify({ id: body.input.id, state: 'delivered' }) }), { status: 200 })
      if (body.tool === 'orders.write') {
        if (body.input.simulate === 'known-failure') return new Response(JSON.stringify({ isError: true }), { status: 200 })
        ledger.push({ tool: body.tool, orderId: body.input.orderId })
        if (body.input.simulate === 'lost-reply') throw new Error('network lost after write')
        return new Response(JSON.stringify({ output: JSON.stringify({ reference: 'D-' + body.input.orderId, orderId: body.input.orderId }) }), { status: 200 })
      }
      return new Response(JSON.stringify({ output: 'unknown' }), { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }
  const client = await createDifyGuardrail({
    baseURL: 'https://dify.invalid/v1/',
    apiKey: 'dify-secret-key',
    fetch: fakeFetch,
    tenant: 'shop',
    authorize: (principal) => ['lin', 'manager'].includes(principal.user),
    reconcile: async (_principal, request) => {
      const hit = ledger.find((entry) => entry.tool === request.tool && entry.orderId === request.args.orderId)
      return hit ? { status: 'completed', output: JSON.stringify({ reference: 'D-' + request.args.orderId, orderId: request.args.orderId }) } : null
    },
  })
  assert.equal(createDifyApprovalClient, createDifyGuardrail)
  assert.equal(calls[0].url, 'https://dify.invalid/v1/tools')

  const tools = Object.fromEntries((await client.listTools()).map((tool) => [tool.name, tool]))
  assert.equal(tools['orders.lookup'].classification, 'read')
  assert.equal(tools['orders.write'].classification, 'write')
  assert.equal(tools['orders.unknown'].classification, 'write')
  assert.match(tools['orders.unknown'].reason, /unknown hints treated as write/)

  const read = await client.call(owner, 'orders.lookup', { id: 'D1' })
  assert.equal(read.status, 'completed')
  assert.deepEqual(JSON.parse(read.output), { id: 'D1', state: 'delivered' })

  const pending = await client.call(owner, 'orders.write', { orderId: 'D2', idempotencyKey: 'refund-D2', token: 'arg-secret-token' })
  assert.equal(pending.status, 'pending_approval')
  assert.match(pending.approval.summary, /token=\[redacted\]/)
  assert.doesNotMatch(pending.approval.summary, /arg-secret-token/)
  assert.equal(ledger.length, 0)
  await rejectsWith(client.decide(owner, pending.requestId, 'approve'), 'DENIED')
  await rejectsWith(client.decide(otherManager, pending.requestId, 'approve'), 'DENIED')
  const approved = await client.decide(manager, pending.requestId, 'approve')
  assert.equal(approved.status, 'completed')
  assert.equal(approved.receipt.revision, 2)
  assert.equal(ledger.length, 1)
  const replay = await client.call(owner, 'orders.write', { orderId: 'D2', idempotencyKey: 'refund-D2' })
  assert.equal(replay.status, 'completed')
  assert.equal(replay.idempotent, true)
  assert.equal(ledger.length, 1)

  const lostArgs = { orderId: 'D3', idempotencyKey: 'refund-D3', simulate: 'lost-reply' }
  const lostPending = await client.call(owner, 'orders.write', lostArgs)
  const unknown = await client.decide(manager, lostPending.requestId, 'approve')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.error, 'TOOL_FAILED')
  assert.equal(unknown.needsReconcile, true)
  assert.equal(ledger.length, 2)
  assert.equal((await client.call(owner, 'orders.write', lostArgs)).status, 'pending')
  const reconciled = await client.reconcile(owner, lostPending.requestId)
  assert.equal(reconciled.status, 'completed')
  assert.deepEqual(JSON.parse(reconciled.output), { reference: 'D-D3', orderId: 'D3' })
  assert.equal(ledger.length, 2)

  const knownPending = await client.call(owner, 'orders.write', { orderId: 'D4', idempotencyKey: 'refund-D4', simulate: 'known-failure' })
  const failed = await client.decide(manager, knownPending.requestId, 'approve')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.receipt.status, 'failed')
  assert.equal(ledger.length, 2)

  const audit = client.auditEvents()
  const auditText = JSON.stringify(audit)
  for (const forbidden of ['dify-secret-key', 'arg-secret-token', 'D2', 'D3', 'refund-D2', '"args"', 'D-D3'])
    assert.equal(auditText.includes(forbidden), false, `audit must not contain ${forbidden}`)
  assert.ok(audit.some((event) => event.type === 'approval' && event.decision === 'approved'))
  assert.ok(audit.some((event) => event.type === 'reconcile' && event.status === 'completed'))

  await rejectsWith(client.call(otherOwner, 'orders.lookup', { id: 'D1' }), 'DENIED')
  await rejectsWith(client.call(owner, 'orders.missing', {}), 'NOT_FOUND')

  // Tool discovery failures fail closed; bad config is rejected before any fetch.
  const failingFetch = async () => new Response('down', { status: 503 })
  await rejectsWith(createDifyGuardrail({ baseURL: 'https://dify.invalid/v1', fetch: failingFetch, authorize: () => true }), 'NOT_CONFIGURED')
  let fetched = false
  const spyFetch = async () => {
    fetched = true
    return new Response('{}', { status: 200 })
  }
  await rejectsWith(createDifyGuardrail({ baseURL: 'https://user:pass@dify.invalid/v1', fetch: spyFetch, authorize: () => true }), 'INVALID_INPUT')
  assert.equal(fetched, false)
  await rejectsWith(createDifyGuardrail({ baseURL: 'https://dify.invalid/v1', fetch: spyFetch, authorize: () => true, fetch2: spyFetch }), 'INVALID_INPUT')
  await client.close()
})
