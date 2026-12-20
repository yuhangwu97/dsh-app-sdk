import { createHash } from 'node:crypto'
import { AppError, createBusinessReceiptConnector } from '@yuhangwu97/dsh-app-sdk/app'
import { expectedManifestDigest } from './registry.mjs'

const hexDigest = /^[0-9a-f]{64}$/
const manifestDigest = /^sha256:[0-9a-f]{64}$/
const artifactData = ({ name, bytes, sha256 }) => ({ name, bytes, sha256 })

function sqliteRecords(db, target) {
  db.exec('SAVEPOINT registry_store_schema')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS registry_requests (
        turnId TEXT PRIMARY KEY, name TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
        target TEXT NOT NULL, purpose TEXT, scope TEXT CHECK (scope = 'registry'), assessment TEXT,
        CHECK ((purpose IS NULL) = (scope IS NULL)), CHECK (assessment IS NULL OR purpose IS NOT NULL)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS registry_dispatches (
        turnId TEXT PRIMARY KEY REFERENCES registry_requests(turnId), idempotencyKey TEXT NOT NULL UNIQUE,
        runId TEXT NOT NULL UNIQUE, recordedAt TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('unknown', 'failed', 'completed')), manifestDigest TEXT,
        CHECK ((state = 'completed') = (manifestDigest IS NOT NULL))
      ) STRICT;
    `)
    const columns = table => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name))
    const requests = columns('registry_requests')
    if (!requests.has('bindings')) db.exec('ALTER TABLE registry_requests ADD COLUMN bindings TEXT')
    if (!requests.has('routeId')) db.exec('ALTER TABLE registry_requests ADD COLUMN routeId TEXT')
    if (!columns('registry_dispatches').has('binding')) db.exec('ALTER TABLE registry_dispatches ADD COLUMN binding TEXT')
    if (!columns('registry_dispatches').has('failureCode')) db.exec('ALTER TABLE registry_dispatches ADD COLUMN failureCode TEXT')
    db.exec('RELEASE registry_store_schema')
  } catch (error) {
    db.exec('ROLLBACK TO registry_store_schema; RELEASE registry_store_schema')
    throw error
  }

  const create = db.prepare(`INSERT INTO registry_requests (turnId, name, bytes, sha256, target, bindings)
    VALUES (?, ?, ?, ?, ?, ?)`)
  const confirm = db.prepare(`UPDATE registry_requests SET purpose = ?, scope = 'registry', routeId = ?
    WHERE turnId = ? AND target = ? AND purpose IS NULL
      AND EXISTS (SELECT 1 FROM json_each(registry_requests.bindings) WHERE key = ?)`)
  const assess = db.prepare(`UPDATE registry_requests SET assessment = ?
    WHERE turnId = ? AND target = ? AND purpose = ? AND routeId IS ? AND scope = 'registry' AND assessment IS NULL`)
  const byTurn = db.prepare('SELECT * FROM registry_requests WHERE turnId = ?')
  const claim = db.prepare(`INSERT INTO registry_dispatches (turnId, idempotencyKey, runId, recordedAt, state, binding)
    SELECT turnId, ?, ?, ?, ?, ? FROM registry_requests
    WHERE turnId = ? AND target = ? AND scope = 'registry' AND purpose = ?
      AND name = ? AND bytes = ? AND sha256 = ? AND routeId IS ? AND bindings IS ? AND assessment IS ?
    ON CONFLICT DO NOTHING`)
  const byDispatch = db.prepare(`SELECT r.*, d.state, d.manifestDigest, d.binding AS dispatchBinding
    FROM registry_dispatches d JOIN registry_requests r ON r.turnId = d.turnId
    WHERE d.idempotencyKey = ? AND d.runId = ? AND r.target = ?`)
  const complete = db.prepare(`UPDATE registry_dispatches SET state = 'completed', manifestDigest = ?
    WHERE idempotencyKey = ? AND runId = ? AND turnId = ? AND binding IS ? AND state = 'unknown'`)
  const fail = db.prepare(`UPDATE registry_dispatches SET state = 'failed', failureCode = 'REGISTRY_READ_ONLY'
    WHERE idempotencyKey = ? AND runId = ? AND turnId = ? AND binding = ? AND state = 'unknown'`)
  const failure = db.prepare(`SELECT d.failureCode FROM registry_dispatches d
    JOIN registry_requests r ON r.turnId = d.turnId WHERE d.runId = ? AND r.target = ? AND d.state = 'failed'`)
  const byRun = db.prepare(`SELECT r.name, r.sha256, r.purpose, r.target, d.manifestDigest, d.recordedAt, r.assessment
    FROM registry_dispatches d JOIN registry_requests r ON r.turnId = d.turnId
    WHERE d.runId = ? AND d.state = 'completed' AND r.target = ?`)

  const dispatchKeys = db.prepare(`SELECT idempotencyKey, runId FROM registry_dispatches
    WHERE turnId = ? AND binding IS ?`)

  return {
    insert({ turnId, name, bytes, sha256, bindings }) {
      create.run(turnId, name, bytes, sha256, target, bindings)
    },
    confirm(turnId, purpose, routeId) {
      return confirm.run(purpose, routeId, turnId, target, routeId).changes === 1
    },
    assess({ turnId, purpose, routeId }, assessment) {
      return assess.run(assessment, turnId, target, purpose, routeId).changes === 1
    },
    request: turnId => byTurn.get(turnId),
    dispatch: key => byDispatch.get(key.idempotencyKey, key.runId, target),
    keys: request => dispatchKeys.get(request.turnId, request.binding),
    failureCode: runId => failure.get(runId, target)?.failureCode,
    result: runId => byRun.get(runId, target),
    writeDispatch({ idempotencyKey, runId }, expected, next) {
      const { turnId, binding, purpose, name, bytes, sha256, routeId, bindings, assessment } = next.request
      if (expected === null && next.status !== 'completed') {
        const state = next.status === 'running' ? 'unknown' : 'failed'
        return claim.run(idempotencyKey, runId, new Date().toISOString(), state, binding, turnId,
          target, purpose, name, bytes, sha256, routeId, bindings, assessment).changes === 1
      }
      if (expected?.status === 'running' && next.status === 'failed')
        return fail.run(idempotencyKey, runId, turnId, binding).changes === 1
      if (expected?.status === 'running' && next.status === 'completed')
        return complete.run(next.output.receipt, idempotencyKey, runId, turnId, binding).changes === 1
      return false
    },
  }
}

export function createRegistryStore(db, registry, { readArtifact, sameArtifact, reviewRequest, deferred, findTurn, stoppedRunId, records }) {
  const { target } = registry
  const journal = records ?? sqliteRecords(db, target)

  function verifiedDigest(artifact, receipt, binding) {
    if (!receipt || receipt.target !== target || receipt.bytes !== artifact.bytes ||
        receipt.blobDigest !== `sha256:${artifact.sha256}` || receipt.tag !== `sha256-${artifact.sha256}` ||
        typeof receipt.manifestDigest !== 'string' || receipt.manifestDigest.length !== 71 ||
        !manifestDigest.test(receipt.manifestDigest) || (binding !== undefined && receipt.binding !== binding))
      throw new AppError('INVALID_OUTPUT')
    return receipt.manifestDigest
  }

  async function lookup(artifact, signal) {
    const receipt = await registry.lookup(artifactData(artifact), signal)
    signal?.throwIfAborted()
    return receipt === null ? null : verifiedDigest(artifact, receipt)
  }

  function routeBinding(bindings, routeId) {
    if (!bindings || !Object.hasOwn(bindings, routeId)) return null
    const binding = bindings[routeId]
    return typeof binding === 'string' && binding.length === 64 && hexDigest.test(binding) ? binding : null
  }

  function snapshot(row, { idempotencyKey, runId }, legacyDispatch) {
    const { turnId, name, bytes, sha256, target, purpose, routeId, bindings, assessment } = row
    const route = routeId === null ? null : routeBinding(JSON.parse(bindings), routeId)
    if (routeId !== null && (legacyDispatch || route === null)) throw new AppError('REVISION_CONFLICT')
    const binding = legacyDispatch ? null : createHash('sha256').update(JSON.stringify([
      'artifact-archive.registry-dispatch.v1', idempotencyKey, runId, turnId, target,
      name, bytes, sha256, purpose, routeId, route,
    ])).digest('hex')
    return { turnId, name, bytes, sha256, target, purpose, routeId, bindings, assessment, binding }
  }

  function dispatchSnapshot(row, key) {
    const request = snapshot(row, key, row.dispatchBinding === null)
    if (request.binding !== row.dispatchBinding ||
        (row.state === 'completed' && row.manifestDigest !== expectedManifestDigest(request, request.binding)))
      throw new AppError('REVISION_CONFLICT')
    return request
  }

  async function approvedRequest(turnId, context) {
    const reviewed = await reviewRequest(turnId)
    if (!reviewed || reviewed.turnId !== turnId || reviewed.target !== target) return null
    const row = await journal.request(turnId)
    if (!row || row.target !== target || row.scope !== 'registry' || !row.purpose ||
        row.purpose !== reviewed.purpose || row.routeId !== reviewed.routeId || !sameArtifact(row, reviewed)) return null
    if (row.routeId !== null &&
        routeBinding(JSON.parse(row.bindings), row.routeId) !== routeBinding(reviewed.bindings, row.routeId)) return null
    const original = await journal.dispatch(context)
    return snapshot(row, context, original?.turnId === turnId && original.dispatchBinding === null)
  }

  // Registry manifests carry a binding rather than the two private ledger
  // keys. Resolve both from the matching durable record, never from the caller.
  const bindingOf = request => request.binding ?? 'legacy:' + request.turnId + ':' + request.sha256
  async function normalize(request, receipt) {
    if (!receipt) return { status: 'unknown' }
    if (receipt.target !== target || receipt.binding !== request.binding)
      throw new AppError('INVALID_OUTPUT')
    const keys = await journal.keys(request)
    if (!keys) throw new AppError('MISSING_RECEIPT')
    return {
      status: receipt.failure ? 'failed_final' : 'completed',
      runId: keys.runId, idempotencyKey: keys.idempotencyKey, binding: bindingOf(request), receipt,
    }
  }

  const connector = createBusinessReceiptConnector({
    binding: bindingOf,
    journal: {
      async read(key) {
        const row = await journal.dispatch(key)
        if (!row) return null
        const request = dispatchSnapshot(row, key)
        if (row.state === 'completed') return { status: 'completed', request, output: { receipt: row.manifestDigest } }
        return { status: row.state === 'unknown' ? 'running' : 'failed', request }
      },
      compareAndSwap: journal.writeDispatch,
    },
    request({ turnId }, context) { return approvedRequest(turnId, context) },
    async preflight(request, { signal }) {
      if (request.binding === null) throw new AppError('REVISION_CONFLICT')
      const { data, content } = await readArtifact()
      if (!sameArtifact(request, data) || await lookup(request, signal) !== null)
        throw new AppError('REVISION_CONFLICT')
      return content
    },
    async dispatch(request, content, { signal }) {
      const receipt = await registry.publish(artifactData(request), content, signal, request.binding, deferred)
      return deferred && receipt === null ? { status: 'processing' } : normalize(request, receipt)
    },
    async lookup(request, { signal }) {
      return normalize(request, await registry.lookup(artifactData(request), signal, request.binding))
    },
    verifyFailure(request, receipt) {
      return receipt.failure === 'REGISTRY_READ_ONLY' && receipt.target === target &&
        request.binding !== null && receipt.binding === request.binding
    },
    verify(request, receipt) {
      return { receipt: verifiedDigest(request, receipt, request.binding) }
    },
    async findUnclaimed(context) {
      // A lookup can race another Host's read-only preflight. Only an operator
      // who has stopped that worker may fence one specific unclaimed run.
      if (context.runId !== stoppedRunId) return null
      const turnId = await findTurn(context.runId)
      return typeof turnId === 'string' && turnId.length ? approvedRequest(turnId, context) : null
    },
  })

  return {
    createRequest(turnId, { name, bytes, sha256 }, bindings) {
      if (!bindings || ![Object.prototype, null].includes(Object.getPrototypeOf(bindings)))
        throw new AppError('INVALID_INPUT')
      const routes = Object.fromEntries(Object.entries(bindings))
      if (Object.keys(routes).some(routeId => !routeId || routeBinding(routes, routeId) === null))
        throw new AppError('INVALID_INPUT')
      return journal.insert({ turnId, name, bytes, sha256, target, bindings: JSON.stringify(routes) })
    },
    confirmRequest(turnId, purpose, routeId) {
      return typeof routeId === 'string' && journal.confirm(turnId, purpose, routeId)
    },
    async requestByTurn(turnId) {
      const request = await journal.request(turnId)
      if (request) {
        request.bindings = JSON.parse(request.bindings)
        request.assessment = JSON.parse(request.assessment)
      }
      return request
    },
    recordAssessment({ turnId, purpose, routeId }, assessment) {
      return (routeId === null || typeof routeId === 'string') &&
        journal.assess({ turnId, purpose, routeId }, JSON.stringify(assessment))
    },
    lookup,
    ...connector,
    async failureCode(runId) {
      return await journal.failureCode(runId) === 'REGISTRY_READ_ONLY' ? 'REGISTRY_READ_ONLY' : null
    },
    async resultByRun(runId) {
      const result = await journal.result(runId)
      if (result) {
        // PostgreSQL also returns the two keys and complete approved snapshot.
        if (records) dispatchSnapshot(result, result)
        result.assessment = JSON.parse(result.assessment)
      }
      return result
    },
  }
}
