import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { GatewayEvent, GatewayOperation } from '../contracts/gateway.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { AuditCapture, RunTrace, TokenRates } from '../contracts/trace.js'
import { estimateTokenCost } from './cost.js'

const request = z.uuidv4()
const prices = z.strictObject({
  inputPerMillion: z.number().nonnegative(),
  outputPerMillion: z.number().nonnegative(),
  cachedInputPerMillion: z.number().nonnegative().optional(),
})
const reference = z.string().trim().min(1).max(4096)
const record = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('approval'),
    requestId: request,
    reference,
    status: z.enum(['approved', 'rejected']),
  }),
  z.strictObject({
    kind: z.literal('receipt'),
    requestId: request,
    reference,
    status: z.enum(['confirmed', 'unknown', 'compensated']),
  }),
])

export type AuditRecord = z.infer<typeof record>
type Grant<T extends unknown[] = []> = (who: Principal, ...args: T) => boolean | Promise<boolean>
export interface AuditOptions {
  tenant: string
  store: CheckpointStore
  /** Independent server-managed key, at least 32 bytes. */
  secret: string
  authorizeRead: Grant
  authorizeRecord?: Grant<[Readonly<AuditRecord>]>
  authorizePrune?: Grant
  /** Single-currency token prices, shared across all spans in this journal. */
  rates?: TokenRates
  retentionMs?: number
  maxEntries?: number
  now?: () => number
}

type Source = { id: string; revision: string }
type Fingerprint = 'actor' | 'reference' | 'document' | 'revision' | 'model' | 'tool' | 'specialist'
export interface AuditEntry {
  sequence: number
  timestamp: number
  requestId: string
  operation: GatewayOperation
  actor: string
  kind: 'started' | 'completed' | 'withheld' | AuditRecord['kind']
  status: 'started' | GatewayEvent['status'] | AuditRecord['status']
  reference?: string
  durationMs?: number
  traces: (RunTrace & { model: string; estimatedCost: number | null })[]
  citations: Source[]
}

type Data = Omit<AuditEntry, 'sequence' | 'timestamp'>
type Snapshot = {
  sequence: number
  timestamp: number
  maxEntries: number
  retentionMs: number
  entries: AuditEntry[]
}
export const openAudit = Symbol('gateway audit')

/** A bounded, authenticated snapshot. Use a separate archive for permanent, immutable records. */
export function createAuditJournal(options: AuditOptions) {
  const {
    tenant,
    store,
    secret,
    authorizeRead,
    authorizeRecord,
    authorizePrune,
    now = Date.now,
    maxEntries = 1000,
    retentionMs = 30 * 86400000,
  } = options ?? {}
  if (
    typeof tenant !== 'string' ||
    !tenant.trim() ||
    typeof secret !== 'string' ||
    Buffer.byteLength(secret) < 32 ||
    typeof store?.read !== 'function' ||
    typeof store.compareAndSwap !== 'function' ||
    typeof now !== 'function' ||
    typeof authorizeRead !== 'function' ||
    [authorizeRecord, authorizePrune].some((f) => f !== undefined && typeof f !== 'function') ||
    !Number.isSafeInteger(retentionMs) ||
    retentionMs < 1 ||
    !Number.isSafeInteger(maxEntries) ||
    maxEntries < 2 ||
    maxEntries > 10000
  )
    throw new AppError('INVALID_INPUT', 'Invalid audit configuration')
  if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')
  const parsed = prices.optional().safeParse(options.rates)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid audit rates')
  const rates = parsed.data
  const key = 'audit.v1.' + createHash('sha256').update(JSON.stringify(tenant)).digest('hex')
  const sign = (domain: string, value: string) =>
    createHmac('sha256', secret)
      .update(JSON.stringify([key, domain, value]))
      .digest('hex')
  function fingerprint(domain: Fingerprint, value: string) {
    // Never provide callers with a signing oracle for the storage envelope.
    return sign('field:' + domain, value)
  }
  function local(principal: Principal) {
    const who = identity(principal)
    if (who.tenant !== tenant) throw new AppError('DENIED')
    return who
  }
  async function check<T extends unknown[]>(
    allow: Grant<T> | undefined,
    who: Principal,
    ...args: T
  ) {
    try {
      if (allow && (await allow(who, ...args)) === true) return
    } catch {
      /* Do not expose directory errors. */
    }
    throw new AppError('DENIED')
  }
  const failed = () => new AppError('RUNTIME_FAILED', 'Audit journal unavailable')
  async function load() {
    try {
      const raw = await store.read(key)
      let snapshot: Snapshot = { sequence: 0, timestamp: 0, maxEntries, retentionMs, entries: [] }
      let head = sign('snapshot', JSON.stringify(snapshot))
      if (raw !== null) {
        // Authenticate the exact stored bytes before interpreting data as entries.
        const payload = raw.slice(65)
        head = sign('snapshot', payload)
        if (raw[64] !== '.' || !timingSafeEqual(Buffer.from(raw.slice(0, 64)), Buffer.from(head)))
          throw failed()
        snapshot = JSON.parse(payload)
        if (snapshot.retentionMs !== retentionMs || snapshot.maxEntries !== maxEntries)
          throw failed()
      }
      const timestamp = now()
      if (!Number.isSafeInteger(timestamp) || timestamp < snapshot.timestamp) throw failed()
      const entries = snapshot.entries.filter((row) => row.timestamp > timestamp - retentionMs)
      return { raw, snapshot, entries, timestamp, head }
    } catch {
      throw failed()
    }
  }

  async function update(
    make: ((entries: AuditEntry[]) => Data) | undefined,
    guard?: () => Promise<void>,
  ) {
    for (let attempt = 0; attempt < 32; ++attempt) {
      const { raw, snapshot, entries, timestamp } = await load()
      const removed = snapshot.entries.length - entries.length
      const sequence = snapshot.sequence + 1
      if (!Number.isSafeInteger(sequence)) throw failed()
      if (make) entries.push({ ...make(entries), sequence, timestamp })
      else if (!removed) return 0
      const payload = JSON.stringify({
        sequence,
        timestamp,
        maxEntries,
        retentionMs,
        entries: entries.slice(-maxEntries),
      })
      if (guard) await guard()
      try {
        const saved = await store.compareAndSwap(
          key,
          raw,
          sign('snapshot', payload) + '.' + payload,
        )
        if (saved === true) return removed
        if (saved !== false) throw failed()
      } catch {
        throw failed()
      }
    }
    throw new AppError('TENANT_BUSY')
  }

  async function inspect(principal: Principal) {
    const who = local(principal)
    await check(authorizeRead, who)
    const result = await load()
    await check(authorizeRead, who)
    return result
  }

  return Object.freeze({
    tenant,
    fingerprint,
    async read(principal: Principal, requestId?: string) {
      if (requestId !== undefined && !request.safeParse(requestId).success)
        throw new AppError('INVALID_INPUT')
      const { entries } = await inspect(principal)
      return requestId === undefined
        ? entries
        : entries.filter((row) => row.requestId === requestId)
    },
    async verify(principal: Principal, previous?: { sequence: number; head: string }) {
      const { entries, snapshot, head } = await inspect(principal)
      if (previous !== undefined) {
        if (
          !Number.isSafeInteger(previous?.sequence) ||
          previous.sequence < 0 ||
          typeof previous.head !== 'string' ||
          !/^[a-f0-9]{64}$/.test(previous.head)
        )
          throw new AppError('INVALID_INPUT')
        if (
          snapshot.sequence < previous.sequence ||
          (snapshot.sequence === previous.sequence && head !== previous.head)
        )
          throw failed()
      }
      return { count: entries.length, sequence: snapshot.sequence, head }
    },
    async prune(principal: Principal) {
      const who = local(principal)
      const guard = () => check(authorizePrune, who)
      await guard()
      return update(undefined, guard)
    },
    async record(principal: Principal, input: AuditRecord) {
      const who = local(principal)
      const parsed = record.safeParse(input)
      if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid audit record')
      const event = Object.freeze(parsed.data)
      const guard = () => check(authorizeRecord, who, event)
      await guard()
      await update((entries) => {
        const match = entries.find(
          (row) => row.requestId === event.requestId && row.kind === 'completed',
        )
        if (!match) throw new AppError('DENIED')
        return {
          requestId: event.requestId,
          kind: event.kind,
          status: event.status,
          operation: match.operation,
          actor: fingerprint('actor', who.user),
          reference: fingerprint('reference', event.reference),
          traces: [],
          citations: [],
        }
      }, guard)
    },
    /** Internal gateway hook. Bind the journal in server configuration only. */
    async [openAudit](principal: Principal, requestId: string, operation: GatewayOperation) {
      if (!request.safeParse(requestId).success) throw new AppError('INVALID_INPUT')
      const actor = fingerprint('actor', local(principal).user)
      const common = { actor, operation, requestId }
      await update(() => ({
        ...common,
        kind: 'started',
        status: 'started',
        traces: [],
        citations: [],
      }))
      const traces: AuditEntry['traces'] = []
      const citations: Source[] = []
      const trace: AuditCapture = (span, model) => {
        let estimatedCost = null
        if (rates) {
          try {
            estimatedCost = estimateTokenCost(span.usage, rates)
          } catch {
            /* Keep the span if even valid prices overflow for this usage. */
          }
        }
        traces.push({
          estimatedCost,
          model: fingerprint('model', model),
          traceId: span.traceId,
          spanId: span.spanId,
          parentSpanId: span.parentSpanId,
          role: span.role,
          specialist: span.specialist && fingerprint('specialist', span.specialist),
          status: span.status,
          durationMs: span.durationMs,
          modelCalls: span.modelCalls,
          usage: span.usage && { ...span.usage },
          operations: span.operations.map(({ kind, status, tool, offsetMs, durationMs }) => ({
            kind,
            status,
            tool: tool && fingerprint('tool', tool),
            offsetMs,
            durationMs,
          })),
        })
      }
      return {
        trace,
        cite(rows: Source[]) {
          for (const row of rows)
            citations.push({
              id: fingerprint('document', row.id),
              revision: fingerprint('revision', row.revision),
            })
        },
        async finish(event: GatewayEvent, withheld = false) {
          const kind = withheld ? 'withheld' : 'completed'
          const data: Data = {
            ...common,
            kind,
            status: event.status,
            durationMs: event.durationMs,
            traces: withheld ? [] : traces.slice(),
            citations: withheld ? [] : citations.slice(),
          }
          await update(() => data)
        },
      }
    },
  })
}
export type AuditJournal = ReturnType<typeof createAuditJournal>
