import { AppError } from '@yuhangwu97/dsh-app-sdk/app'

export function createRegistryStore(db, registry) {
  const { target } = registry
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

  const create = db.prepare('INSERT INTO registry_requests (turnId, name, bytes, sha256, target) VALUES (?, ?, ?, ?, ?)')
  const confirm = db.prepare(`UPDATE registry_requests SET purpose = ?, scope = 'registry'
    WHERE turnId = ? AND target = ? AND purpose IS NULL`)
  const assess = db.prepare(`UPDATE registry_requests SET assessment = ?
    WHERE turnId = ? AND target = ? AND purpose = ? AND scope = 'registry' AND assessment IS NULL`)
  const byTurn = db.prepare('SELECT * FROM registry_requests WHERE turnId = ?')
  const dispatch = db.prepare(`INSERT INTO registry_dispatches (turnId, idempotencyKey, runId, recordedAt, state)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
  const byDispatch = db.prepare(`SELECT r.*, d.state, d.manifestDigest FROM registry_dispatches d
    JOIN registry_requests r ON r.turnId = d.turnId WHERE d.idempotencyKey = ? AND d.runId = ?`)
  const complete = db.prepare(`UPDATE registry_dispatches SET state = 'completed', manifestDigest = ?
    WHERE idempotencyKey = ? AND runId = ? AND state = 'unknown'`)
  const byRun = db.prepare(`SELECT r.name, r.sha256, r.purpose, r.target, d.manifestDigest, d.recordedAt
    FROM registry_dispatches d JOIN registry_requests r ON r.turnId = d.turnId
    WHERE d.runId = ? AND d.state = 'completed' AND r.target = ?`)

  function verifiedDigest(artifact, receipt) {
    if (!receipt || receipt.target !== target || receipt.bytes !== artifact.bytes ||
        receipt.blobDigest !== `sha256:${artifact.sha256}` || receipt.tag !== `sha256-${artifact.sha256}` ||
        typeof receipt.manifestDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(receipt.manifestDigest))
      throw new AppError('INVALID_OUTPUT')
    return receipt.manifestDigest
  }

  async function lookup({ name, bytes, sha256 }, signal) {
    const artifact = { name, bytes, sha256 }
    const receipt = await registry.lookup(artifact, signal)
    signal?.throwIfAborted()
    return receipt === null ? null : verifiedDigest(artifact, receipt)
  }

  function indexReceipt({ idempotencyKey, runId }, manifestDigest) {
    if (complete.run(manifestDigest, idempotencyKey, runId).changes !== 1 &&
        byDispatch.get(idempotencyKey, runId)?.manifestDigest !== manifestDigest)
      throw new AppError('REVISION_CONFLICT')
    return { receipt: manifestDigest }
  }

  return {
    createRequest(turnId, { name, bytes, sha256 }) { create.run(turnId, name, bytes, sha256, target) },
    confirmRequest(turnId, purpose) { return confirm.run(purpose, turnId, target).changes === 1 },
    requestByTurn(turnId) {
      const request = byTurn.get(turnId)
      if (request?.assessment) request.assessment = JSON.parse(request.assessment)
      return request
    },
    recordAssessment({ turnId, purpose }, assessment) {
      return assess.run(JSON.stringify(assessment), turnId, target, purpose).changes === 1
    },
    lookup,
    recordDispatch(turnId, { idempotencyKey, runId }, state) {
      return dispatch.run(turnId, idempotencyKey, runId, new Date().toISOString(), state).changes === 1
    },
    async publish({ name, bytes, sha256 }, content, context) {
      const artifact = { name, bytes, sha256 }
      const receipt = await registry.publish(artifact, content, context.signal)
      return indexReceipt(context, verifiedDigest(artifact, receipt))
    },
    async readReceipt(context) {
      const { idempotencyKey, runId, signal, checkAccess } = context
      const original = byDispatch.get(idempotencyKey, runId)
      if (!original || original.target !== target) return null
      if (original.state === 'failed') return { status: 'failed' }
      await checkAccess()
      const manifestDigest = await lookup(original, signal)
      if (manifestDigest === null) return null
      await checkAccess()
      signal.throwIfAborted()
      return { status: 'completed', output: indexReceipt(context, manifestDigest) }
    },
    resultByRun(runId) { return byRun.get(runId, target) },
  }
}
