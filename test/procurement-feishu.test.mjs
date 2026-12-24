import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  BUYER_ONLY_LIMIT_CENTS,
  DEMO_AT,
  DEMO_REQUEST,
  DEMO_SMALL_REQUEST,
  FEISHU_ENV_NAMES,
  ERP_ENV_NAMES,
  approvalNotification,
  createApprovalNotifier,
  createProcurementIdentity,
  demoMode,
  feishuCardPayload,
  feishuNotificationConfig,
  openStorage,
  parseArguments,
  procurementRoutes,
  resolveErp,
  reviewersFor,
  runProcurement,
  startDemoErp,
  storageMode,
  tenantFromEnv,
} from '../examples/templates/procurement-feishu.mjs'

const cli = resolve('dist/cli.js')
const packageJson = JSON.parse(await readFile('package.json', 'utf8'))
const templateSource = await readFile('examples/templates/procurement-feishu.mjs', 'utf8')

function cleanEnv(extra = {}) {
  const env = { ...process.env }
  for (const key of [
    'DATABASE_URL',
    'PROCUREMENT_FEISHU_DEMO',
    'FEISHU_WEBHOOK_URL',
    'FEISHU_WEBHOOK_SECRET',
    'PROCUREMENT_ERP_BASE_URL',
    'PROCUREMENT_ERP_TOKEN',
    'PROCUREMENT_TENANT',
  ])
    delete env[key]
  return { ...env, ...extra }
}

async function withGeneratedProject(fn) {
  const root = await mkdtemp(join(resolve('.'), '.procurement-feishu-test-'))
  const dir = join(root, 'app')
  try {
    const result = JSON.parse(
      execFileSync(process.execPath, [cli, 'init', 'procurement-feishu', dir], {
        encoding: 'utf8',
        timeout: 120000,
      }),
    )
    assert.equal(result.ok, true)
    assert.equal(result.directory, dir)
    return await fn(dir)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function runApp(dir, args, env = {}) {
  return spawnSync(process.execPath, ['app.mjs', ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30000,
    env: cleanEnv(env),
  })
}

test('init procurement-feishu generates the runnable project, README, compose and env config', async () => {
  await withGeneratedProject(async (dir) => {
    const files = [
      'app.mjs',
      'README.md',
      'package.json',
      'compose.yaml',
      'db/init.sh',
      '.env.example',
      '.gitignore',
      'dsh-app-sdk-' + packageJson.version + '.tgz',
    ]
    for (const file of files) await stat(join(dir, file))
    assert.equal(await readFile(join(dir, 'app.mjs'), 'utf8'), templateSource)
    assert.equal(
      await readFile(join(dir, 'README.md'), 'utf8'),
      await readFile('examples/templates/procurement-feishu.md', 'utf8'),
    )
    assert.equal(
      await readFile(join(dir, 'compose.yaml'), 'utf8'),
      await readFile('examples/templates/procurement-feishu.compose.yaml', 'utf8'),
    )
    assert.equal(
      await readFile(join(dir, 'db/init.sh'), 'utf8'),
      await readFile('examples/templates/procurement-feishu.init.sh', 'utf8'),
    )
    assert.equal(
      await readFile(join(dir, '.env.example'), 'utf8'),
      await readFile('examples/templates/procurement-feishu.env.example', 'utf8'),
    )
    const metadata = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    assert.equal(metadata.scripts.start, 'node app.mjs')
    assert.equal(metadata.scripts.demo, 'node app.mjs --memory')
    assert.equal(metadata.dependencies[packageJson.name], 'file:./dsh-app-sdk-' + packageJson.version + '.tgz')
    assert.equal(metadata.dependencies.pg, '8.23.1')
    assert.equal(metadata.dependencies['@yuhangwu97/dsh-app-runtime-dsh'], undefined)
    assert.equal(metadata.optionalDependencies?.['@yuhangwu97/dsh-app-runtime-dsh'], undefined)
    assert.doesNotMatch(await readFile(join(dir, 'README.md'), 'utf8'), /@yuhangwu97\/dsh-app-runtime-dsh/)
    assert.match(await readFile(join(dir, '.gitignore'), 'utf8'), /!\.env\.example/)
    assert.equal((await stat(join(dir, 'db/init.sh'))).mode & 0o111, 0o111)

    const readme = await readFile(join(dir, 'README.md'), 'utf8')
    for (const expected of [
      '--memory',
      'DATABASE_URL is required for production storage',
      'FEISHU_WEBHOOK_URL',
      'PROCUREMENT_ERP_BASE_URL',
      'postgresCheckpointStore',
      'compose.yaml',
      'db/init.sh',
      'approval.idempotencyKey',
      'best-effort',
    ])
      assert.ok(readme.includes(expected), `README missing ${expected}`)
    const compose = await readFile(join(dir, 'compose.yaml'), 'utf8')
    assert.match(compose, /image: postgres:16-bookworm/)
    assert.match(compose, /\.\/db\/init\.sh:\/docker-entrypoint-initdb\.d\/10-procurement\.sh:ro/)
    const init = await readFile(join(dir, 'db/init.sh'), 'utf8')
    assert.match(init, /CREATE TABLE dsh_app\.checkpoints/)
    assert.match(init, /CREATE ROLE procurement_workflow/)
    assert.match(init, /INSERT INTO dsh_app\.bindings/)
    const envExample = await readFile(join(dir, '.env.example'), 'utf8')
    for (const key of ['DATABASE_URL', 'FEISHU_WEBHOOK_URL', 'PROCUREMENT_ERP_BASE_URL', 'PROCUREMENT_FEISHU_DEMO'])
      assert.ok(envExample.includes(key), `env example missing ${key}`)
    assert.doesNotMatch(envExample, /https?:\/\//, 'env example must not hardcode URLs')
    assert.doesNotMatch(templateSource, /open\.feishu\.cn/, 'template must not hardcode a Feishu webhook')
    assert.ok(templateSource.includes('FEISHU_WEBHOOK_URL'))
    assert.ok(templateSource.includes('postgresCheckpointStore'))
    assert.ok(templateSource.includes('memoryCheckpointStore'))
    assert.ok(templateSource.includes('notifyChannel'))
    assert.ok(templateSource.includes('idempotencyKey: ({ quoteId }) => quoteId'))

    const help = runApp(dir, ['--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage: node app\.mjs/)
    assert.match(help.stdout, /--memory/)
  })
})

test('default production mode fails closed without DATABASE_URL and never falls back to memory', async () => {
  await withGeneratedProject(async (dir) => {
    for (const extraEnv of [{}, { PROCUREMENT_FEISHU_DEMO: '0' }]) {
      const result = runApp(dir, [], extraEnv)
      assert.equal(result.status, 1)
      assert.equal(result.stdout, '')
      assert.match(result.stderr, /NOT_CONFIGURED/)
      assert.match(result.stderr, /DATABASE_URL is required for production storage/)
      assert.match(result.stderr, /--memory/)
      assert.match(result.stderr, /PROCUREMENT_FEISHU_DEMO=1/)
    }
    assert.throws(() => storageMode({ argv: [], env: {} }), { code: 'NOT_CONFIGURED' })
  })
})

test('offline demo runs without PostgreSQL or network and prints deterministic receipt/audit output', async () => {
  await withGeneratedProject(async (dir) => {
    const first = runApp(dir, ['--memory'])
    assert.equal(first.status, 0, first.stderr)
    assert.equal(first.stderr, '')
    const second = runApp(dir, ['--memory'])
    assert.equal(second.status, 0, second.stderr)
    assert.equal(first.stdout, second.stdout, 'demo output must be deterministic')
    const summary = JSON.parse(first.stdout)
    assert.equal(summary.template, 'procurement-feishu')
    assert.equal(summary.mode, 'approve')
    assert.equal(summary.demo, true)
    assert.deepEqual(summary.storage, { mode: 'memory', tenant: 'demo', persistent: false })
    assert.deepEqual(summary.policy, {
      tool: 'requestPurchase',
      buyerOnlyUpToCents: BUYER_ONLY_LIMIT_CENTS,
      stages: ['buyer', 'finance'],
    })
    assert.deepEqual(summary.request, { ...DEMO_REQUEST, currency: 'CNY' })
    assert.equal(summary.status, 'completed')
    assert.deepEqual(summary.receipt, { reference: 'PO-Q-001', status: 'completed' })
    assert.deepEqual(summary.audit, [
      { event: 'approval.pending', requestId: 'Q-001', stage: 'buyer', reviewers: ['buyer', 'finance'] },
      { event: 'approval.approved', requestId: 'Q-001', stage: 'buyer', reviewer: 'buyer', decision: 'approve' },
      { event: 'approval.pending', requestId: 'Q-001', stage: 'finance', reviewers: ['buyer', 'finance'] },
      { event: 'approval.approved', requestId: 'Q-001', stage: 'finance', reviewer: 'finance', decision: 'approve' },
      { event: 'receipt.completed', requestId: 'Q-001', reference: 'PO-Q-001' },
    ])
    assert.equal(summary.notifications.length, 3)
    for (const notification of summary.notifications) {
      assert.equal(notification.dryRun, true)
      assert.equal(notification.delivered, false)
      assert.equal(notification.payload.msg_type, 'interactive')
      assert.equal(notification.event.at, DEMO_AT)
      assert.equal(notification.event.tenant, 'demo')
    }
    assert.deepEqual(
      summary.notifications.map((n) => [n.event.type, n.event.subject]),
      [
        ['approval.pending', '采购审批待办 · Q-001'],
        ['approval.pending', '采购审批待办 · Q-001'],
        ['run.completed', '采购审批完成 · Q-001'],
      ],
    )
    assert.equal(summary.notifications[0].event.id, 'procurement-feishu:Q-001:buyer:pending')
    assert.equal(summary.notifications[1].event.id, 'procurement-feishu:Q-001:finance:pending')
    assert.equal(summary.notifications[2].event.id, 'procurement-feishu:Q-001:completed')

    // An explicitly configured webhook must still stay dry-run in the offline demo.
    const envDemo = runApp(dir, ['--memory'], { FEISHU_WEBHOOK_URL: 'http://127.0.0.1:1/never' })
    assert.equal(envDemo.status, 0, envDemo.stderr)
    assert.equal(JSON.parse(envDemo.stdout).notifications.every((n) => n.dryRun === true), true)

    // PROCUREMENT_FEISHU_DEMO=1 is an explicit alias for --memory.
    const envSummary = JSON.parse(runApp(dir, [], { PROCUREMENT_FEISHU_DEMO: '1' }).stdout)
    assert.deepEqual(envSummary, summary)
  })
})

test('offline demo modes cover buyer-only, reject, pending and flag aliases', async () => {
  await withGeneratedProject(async (dir) => {
    const small = JSON.parse(runApp(dir, ['--memory', 'small']).stdout)
    assert.equal(small.mode, 'small')
    assert.deepEqual(small.request, { ...DEMO_SMALL_REQUEST, currency: 'CNY' })
    assert.deepEqual(small.policy.stages, ['buyer'])
    assert.equal(small.status, 'completed')
    assert.deepEqual(small.receipt, { reference: 'PO-Q-002', status: 'completed' })
    assert.deepEqual(small.audit.map((row) => row.event), [
      'approval.pending',
      'approval.approved',
      'receipt.completed',
    ])
    assert.equal(small.notifications.length, 2)

    const reject = JSON.parse(runApp(dir, ['--memory', 'reject']).stdout)
    assert.equal(reject.status, 'rejected')
    assert.equal(reject.receipt, null)
    assert.deepEqual(reject.audit.map((row) => row.event), ['approval.pending', 'approval.rejected'])
    assert.deepEqual(reject.notifications.map((n) => n.event.type), ['approval.pending', 'system'])
    assert.equal(reject.audit.at(-1).reviewer, 'buyer')

    const pending = JSON.parse(runApp(dir, ['--memory', 'pending']).stdout)
    assert.equal(pending.status, 'pending_approval')
    assert.equal(pending.receipt, null)
    assert.deepEqual(pending.audit.map((row) => row.event), ['approval.pending'])
    assert.equal(pending.notifications.length, 1)

    // Flag aliases match the positional modes.
    assert.deepEqual(JSON.parse(runApp(dir, ['--memory', '--reject']).stdout), reject)
    assert.deepEqual(JSON.parse(runApp(dir, ['--memory', '--small']).stdout), small)
    assert.deepEqual(JSON.parse(runApp(dir, ['--memory', '--pending']).stdout), pending)
  })
})

test('store selection requires DATABASE_URL in production and uses memory only explicitly', async () => {
  const invalid = (fn, pattern) => {
    assert.throws(fn, (error) => {
      assert.equal(error.code, 'NOT_CONFIGURED')
      assert.match(error.message, pattern)
      return true
    })
  }
  invalid(() => storageMode({ argv: [], env: {} }), /DATABASE_URL is required/)
  invalid(
    () => storageMode({ argv: [], env: { DATABASE_URL: '   ' } }),
    /DATABASE_URL is required/,
  )
  assert.equal(storageMode({ argv: ['--memory'], env: {} }), 'memory')
  assert.equal(storageMode({ argv: ['--demo'], env: {} }), 'memory')
  assert.equal(storageMode({ argv: [], env: { PROCUREMENT_FEISHU_DEMO: '1' } }), 'memory')
  assert.equal(storageMode({ argv: ['--memory'], env: { DATABASE_URL: 'postgres://x' } }), 'memory')
  assert.equal(storageMode({ argv: [], env: { DATABASE_URL: 'postgres://x' } }), 'postgres')

  let poolCalls = 0
  let memoryCalls = 0
  const memory = () => {
    memoryCalls++
    return { tenant: 'demo', read: async () => null, compareAndSwap: async () => false }
  }
  const memoryStore = await openStorage({
    argv: ['--memory'],
    env: {},
    memory,
    createPool: async () => {
      poolCalls++
      throw Error('must not create a PostgreSQL pool')
    },
  })
  assert.equal(memoryStore.mode, 'memory')
  assert.equal(memoryStore.persistent, false)
  assert.equal(memoryCalls, 1)
  assert.equal(poolCalls, 0)
  await memoryStore.close()
  await assert.rejects(openStorage({ argv: [], env: {}, memory, createPool: async () => { poolCalls++ } }), {
    code: 'NOT_CONFIGURED',
  })
  assert.equal(poolCalls, 0)

  let closed = 0
  let connectionString
  const fakePool = { end: async () => { closed++ }, connect: async () => { throw Error('unused') } }
  const postgresStore = await openStorage({
    argv: [],
    env: { DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/procurement', PROCUREMENT_TENANT: 'acme' },
    memory,
    createPool: async (options) => {
      connectionString = options.connectionString
      assert.equal(options.tenant, 'acme')
      return fakePool
    },
  })
  assert.equal(postgresStore.mode, 'postgres')
  assert.equal(postgresStore.persistent, true)
  assert.equal(postgresStore.tenant, 'acme')
  assert.equal(postgresStore.store.tenant, 'acme')
  assert.equal(connectionString, 'postgres://user:pass@127.0.0.1:5432/procurement')
  assert.equal(typeof postgresStore.store.read, 'function')
  assert.equal(typeof postgresStore.store.compareAndSwap, 'function')
  await postgresStore.close()
  assert.equal(closed, 1)

  assert.equal(tenantFromEnv({}), 'demo')
  assert.equal(tenantFromEnv({ PROCUREMENT_TENANT: ' shop-1 ' }), 'shop-1')
  assert.throws(() => tenantFromEnv({ PROCUREMENT_TENANT: 'bad tenant' }), { code: 'INVALID_INPUT' })
  assert.equal(resolveErp({}), null)
  assert.throws(() => resolveErp({ PROCUREMENT_ERP_BASE_URL: 'https://erp.example' }), { code: 'NOT_CONFIGURED' })
  assert.deepEqual(
    resolveErp({ PROCUREMENT_ERP_BASE_URL: ' https://erp.example ', PROCUREMENT_ERP_TOKEN: ' secret ' }),
    { baseURL: 'https://erp.example', token: 'secret' },
  )
})

test('approval policy, Feishu payloads and notifier dry-run/production paths stay bounded', async () => {
  assert.equal(BUYER_ONLY_LIMIT_CENTS, 50_000)
  assert.deepEqual(reviewersFor({ maxTotalCents: 50_000 }), ['buyer'])
  assert.deepEqual(reviewersFor({ maxTotalCents: 50_001 }), ['buyer', 'finance'])
  assert.deepEqual(procurementRoutes(), {
    requestPurchase: [
      { upToCents: 50_000, reviewers: ['buyer'] },
      { reviewers: ['buyer', 'finance'] },
    ],
  })
  assert.deepEqual(parseArguments(['--memory', 'small']), { help: false, memory: true, mode: 'small' })
  assert.deepEqual(parseArguments(['--reject']), { help: false, memory: false, mode: 'reject' })
  assert.deepEqual(parseArguments(['--help']), { help: true, memory: false, mode: 'approve' })
  assert.equal(demoMode({ argv: [], env: { PROCUREMENT_FEISHU_DEMO: 'true' } }), true)
  assert.throws(() => parseArguments(['unknown']), { code: 'INVALID_INPUT' })
  assert.throws(() => parseArguments(['--reject', 'approve']), { code: 'INVALID_INPUT' })

  const identity = createProcurementIdentity('demo')
  assert.equal(typeof identity.authorize, 'function')
  assert.equal(typeof identity.reviewer, 'function')

  const pending = approvalNotification({
    phase: 'pending',
    request: DEMO_REQUEST,
    stage: 'buyer',
    reviewers: ['buyer', 'finance'],
    at: DEMO_AT,
  })
  assert.equal(pending.type, 'approval.pending')
  assert.equal(pending.id, 'procurement-feishu:Q-001:buyer:pending')
  assert.equal(pending.at, DEMO_AT)
  assert.equal(pending.subject, '采购审批待办 · Q-001')
  assert.deepEqual(pending.data.reviewers, ['buyer', 'finance'])
  assert.deepEqual(
    approvalNotification({
      phase: 'pending',
      request: DEMO_REQUEST,
      stage: 'buyer',
      reviewers: ['buyer', 'finance'],
      at: DEMO_AT,
    }),
    pending,
  )
  const completed = approvalNotification({
    phase: 'completed',
    request: DEMO_REQUEST,
    reviewers: ['buyer', 'finance'],
    reference: 'PO-Q-001',
    at: DEMO_AT,
  })
  assert.equal(completed.type, 'run.completed')
  assert.equal(completed.id, 'procurement-feishu:Q-001:completed')
  assert.equal(completed.data.reference, 'PO-Q-001')
  const rejected = approvalNotification({
    phase: 'rejected',
    request: DEMO_REQUEST,
    stage: 'buyer',
    reviewers: ['buyer'],
    actor: 'buyer',
    decision: 'reject',
    comment: '预算不符合',
    at: DEMO_AT,
  })
  assert.equal(rejected.type, 'system')
  assert.equal(rejected.id, 'procurement-feishu:Q-001:rejected')
  assert.match(rejected.text, /预算不符合/)

  const card = feishuCardPayload(pending)
  assert.equal(card.msg_type, 'interactive')
  assert.equal(card.card.config.wide_screen_mode, true)
  assert.equal(card.card.header.title.content, pending.subject)
  assert.match(card.card.elements.at(-1).elements[0].content, /procurement-feishu:Q-001:buyer:pending/)
  assert.deepEqual(feishuCardPayload(pending), card)

  let sends = 0
  const dry = createApprovalNotifier({
    env: {},
    dryRun: true,
    send: async () => {
      sends++
      return { ok: true }
    },
  })
  const dryResult = await dry.notify(pending)
  assert.equal(dryResult.dryRun, true)
  assert.equal(dryResult.delivered, false)
  assert.equal(sends, 0)
  assert.deepEqual(dryResult.payload, card)
  assert.deepEqual(await dry.notify(pending), dryResult)

  assert.throws(() => feishuNotificationConfig({}), { code: 'NOT_CONFIGURED' })
  const missing = createApprovalNotifier({ env: {} })
  const missingResult = await missing.notify(pending)
  assert.deepEqual(missingResult, { dryRun: false, delivered: false, skipped: true, code: 'NOT_CONFIGURED' })

  const calls = []
  const configured = createApprovalNotifier({
    env: {
      [FEISHU_ENV_NAMES.webhookUrl]: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token',
      [FEISHU_ENV_NAMES.secret]: 'test-secret',
    },
    send: async (event, config) => {
      calls.push({ event, config })
      return { ok: true, status: 200 }
    },
  })
  const sent = await configured.notify(pending)
  assert.equal(sent.delivered, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].event.id, pending.id)
  assert.equal(calls[0].config.webhookUrl, 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token')
  assert.equal(calls[0].config.secret, 'test-secret')
  assert.doesNotMatch(JSON.stringify(sent), /test-token|test-secret/)

  const denied = createApprovalNotifier({
    env: { FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token' },
    send: async () => ({ ok: false, error: 'DENIED', status: 403 }),
  })
  assert.deepEqual(await denied.notify(pending), {
    dryRun: false,
    delivered: false,
    code: 'DENIED',
    status: 403,
  })
  const failed = createApprovalNotifier({
    env: { FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token' },
    send: async () => {
      throw new Error('network down')
    },
  })
  assert.deepEqual(await failed.notify(pending), { dryRun: false, delivered: false, code: 'TOOL_FAILED' })
  assert.equal(ERP_ENV_NAMES.baseUrl, 'PROCUREMENT_ERP_BASE_URL')
})

test('demo ERP writes once per idempotency key and returns the standard receipt envelope', async () => {
  const erp = await startDemoErp()
  try {
    const auth = { authorization: 'Bearer ' + erp.token, 'content-type': 'application/json' }
    const unauthorized = await fetch(erp.baseURL + '/finance/getBudget?costCenter=IT')
    assert.equal(unauthorized.status, 403)
    const budget = await fetch(erp.baseURL + '/finance/getBudget?costCenter=IT', { headers: auth })
    assert.equal(budget.status, 200)
    assert.deepEqual(await budget.json(), { costCenter: 'IT', availableCents: 500_000, revision: 1 })
    const key = 'idempotency-demo-1'
    const post = () =>
      fetch(erp.baseURL + '/procurement/requestPurchase', {
        method: 'POST',
        headers: { ...auth, 'idempotency-key': key },
        body: JSON.stringify(DEMO_REQUEST),
      })
    const first = await post()
    assert.equal(first.status, 201)
    assert.deepEqual(await first.json(), { reference: 'PO-Q-001' })
    const replay = await post()
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), { reference: 'PO-Q-001' })
    const lookup = await fetch(
      erp.baseURL + '/procurement/requestPurchase/receipts/' + encodeURIComponent(key),
      { headers: auth },
    )
    assert.equal(lookup.status, 200)
    assert.deepEqual(await lookup.json(), {
      status: 'completed',
      output: { reference: 'PO-Q-001' },
    })
    const missingReceipt = await fetch(
      erp.baseURL + '/procurement/requestPurchase/receipts/missing-key',
      { headers: auth },
    )
    assert.equal(missingReceipt.status, 404)
    assert.deepEqual(erp.report(), { writes: 2, receiptReads: 2, purchase: { ...DEMO_REQUEST } })
  } finally {
    await erp.close()
  }
})
