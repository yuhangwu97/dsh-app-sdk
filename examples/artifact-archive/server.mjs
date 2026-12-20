import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AppError, createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const { DSH_ARTIFACT_FILE: file, DSH_ARTIFACT_DB: database, DSH_APPLICANT_SESSION: applicantSession,
  DSH_REVIEWER_SESSION: reviewerSession, DSH_ACCOUNTING_SESSION: accountingSession,
  DSH_ACCOUNTING_CHECKER_SESSION: checkerSession, DSH_ARCHIVE_HA: haConfig,
  DSH_ARCHIVE_STOPPED_RUN_ID: stoppedRunId, DSH_ARCHIVE_DATABASE_URL: databaseUrl,
  DSH_ARCHIVE_NODE_ID: nodeId = randomUUID(), DSH_ARCHIVE_LISTEN_HOST: listenHost = '127.0.0.1',
  PORT = '0' } = process.env
if (process.env.DSH_ARCHIVE_MODEL)
  throw Error('Remove DSH_ARCHIVE_MODEL and configure model routes with DSH_ARCHIVE_ROUTES_FILE')
const bearer = /^[A-Za-z0-9._~+/-]+=*$/
if (!file || !isAbsolute(file) || !file.endsWith('.tgz')) throw Error('DSH_ARTIFACT_FILE must be an absolute .tgz path')
let databasePassword
if (databaseUrl !== undefined) {
  if (database !== undefined) throw Error('Configure only one archive database')
  try {
    const url = new URL(databaseUrl)
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2)
      throw Error()
    databasePassword = decodeURIComponent(url.password)
  } catch { throw Error('DSH_ARCHIVE_DATABASE_URL must be a PostgreSQL connection URL') }
} else if (!database?.trim() || database === ':memory:' || resolve(database) === resolve(file)) {
  throw Error('DSH_ARTIFACT_DB must identify a separate persistent SQLite file')
}
if (!['127.0.0.1', '0.0.0.0'].includes(listenHost)) throw Error('Invalid DSH_ARCHIVE_LISTEN_HOST')
if ([applicantSession, reviewerSession].some(token => !token || token.length < 32 || !bearer.test(token)) ||
    applicantSession === reviewerSession) throw Error('Configure two different private bearer tokens of at least 32 characters')
if (accountingSession !== undefined && (accountingSession.length < 32 || !bearer.test(accountingSession) ||
    [applicantSession, reviewerSession].includes(accountingSession)))
  throw Error('Configure a separate private accounting token of at least 32 characters')
const formal = checkerSession !== undefined || Object.keys(process.env).some(key => key.startsWith('DSH_SETTLEMENT_'))
if (haConfig !== undefined && !databaseUrl) throw Error('HA requires a PostgreSQL URL template')
if (formal && (!databaseUrl || !accountingSession || !checkerSession || checkerSession.length < 32 ||
    !bearer.test(checkerSession) || [applicantSession, reviewerSession, accountingSession].includes(checkerSession)))
  throw Error('Settlement needs PostgreSQL and separate maker and checker tokens')
if (stoppedRunId !== undefined && !z.uuid().safeParse(stoppedRunId).success)
  throw Error('DSH_ARCHIVE_STOPPED_RUN_ID must identify one confirmed stopped approval')
const port = Number(PORT)
if (!/^\d+$/.test(PORT) || port > 65535) throw Error('PORT must be between 0 and 65535')
process.umask(0o077)

const { DSH_ARCHIVE_ROUTES_FILE: routesFile, DSH_OCI_REGISTRY: registryOrigin,
  DSH_OCI_REPOSITORY: repository, DSH_ARCHIVE_RECEIPT_MODE: receiptMode = 'inline' } = process.env
const registryMode = routesFile !== undefined || Object.hasOwn(process.env, 'DSH_ARCHIVE_RECEIPT_MODE') ||
  Object.keys(process.env).some(key => key.startsWith('DSH_OCI_'))
if (!/^[a-zA-Z0-9_-]{1,48}$/.test(nodeId) || !isPublicText(nodeId))
  throw Error('DSH_ARCHIVE_NODE_ID must be a short public identifier')
if (databaseUrl && !registryMode) throw Error('PostgreSQL requires external archive configuration')
const routeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const bindingPattern = /^[0-9a-f]{64}$/
const routeOptionsSchema = z.array(z.strictObject({
  value: routeIdSchema, label: z.string().max(512).regex(/\S/),
})).min(1).max(32).refine(options => new Set(options.map(option => option.value)).size === options.length)
let registry, models, modelOptions, createRegistryStore
if (registryMode) {
  if (!routesFile?.trim() || !registryOrigin?.trim() || !repository?.trim())
    throw Error('Set DSH_ARCHIVE_ROUTES_FILE, DSH_OCI_REGISTRY and DSH_OCI_REPOSITORY together')
  if (receiptMode !== 'inline' && receiptMode !== 'deferred')
    throw Error('DSH_ARCHIVE_RECEIPT_MODE must be inline or deferred')
  try {
    const [oci, model, storage] = await Promise.all([
      import('./registry.mjs'), import('./model.mjs'), import('./registry-store.mjs'),
    ])
    registry = oci.createRegistry()
    models = await model.createArchiveModels()
    modelOptions = routeOptionsSchema.parse(models.options)
    createRegistryStore = storage.createRegistryStore
    const target = new URL(registry.target)
    if (typeof models.assess !== 'function' || typeof models.binding !== 'function' ||
        modelOptions.some(({ value, label }) => !isPublicText(value) || !isPublicText(label) ||
          !bindingPattern.test(models.binding(value))) ||
        typeof registry.lookup !== 'function' ||
        typeof registry.publish !== 'function' || typeof registry.target !== 'string' || registry.target.length > 1024 ||
        !['https:', 'http:'].includes(target.protocol) || target.username || target.password || target.search || target.hash)
      throw Error('Invalid registry configuration')
  } catch {
    throw Error('Could not initialize external registry and model configuration')
  }
}

const tenant = 'local'
const applicant = 'applicant'
const reviewer = 'reviewer'
const thread = 'artifact-archive'
const version = '1'
const timeoutMs = 180_000
const scope = registry ? 'registry' : 'local'
const instructions = 'Route exact artifact archive commands.'
const promptPrefix = `Application: ${thread}\n${instructions}\n\nUser request:\n`
const sha256 = value => createHash('sha256').update(value).digest('hex')
const conversationKey = 'conversation.v1.' + sha256(JSON.stringify([tenant, thread, version, applicant, thread]))
const sessionDigest = token => createHash('sha256').update(token).digest()
const applicantDigest = sessionDigest(applicantSession)
const reviewerDigest = sessionDigest(reviewerSession)
const accountingDigest = accountingSession && sessionDigest(accountingSession)
const checkerDigest = checkerSession && sessionDigest(checkerSession)
function accountant(token) {
  const digest = sessionDigest(token)
  if (checkerDigest && timingSafeEqual(digest, checkerDigest)) return { actor: 'archive-checker', role: 'checker' }
  if (timingSafeEqual(digest, accountingDigest)) return { actor: 'archive-accountant', role: 'maker' }
  return false
}
const isApplicant = who => who.tenant === tenant && who.user === applicant
const isReviewer = who => who.tenant === tenant && who.user === reviewer

function authenticate(token) {
  if (!token) return null
  const digest = sessionDigest(token)
  if (timingSafeEqual(digest, applicantDigest)) return { tenant, user: applicant }
  if (timingSafeEqual(digest, reviewerDigest)) return { tenant, user: reviewer }
  return null
}

function isPublicText(text) {
  return !/(?:\b[a-z][a-z\d+.-]*:\/\/|\b(?:file|mailto|data):|\bwww\.|\bbearer\s+\S+|-----BEGIN [^-]*PRIVATE KEY-----)/iu.test(text) &&
    ![applicantSession, reviewerSession, accountingSession, checkerSession, process.env.DSH_OCI_BEARER, file,
      database && resolve(database), databaseUrl, databasePassword, routesFile]
      .some(privateValue => privateValue && text.includes(privateValue))
}

function publicText(text) {
  return isPublicText(text) ? text : '已隐藏敏感内容'
}

function createLocalStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS archive_requests (
      turnId TEXT PRIMARY KEY, name TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
      purpose TEXT, scope TEXT CHECK (scope = 'local'), CHECK ((purpose IS NULL) = (scope IS NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS archive_results (
      idempotencyKey TEXT PRIMARY KEY, runId TEXT NOT NULL UNIQUE, recordedAt TEXT NOT NULL,
      receipt TEXT UNIQUE, name TEXT, bytes INTEGER, sha256 TEXT, purpose TEXT, scope TEXT, content BLOB,
      CHECK ((receipt IS NULL) = (content IS NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_archived_artifact ON archive_results ((1)) WHERE receipt IS NOT NULL;
  `)

  const create = db.prepare('INSERT INTO archive_requests (turnId, name, bytes, sha256) VALUES (?, ?, ?, ?)')
  const confirm = db.prepare("UPDATE archive_requests SET purpose = ?, scope = 'local' WHERE turnId = ? AND purpose IS NULL")
  const byTurn = db.prepare('SELECT * FROM archive_requests WHERE turnId = ?')
  const byRun = db.prepare('SELECT name, sha256, purpose, receipt, recordedAt FROM archive_results WHERE runId = ? AND receipt IS NOT NULL')
  return {
    createRequest(turnId, { name, bytes, sha256 }) { create.run(turnId, name, bytes, sha256) },
    confirmRequest(turnId, purpose) { return confirm.run(purpose, turnId).changes === 1 },
    requestByTurn(turnId) { return byTurn.get(turnId) },
    archived: db.prepare('SELECT sha256 FROM archive_results WHERE receipt IS NOT NULL'),
    resultByKey: db.prepare('SELECT runId, receipt FROM archive_results WHERE idempotencyKey = ?'),
    insertArchive: db.prepare(`
      INSERT INTO archive_results (idempotencyKey, runId, recordedAt, receipt, name, bytes, sha256, purpose, scope, content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `),
    recordFailure: db.prepare(`
      INSERT INTO archive_results (idempotencyKey, runId, recordedAt) VALUES (?, ?, ?) ON CONFLICT DO NOTHING
    `),
    resultByRun(runId) { return byRun.get(runId) },
  }
}

const archiveOptions = { readArtifact, sameArtifact, reviewRequest, deferred: receiptMode === 'deferred', findTurn, stoppedRunId }

function openSqliteArchive() {
  const db = new DatabaseSync(resolve(database))
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;')
  let archiveStore
  try {
    db.exec('CREATE TABLE IF NOT EXISTS checkpoints (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;')
    const bindingKey = 'artifact-archive.registry-target.v1'
    const binding = db.prepare('SELECT value FROM checkpoints WHERE key = ?').get(bindingKey)
    if (registry) {
      const localSchema = db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('archive_requests', 'archive_results')").get()
      if (localSchema || (binding && binding.value !== registry.target))
        throw Error('DSH_ARTIFACT_DB must be dedicated to the configured registry target')
      if (!binding) db.prepare('INSERT INTO checkpoints VALUES (?, ?)').run(bindingKey, registry.target)
      archiveStore = createRegistryStore(db, registry, archiveOptions)
    } else {
      if (binding) throw Error('DSH_ARTIFACT_DB is bound to an external registry')
      archiveStore = createLocalStore(db)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }

  const readCheckpoint = db.prepare('SELECT value FROM checkpoints WHERE key = ?')
  const createCheckpoint = db.prepare('INSERT INTO checkpoints VALUES (?, ?) ON CONFLICT DO NOTHING')
  const updateCheckpoint = db.prepare('UPDATE checkpoints SET value = ? WHERE key = ? AND value = ?')
  const store = {
    tenant,
    async read(key) { return readCheckpoint.get(key)?.value ?? null },
    async compareAndSwap(key, expected, next) {
      const write = expected === null ? createCheckpoint.run(key, next) : updateCheckpoint.run(next, key, expected)
      return write.changes === 1
    },
  }
  return { archiveStore, store, close: () => db.close() }
}

async function openArchive() {
  if (!databaseUrl) return openSqliteArchive()
  const { openPostgresArchive } = await import('./postgres-store.mjs')
  const { store, pool, records } = await openPostgresArchive({
    connectionString: databaseUrl, tenant, target: registry.target, nodeId,
    ha: haConfig === undefined ? undefined : JSON.parse(haConfig),
  })
  const archiveStore = createRegistryStore(null, registry, { ...archiveOptions, records })
  return { store, pool, archiveStore, close: () => pool.end() }
}

const { archiveStore, store, pool, close } = await openArchive()
await models?.connect(store, pool, formal)
const accounting = accountingDigest && models?.accounting(accountant)

// The SDK v1 checkpoint binds approval runs to turns owned by the original applicant.
async function applicantTurns() {
  const raw = await store.read(conversationKey)
  if (raw === null) return []
  const checkpoint = JSON.parse(raw)
  if (checkpoint?.scope !== conversationKey || !Array.isArray(checkpoint.turns))
    throw new AppError('INVALID_OUTPUT')
  return checkpoint.turns
}

async function findTurn(runId) {
  if (typeof runId !== 'string' || !runId) return
  const matches = (await applicantTurns()).filter(turn => turn.runId === runId)
  const turn = matches[0]
  if (matches.length === 1 && turn.input === 'archive' && typeof turn.id === 'string' &&
      /^[A-Za-z0-9_-]{1,128}$/.test(turn.id))
    return turn.id
}

function artifactMetadata({ name, bytes, sha256 }) {
  return { name, bytes, sha256 }
}

async function archiveStatus(data, signal) {
  const artifact = artifactMetadata(data)
  if (!registry) return { ...artifact, archived: archiveStore.archived.get()?.sha256 === artifact.sha256 }
  const card = { ...artifact, name: publicText(artifact.name), target: registry.target }
  try {
    signal?.throwIfAborted()
    const manifestDigest = await archiveStore.lookup(artifact, signal)
    return { ...card, archived: manifestDigest !== null, manifestDigest }
  } catch {
    return { ...card, archived: null, manifestDigest: null }
  }
}

async function readArtifact() {
  const source = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const before = await source.stat({ bigint: true })
    if (!before.isFile() || before.size === 0n) throw new AppError('INVALID_INPUT')
    const content = await source.readFile()
    const after = await source.stat({ bigint: true })
    if (before.size !== BigInt(content.length) || before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw new AppError('REVISION_CONFLICT')
    const data = { name: basename(file), bytes: content.length, sha256: sha256(content) }
    if (registry && !isPublicText(data.name)) throw new AppError('INVALID_INPUT')
    return { data, content }
  } finally {
    await source.close()
  }
}

function sameArtifact(a, b) {
  return a.name === b.name && a.bytes === b.bytes && a.sha256 === b.sha256
}

function inspection(data) {
  return { ...data, inspectionReceipt: `CHK-${randomUUID()}` }
}

const usageSchema = z.strictObject({
  inputTokens: z.int().positive(), outputTokens: z.int().positive(),
  totalTokens: z.int().positive(), cacheReadTokens: z.int().nonnegative().nullable(),
}).refine(usage => usage.totalTokens === usage.inputTokens + usage.outputTokens &&
  (usage.cacheReadTokens === null || usage.cacheReadTokens <= usage.inputTokens))
const assessmentFields = {
  action: z.enum(['request_review', 'hold']), summary: z.string().max(1024).regex(/\S/), usage: usageSchema,
}
const assessmentSchema = z.strictObject({
  ...assessmentFields, routeId: routeIdSchema, protocol: z.enum(['deepseek', 'openai', 'zhipu', 'anthropic', 'gemini']),
  model: z.string().regex(/^[!-~]{1,100}$/), requestId: z.uuid(),
})
const legacyAssessmentSchema = z.strictObject({
  ...assessmentFields, model: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/i),
  threadId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/i),
})
const savedAssessmentSchema = z.union([assessmentSchema, legacyAssessmentSchema])

function validPurpose(purpose) {
  return typeof purpose === 'string' && purpose.length > 0 && purpose.length <= 512 && purpose === purpose.trim()
}

async function confirmedRequest(turnId) {
  const draft = await archiveStore.requestByTurn(turnId)
  if (validPurpose(draft?.purpose) && draft.scope === scope && (!registry || draft.target === registry.target)) return draft
}

function savedBinding(draft, routeId) {
  if (draft?.bindings && Object.hasOwn(draft.bindings, routeId)) {
    const binding = draft.bindings[routeId]
    if (typeof binding === 'string' && bindingPattern.test(binding)) return binding
  }
}

function assertRouteBinding(draft, routeId) {
  const expected = savedBinding(draft, routeId)
  let current
  try { if (expected) current = models.binding(routeId) } catch { /* Route is no longer registered. */ }
  if (!expected || current !== expected) throw new AppError('REVISION_CONFLICT')
}

async function reviewRequest(turnId) {
  const draft = await confirmedRequest(turnId)
  if (!registry) return draft
  const assessment = savedAssessmentSchema.safeParse(draft?.assessment)
  if (!assessment.success || assessment.data.action !== 'request_review') return
  const routeId = assessment.data.routeId
  if (routeId === (draft.routeId ?? undefined) && (!routeId || savedBinding(draft, routeId))) return draft
}

function modelDescription({ model, routeId, protocol }) {
  return routeId ? `模型 ${publicText(model)} · 路由 ${publicText(routeId)} · 协议 ${protocol}` : `模型 ${publicText(model)}`
}

const inspectionFields = {
  name: z.string(), bytes: z.number(), sha256: z.string(),
  archived: registry ? z.boolean().nullable() : z.boolean(), inspectionReceipt: z.string(),
  ...(registry && { target: z.string(), manifestDigest: z.string().nullable() }),
}
const inspect = tool({
  name: 'inspect', description: 'Inspect the configured local artifact', input: z.object({}),
  output: z.object(inspectionFields),
  authorize: isApplicant,
  async execute(_, { signal }) { return inspection(await archiveStatus((await readArtifact()).data, signal)) },
})

// Approval messages are synchronous. Seal the text produced by the host in
// the approved input and recheck it against the durable request on each use.
function approvalText({ name, bytes, sha256: digest, purpose, target, assessment }) {
  const details = `${registry ? publicText(name) : name} (${bytes} B) · SHA256 ${digest}\n用途 ${registry ? publicText(purpose) : purpose}\n范围 ${scope}`
  return registry ? `${details}\n目标 ${target}\n${modelDescription(assessment)}` : details
}

const archive = tool({
  name: 'archive', description: 'Archive the artifact confirmed in a conversation and approved by a reviewer',
  input: z.object({ turnId: z.string(), notice: z.string().max(2048).optional() }),
  output: z.object({ receipt: z.string() }),
  async authorize(who, { turnId, notice }) {
    if (!isApplicant(who)) return false
    const request = await reviewRequest(turnId)
    // Previous SQLite releases persisted only the turn ID.
    return Boolean(request && (notice === undefined ? !pool : notice === approvalText(request)))
  },
  approval: {
    required: true,
    reviewer: (who, _, { owner }) => isReviewer(who) && isApplicant(owner),
    message: ({ notice }) => notice ?? '请在审批队列核对制品归档详情',
  },
  async execute({ turnId }, context) {
    if (registry) return archiveStore.execute({ turnId }, context)
    const { idempotencyKey, runId, checkAccess, signal } = context
    const draft = await reviewRequest(turnId)
    const previous = archiveStore.resultByKey.get(idempotencyKey)
    if (previous?.runId === runId && previous.receipt) return { receipt: previous.receipt }
    const current = await readArtifact().catch(() => null)
    await checkAccess()
    signal.throwIfAborted()
    const recordedAt = new Date().toISOString()
    if (draft?.purpose && current && sameArtifact(draft, current.data)) {
      const receipt = `ARC-${randomUUID()}`
      if (archiveStore.insertArchive.run(idempotencyKey, runId, recordedAt, receipt, draft.name, draft.bytes,
        draft.sha256, draft.purpose, draft.scope, current.content).changes === 1) return { receipt }
      const existing = archiveStore.resultByKey.get(idempotencyKey)
      if (existing?.runId === runId && existing.receipt) return { receipt: existing.receipt }
    }
    archiveStore.recordFailure.run(idempotencyKey, runId, recordedAt)
    throw new AppError('REVISION_CONFLICT')
  },
  readReceipt(context) {
    if (registry) return archiveStore.readReceipt(context)
    const { idempotencyKey, runId } = context
    const result = archiveStore.resultByKey.get(idempotencyKey)
    if (result?.runId !== runId) return null
    return result.receipt ? { status: 'completed', output: { receipt: result.receipt } } : { status: 'failed' }
  },
})

// Only prepare can mint a route to the archive tool. The approval stores the turn ID instead of the ticket.
const prepared = new Map()
async function step({ input, results, signal }) {
  if (input === promptPrefix + 'inspect') {
    if (!results.length) return { tool: inspect.name, args: {} }
    if (results.length === 1 && results[0].tool === inspect.name) {
      const { name, archived, inspectionReceipt } = JSON.parse(results[0].result)
      const status = archived === null ? '入库状态未知' : archived ? '已入库' : '未入库'
      return { text: `${name} ${status}。查验回执 ${inspectionReceipt}` }
    }
  }
  if (!results.length && input.startsWith(promptPrefix + 'archive:')) {
    const ticket = input.slice((promptPrefix + 'archive:').length)
    const draft = prepared.get(ticket)
    if (!draft || !prepared.delete(ticket)) throw new AppError('INVALID_INPUT')
    const { turnId, purpose, routeId } = draft
    if (!registry) return { tool: archive.name, args: { turnId, notice: approvalText(draft) } }
    const checkAccess = async () => {
      signal.throwIfAborted()
      const current = await confirmedRequest(turnId)
      const turn = (await applicantTurns()).find(item => item.id === turnId)
      if (!current || current.assessment != null || current.purpose !== purpose || current.routeId !== routeId ||
          !sameArtifact(draft, current) || savedBinding(draft, routeId) !== savedBinding(current, routeId) ||
          turn?.input !== 'archive' || turn.status !== 'running' || turn.runId || turn.taskId ||
          !(turn.deadline > Date.now())) throw new AppError('REVISION_CONFLICT')
      assertRouteBinding(current, routeId)
    }
    await checkAccess()
    const result = assessmentSchema.safeParse(await models.assess({
      turnId, routeId, artifact: artifactMetadata(draft), purpose, scope, signal, checkAccess,
    }))
    if (!result.success || result.data.routeId !== routeId ||
        !isPublicText(result.data.model) || !isPublicText(result.data.summary)) throw new AppError('INVALID_OUTPUT')
    await checkAccess()
    if (!await archiveStore.recordAssessment({ turnId, purpose, routeId }, result.data)) throw new AppError('REVISION_CONFLICT')
    signal.throwIfAborted()
    const { action, summary, usage } = result.data
    if (action === 'hold') return { text: `申请暂缓。${modelDescription(result.data)}。模型建议 ${summary}`, usage }
    return { tool: archive.name, args: { turnId, notice: approvalText({ ...draft, assessment: result.data }) }, usage }
  }
  throw new AppError('INVALID_INPUT')
}

const app = await createApp({
  preset: 'workflow', name: thread, tenant, instructions, authenticate, storage: store, timeoutMs,
  model: { protocol: 'host', name: thread, step },
  tools: [inspect, archive],
  cards: { inspect: { fields: Object.keys(inspectionFields), authorize: isApplicant } },
  approvals: { name: thread, version, store },
  conversations: {
    version,
    authorize: (who, id) => isApplicant(who) && id === thread,
    reviewer: async (who, owner, id, turnId) => isReviewer(who) && isApplicant(owner) && id === thread &&
      Boolean(await reviewRequest(turnId)),
    async prepare({ input, answers, ask, turnId, signal }) {
      if (input === 'inspect') return
      if (input !== 'archive') throw new AppError('INVALID_INPUT')
      if (!registry && archiveStore.archived.get()) throw new AppError('REVISION_CONFLICT')
      const { data } = await readArtifact()
      const status = await archiveStatus(data, signal)
      signal.throwIfAborted()
      if (!answers) {
        if (registry) {
          const bindings = Object.fromEntries(modelOptions.map(({ value }) => [value, models.binding(value)]))
          if (Object.values(bindings).some(binding => typeof binding !== 'string' || !bindingPattern.test(binding)))
            throw new AppError('REVISION_CONFLICT')
          await archiveStore.createRequest(turnId, data, bindings)
        } else {
          archiveStore.createRequest(turnId, data)
        }
        const title = status.archived === null ? '入库状态未知，请核对制品库' :
          status.archived ? '制品已入库，请核对回执' : '确认申请入库'
        return ask({ title: `${title} · ${data.name} · SHA256 ${data.sha256}`, fields: [
          { name: 'purpose', type: 'text', label: registry ? '用途（仅填写可发给云模型的公开用途）' : '用途', required: true },
          { name: 'scope', type: 'select', label: '范围', required: true,
            options: [{ value: scope, label: registry ? '私有 OCI 制品库' : '本机' }] },
          ...(registry ? [{ name: 'model', type: 'select', label: '评估模型', required: true, options: modelOptions }] : []),
          { name: 'confirm', type: 'confirm', label: '确认卡片所示制品及其 SHA256', required: true },
        ] }, [{ tool: inspect.name, data: inspection(status) }])
      }
      const purpose = typeof answers.purpose === 'string' ? answers.purpose.trim() : ''
      const routeId = answers.model
      if (!validPurpose(purpose) || answers.scope !== scope || answers.confirm !== 'true' ||
          (registry && (!isPublicText(purpose) || !routeIdSchema.safeParse(routeId).success)))
        throw new AppError('INVALID_INPUT')
      const draft = await archiveStore.requestByTurn(turnId)
      if (!draft || !sameArtifact(draft, data) || status.archived !== false || (registry && draft.target !== registry.target))
        throw new AppError('REVISION_CONFLICT')
      if (registry) assertRouteBinding(draft, routeId)
      if (!await archiveStore.confirmRequest(turnId, purpose, routeId)) throw new AppError('REVISION_CONFLICT')
      const ticket = randomUUID()
      prepared.set(ticket, { ...draft, turnId, purpose, routeId })
      signal.addEventListener('abort', () => prepared.delete(ticket), { once: true })
      return { input: 'archive:' + ticket }
    },
    async metering(who, id, turnId) {
      if (!registry || !isApplicant(who) || id !== thread) return null
      const record = await models.metering(turnId)
      if (record && !isPublicText(record.model)) throw new AppError('INVALID_OUTPUT')
      return record
    },
    failureCode(who, runId) {
      return isApplicant(who) && registry ? archiveStore.failureCode(runId) : null
    },
    async receipt(who, runId) {
      const result = isApplicant(who) && await archiveStore.resultByRun(runId)
      if (!result) return null
      if (registry) {
        const assessment = savedAssessmentSchema.safeParse(result.assessment)
        let evidence = ''
        if (assessment.success) {
          const { data } = assessment
          const reference = data.requestId ? `本机评估编号 ${data.requestId}` : `旧模型会话 ${data.threadId}`
          evidence = ` · ${modelDescription(data)} · ${reference}`
        }
        return { reference: result.manifestDigest, digest: 'sha256:' + result.sha256, target: registry.target,
          text: `${publicText(result.name)} 归档回执 ${result.manifestDigest} · SHA256 ${result.sha256} · 目标 ${registry.target} · ${result.recordedAt} · 用途 ${publicText(result.purpose)}${evidence}` }
      }
      return { reference: result.receipt, digest: 'sha256:' + result.sha256,
        text: `${result.name} 已入库。回执 ${result.receipt} · SHA256 ${result.sha256} · ${result.recordedAt} · 用途 ${result.purpose}` }
    },
  },
})

async function reviewQueue() {
  const pending = []
  const lookupSignal = AbortSignal.timeout(timeoutMs)
  const current = await readArtifact().catch(() => null)
  const artifact = current ? await archiveStatus(current.data, lookupSignal) : null
  const signal = AbortSignal.timeout(timeoutMs)
  for (const turn of await applicantTurns()) {
    if (turn.input !== 'archive' || turn.status !== 'pending_approval' || !turn.runId) continue
    const request = await reviewRequest(turn.id)
    if (!request) continue
    const { status, canResume = false } = await app.approvalStatus(applicantSession, turn.runId, signal)
    if (status !== 'pending_approval' && status !== 'running') continue
    const requestedArtifact = artifact && sameArtifact(request, artifact) ? artifact : await archiveStatus(request, lookupSignal)
    const { assessment, target } = request
    pending.push({ thread, owner: applicant, turnId: turn.id, runId: turn.runId, status, canResume,
      nextAction: status === 'pending_approval' ? 'review' : canResume ? 'resume' : 'reconcile',
      purpose: registry ? publicText(request.purpose) : request.purpose, scope: request.scope, artifact: requestedArtifact,
      ...(registry && { target, model: publicText(assessment.model), summary: publicText(assessment.summary), usage: assessment.usage,
        ...(assessment.routeId ? { routeId: publicText(assessment.routeId), protocol: assessment.protocol, requestId: assessment.requestId } :
          { threadId: assessment.threadId }) }) })
  }
  return { artifact, pending }
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

const server = createServer(async (req, res) => {
  res.setHeader('X-DSH-Node', nodeId)
  if (req.url === '/v1/conversations') return app.handler(req, res)
  if (accounting && req.url === '/v1/model-costs') return accounting(req, res)
  const recovery = accounting && req.url === '/v1/model-costs/recovery'
  if (!recovery && req.url !== '/v1/review') return res.writeHead(404).end()
  if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end()
  const authorization = req.headersDistinct.authorization
  const token = authorization?.length === 1 ? /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization[0])?.[1] : null
  if (recovery) {
    if (token && accountant(token)) return json(res, 200, models.meterStatus())
    return authenticate(token)
      ? json(res, 403, { error: { code: 'DENIED' } })
      : json(res, 401, { error: { code: 'UNAUTHORIZED' } })
  }
  const who = authenticate(token)
  if (!who) return json(res, 401, { error: { code: 'UNAUTHORIZED' } })
  if (!isReviewer(who)) return json(res, 403, { error: { code: 'DENIED' } })
  try {
    return json(res, 200, await reviewQueue())
  } catch {
    return json(res, 500, { error: { code: 'RUNTIME_FAILED' } })
  }
})

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  const drained = new Promise(resolveClose => server.close(resolveClose))
  try { await app.close() }
  finally {
    await drained
    try { await models?.close() }
    finally { await close() }
  }
}
const shutdown = () => stop().catch(() => { process.exitCode = 1 })
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
server.listen(port, listenHost)
await once(server, 'listening')
console.log(`http://127.0.0.1:${server.address().port}`)
