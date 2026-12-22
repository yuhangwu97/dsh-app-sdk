import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { readResponse } from '@yuhangwu97/dsh-app-sdk/internal/runtime/response-json.js'

const name = z
  .string()
  .min(1)
  .max(512)
  .refine((s) => s.trim() === s && !/[\p{C}]/u.test(s))
const token = z
  .string()
  .max(8192)
  .regex(/^[A-Za-z0-9._~+/-]+=*$/)
const reader = z.strictObject({ token, query: name, id: name, revision: name, text: name })
const readers = z
  .tuple([reader, reader])
  .refine(
    ([a, b]) => a.token !== b.token && a.query !== b.query && a.id === b.id && a.text !== b.text,
  )
const timeout = z.int().min(100).max(30000)
const url = z
  .string()
  .max(2048)
  .regex(/^https?:\/\/[^\s\\?#]+$/)
  .refine((s) => {
    try {
      const u = new URL(s)
      return !u.username && !u.password && !!u.hostname
    } catch {
      return false
    }
  })
// Use DNS identities on production targets, with TLS validation and no redirects.
// Inventory pinning and outbound access control belong to the deployment.
export const targetURL = url.pipe(
  z.string().refine((s) => {
    const { protocol, hostname } = new URL(s)
    return (
      protocol === 'https:' &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(hostname) &&
      !hostname.endsWith('.localhost') &&
      !/^[\d.]+$/.test(hostname)
    )
  }),
)
const load = z.strictObject({
  baseURL: targetURL,
  readers,
  durationSeconds: z.int().min(300).max(86400),
  concurrency: z.int().min(2).max(128),
  requestsPerSecond: z.int().min(2).max(256),
  requestTimeoutMs: timeout,
  maxP95Ms: z.int().positive().max(30000),
})
const validRate = (c: z.output<typeof load>) =>
  c.concurrency <= c.requestsPerSecond && c.maxP95Ms <= c.requestTimeoutMs
export const sustainedLoadSchema = load.refine(validRate)
const loopback = load
  .extend({
    baseURL: url.pipe(z.string().refine((s) => new URL(s).hostname === '127.0.0.1')),
    durationSeconds: z.int().min(2).max(86400),
  })
  .refine(validRate)
const instance = z.strictObject({
  baseURL: targetURL,
  hostId: name,
  clusterId: name,
  evidenceToken: token,
  readers,
})
const drillId = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/)
export const restoreSchema = z
  .strictObject({
    drillId,
    source: instance,
    target: instance,
    requestTimeoutMs: timeout,
    maxRtoMs: z.int().positive(),
    maxRpoMs: z.int().nonnegative(),
  })
  .refine(
    ({ source: a, target: b }) =>
      URL.canParse(a.baseURL) &&
      URL.canParse(b.baseURL) &&
      new URL(a.baseURL).hostname !== new URL(b.baseURL).hostname &&
      a.hostId !== b.hostId &&
      a.clusterId !== b.clusterId &&
      new Set([
        a.evidenceToken,
        b.evidenceToken,
        ...a.readers.map((r) => r.token),
        ...b.readers.map((r) => r.token),
      ]).size === 6 &&
      a.readers.every(
        (r, i) =>
          r.query === b.readers[i].query &&
          r.id === b.readers[i].id &&
          r.revision === b.readers[i].revision &&
          r.text === b.readers[i].text,
      ),
  )
type Load = z.output<typeof load>
type Instance = z.output<typeof instance>
type Result = { passed: boolean; metrics: Record<string, number> }

async function request(
  baseURL: string,
  path: string,
  credential: string,
  signal: AbortSignal,
  timeoutMs: number,
  body?: { query: string; limit: number },
) {
  signal.throwIfAborted()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const response = await fetch(baseURL.replace(/\/+$/, '') + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: deadline,
    headers: {
      accept: 'application/json',
      authorization: 'Bearer ' + credential,
      'cache-control': 'no-store',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new AppError('INVALID_OUTPUT')
  }
  const data = await readResponse(response, 65536)
  deadline.throwIfAborted()
  return data
}

const passages = z.array(reader.pick({ id: true, revision: true, text: true })).max(1)
// Two distinct, valid credentials. Both must read their own canary, and both
// must see an empty result under the other tenant's unique query.
async function query(
  base: Pick<Load, 'baseURL' | 'readers'>,
  slot: number,
  signal: AbortSignal,
  timeoutMs: number,
) {
  const own = base.readers[slot % 2]
  const foreign = slot >= 2
  const query = foreign ? base.readers[1 - (slot % 2)].query : own.query
  const rows = passages.parse(
    await request(base.baseURL, '/v1/search', own.token, signal, timeoutMs, { query, limit: 5 }),
  )
  return foreign
    ? rows.length === 0
    : rows.length === 1 &&
        rows[0].id === own.id &&
        rows[0].revision === own.revision &&
        rows[0].text === own.text
}

const digest = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .refine((s) => s !== '0'.repeat(64))
const facts = z.strictObject({
  drillId,
  hostId: name,
  clusterId: name,
  backupSha256: digest,
  // The host computes these over canonical database rows, independently of the archive.
  approvalsSha256: digest,
  batchesSha256: digest,
  // Exercise data must include records whose loss or replay would be visible.
  pendingReviews: z.int().positive(),
  partialBatches: z.int().positive(),
  duplicateWrites: z.literal(0),
  recoveryPointMs: z.int().positive(),
  incidentMs: z.int().positive(),
})
const restored = facts.extend({ restoredAtMs: z.int().positive() })
async function evidence(config: Instance, id: string, signal: AbortSignal, timeoutMs: number) {
  return request(
    config.baseURL,
    '/v1/recovery-evidence/' + id,
    config.evidenceToken,
    signal,
    timeoutMs,
  )
}

/** Read-only post-restore validation. The host owns backup, restore and its inventory. */
export async function checkRestore(
  input: z.input<typeof restoreSchema>,
  signal: AbortSignal,
): Promise<Result> {
  const parsed = restoreSchema.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const {
    drillId: id,
    source,
    target,
    requestTimeoutMs: timeoutMs,
    maxRtoMs,
    maxRpoMs,
  } = parsed.data
  const metrics: Record<string, number> = { instances: 0, verifiedReads: 0, foreignReadsDenied: 0 }
  const fail = { passed: false, metrics }
  try {
    const a = facts.parse(await evidence(source, id, signal, timeoutMs))
    const b = restored.parse(await evidence(target, id, signal, timeoutMs))
    if (
      a.drillId !== id ||
      b.drillId !== id ||
      a.hostId !== source.hostId ||
      b.hostId !== target.hostId ||
      a.clusterId !== source.clusterId ||
      b.clusterId !== target.clusterId ||
      a.backupSha256 !== b.backupSha256 ||
      a.approvalsSha256 !== b.approvalsSha256 ||
      a.batchesSha256 !== b.batchesSha256 ||
      a.pendingReviews !== b.pendingReviews ||
      a.partialBatches !== b.partialBatches ||
      a.recoveryPointMs !== b.recoveryPointMs ||
      a.incidentMs !== b.incidentMs ||
      a.recoveryPointMs > a.incidentMs ||
      b.restoredAtMs < b.incidentMs ||
      b.restoredAtMs > Date.now() ||
      Date.now() - b.restoredAtMs > 86400000
    )
      return fail
    metrics.instances = 2
    metrics.rtoMs = b.restoredAtMs - b.incidentMs
    metrics.rpoMs = b.incidentMs - b.recoveryPointMs
    for (const deployment of [source, target]) {
      for (let slot = 0; slot < 4; slot++) {
        if (!(await query(deployment, slot, signal, timeoutMs))) return fail
        metrics[slot < 2 ? 'verifiedReads' : 'foreignReadsDenied']++
      }
    }
    return {
      passed: !signal.aborted && metrics.rtoMs <= maxRtoMs && metrics.rpoMs <= maxRpoMs,
      metrics,
    }
  } catch {
    return fail
  }
}

async function observe(config: Load, signal: AbortSignal): Promise<Result> {
  const { durationSeconds, concurrency, requestsPerSecond: rate, requestTimeoutMs } = config
  const budget = durationSeconds * rate
  const start = performance.now()
  const duration = durationSeconds * 1000
  const histogram = new Uint32Array(requestTimeoutMs + 1)
  const launches = new Float64Array(rate)
  const controller = new AbortController()
  const stop = AbortSignal.any([signal, controller.signal])
  let sent = 0,
    errors = 0,
    verifiedReads = 0,
    foreignReadsDenied = 0,
    peak = 0,
    maxGapMs = 0
  let last = 0,
    active = 0,
    interrupted = false
  let previousWall = Date.now()
  const elapsed = () => performance.now() - start
  function checkGap() {
    const now = elapsed()
    const wall = Date.now()
    maxGapMs = Math.max(maxGapMs, Math.ceil(now - last), wall - previousWall)
    previousWall = wall
    last = now
    if (maxGapMs > 3000) {
      interrupted = true
      controller.abort()
    }
    return now
  }
  async function fire(index: number) {
    const slot = index % 4
    const begun = performance.now()
    peak = Math.max(peak, ++active)
    try {
      const valid = await query(config, slot, stop, requestTimeoutMs)
      const ms = Math.ceil(performance.now() - begun)
      if (!valid || ms > requestTimeoutMs) throw new AppError('INVALID_OUTPUT')
      histogram[ms]++
      if (slot < 2) verifiedReads++
      else foreignReadsDenied++
    } catch {
      errors++
      // Stop on the first invalid response. Never continue a potentially leaking run.
      controller.abort()
    } finally {
      active--
    }
  }
  try {
    // Paced concurrent waves. A ring of launch times enforces the sliding one-second cap.
    while (sent < budget && !stop.aborted) {
      const wave = Math.min(concurrency, rate - (sent % rate), budget - sent)
      const earliest = Math.max(
        (sent * 1000) / rate,
        ...Array.from({ length: wave }, (_, j) =>
          sent + j < rate ? 0 : launches[(sent + j) % rate] + 1000,
        ),
      )
      while (elapsed() < earliest)
        await wait(Math.ceil(earliest - elapsed()), undefined, { signal: stop })
      const now = checkGap()
      if (stop.aborted || now >= duration) break
      const batch = []
      for (let j = 0; j < wave; j++) {
        launches[sent % rate] = elapsed()
        batch.push(fire(sent++))
      }
      await Promise.all(batch)
    }
    while (!stop.aborted && elapsed() < duration)
      await wait(Math.ceil(duration - elapsed()), undefined, { signal: stop })
  } catch {
    interrupted = true
  }
  const elapsedMs = Math.floor(checkGap())
  const successes = verifiedReads + foreignReadsDenied
  let rank = Math.ceil(successes * 0.95),
    p95Ms = 0
  while (rank > histogram[p95Ms]) rank -= histogram[p95Ms++]
  const passed =
    !stop.aborted &&
    !errors &&
    elapsedMs >= duration &&
    successes >= Math.ceil(budget * 0.95) &&
    peak === concurrency &&
    verifiedReads >= 2 &&
    foreignReadsDenied >= 2 &&
    p95Ms <= config.maxP95Ms
  return {
    passed,
    metrics: {
      elapsedMs,
      requests: sent,
      verifiedReads,
      foreignReadsDenied,
      errors,
      p95Ms,
      peak,
      maxGapMs,
      interrupted: Number(interrupted || signal.aborted),
    },
  }
}

export async function checkSustainedLoad(
  input: z.input<typeof sustainedLoadSchema>,
  signal: AbortSignal,
) {
  const parsed = sustainedLoadSchema.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return observe(parsed.data, signal)
}

/** Local HTTP rehearsal only. Not a production acceptance probe. */
export async function exerciseLocalLoad(input: z.input<typeof loopback>, signal: AbortSignal) {
  const parsed = loopback.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return { scope: 'loopback' as const, ...(await observe(parsed.data, signal)) }
}
