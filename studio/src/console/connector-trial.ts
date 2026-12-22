import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { invalid } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { FinalHttpRefusal, httpSteps, httpTargetId } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { bounded } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import type { ReceiptConnectorContext } from '@yuhangwu97/dsh-app-sdk/internal/connectors/receipt-connector.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { continuationInput, continuationRequestId, destinations } from './connector-continuation.js'
import { httpInput, type HttpBinding, type httpOperations } from './connector-http.js'
import { sourceId } from './connector-sources.js'
import { stagingTarget, type connectorStaging } from './connector-staging.js'
import type { createConnectorVault } from './connector-vault.js'
import { connectorWrites, type WriteRequest } from './connector-writes.js'

const { id, revision, user } = stagingTarget.shape
const base = { type: z.literal('stageWrite'), version: z.int().positive(), trialId: z.uuid(), confirm: z.literal(true) }
const start = stagingTarget.omit({ demoChange: true }).extend({
  ...base, autoCleanup: z.boolean().optional(), actions: z.array(z.strictObject({ id, revision, sourceId: sourceId.optional() })).min(2).max(6),
})
export const trialCommand = z.union([start, z.strictObject({ ...base, id, user, resume: z.literal(true) })])
type Trial = z.infer<typeof start>
type Command = z.infer<typeof trialCommand>
type Plan = Pick<HttpBinding, 'id' | 'plan' | 'name' | 'apps' | 'revision' | 'policy' | 'flowOwner'>
type Load = (id: string, slot: Trial['slot'], revision: string) => Plan
type Options = {
  tenant: string; store: CheckpointStore; demo: boolean
  allow?: (who: Principal, app: string, signal: AbortSignal) => boolean | Promise<boolean>
  staging: ReturnType<typeof connectorStaging>
  http: ReturnType<typeof httpOperations>
  vault: () => ReturnType<typeof createConnectorVault>
}
const report = z.strictObject({
  ok: z.boolean(), phase: z.enum(['cleaned', 'waiting_receipt', 'cleanup_failed', 'failed']),
  code: sourceId.optional(), total: z.int(), created: z.int(), cleaned: z.int(),
  steps: z.array(z.strictObject({
    app: id, operation: z.enum(['write', 'cleanup']), runId: z.uuid(),
    status: z.enum(['waiting_receipt', 'completed', 'failed']),
  })).max(6),
})
const record = z.strictObject({
  command: start, owner: user, at: z.int(), until: z.int(), binding: z.hash('sha256'),
  first: z.string().max(2000), report,
})
type RecordData = z.infer<typeof record>
function denied(): never { throw new AppError('DENIED') }
function conflict(): never { throw new AppError('REVISION_CONFLICT') }
function hash(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }

function summary({ command, owner, at, report }: RecordData) {
  const { id, user, trialId, slot, revision, sources, actions, autoCleanup } = command
  return { id, user, trialId, slot, revision, sources, actions, autoCleanup, owner, at, ...report }
}

/** Isolate the approval inbox, receipts and arguments from production and from
 * other trials. Reuse the host vault, including its tenant and generation AAD. */
export function connectorTrials({ tenant, store, demo, allow, staging, http, vault }: Options) {
  const prefix = 'studio.trial.v1.' + hash(tenant)
  const keyOf = (trialId: string) => prefix + '.' + hash(trialId)
  function encode(key: string, plain: string) { return vault().sealInput(key, 'trial', plain) }
  function decode(key: string, raw: string) { return vault().readInput(key, 'trial', raw) }
  function isolated(trialId: string, app: string): CheckpointStore {
    const path = (slot: string) => prefix + '.' + hash([trialId, app, slot])
    return {
      tenant,
      async read(slot) {
        const key = path(slot)
        const raw = await store.read(key)
        return raw === null ? null : decode(key, raw)
      },
      async compareAndSwap(slot, expected, next) {
        const key = path(slot)
        const raw = await store.read(key)
        if ((raw === null ? null : decode(key, raw)) !== expected) return false
        return store.compareAndSwap(key, raw, encode(key, next))
      },
    }
  }
  function list(raw: string | null) {
    return raw === null ? [] : z.array(z.uuid()).max(24).parse(JSON.parse(raw))
  }
  async function load(trialId: string) {
    const key = keyOf(trialId)
    const raw = await store.read(key)
    const saved = raw === null ? undefined : record.parse(JSON.parse(decode(key, raw)))
    if (saved && saved.command.trialId !== trialId) denied()
    return { key, raw, saved }
  }
  // The recent index is for discovery only. Removing a finished entry never
  // removes its durable idempotency claim or the underlying SDK receipts.
  async function viewTrials() {
    const rows = await Promise.all(list(await store.read(prefix)).map(load))
    return rows.flatMap(({ saved }) => saved ? [summary(saved)] : [])
  }
  async function remember(trialId: string, connector: string, resuming: boolean) {
    const raw = await store.read(prefix)
    const ids = list(raw).filter(id => id !== trialId)
    // Serialize admission through the index CAS. A second tab with a new
    // UUID must not create more records while a prior receipt is outstanding.
    const rows = await Promise.all(ids.map(load))
    if (!resuming && rows.some(({ saved }) => saved?.command.id === connector &&
        saved.report.phase === 'waiting_receipt')) throw new AppError('TENANT_BUSY')
    if (ids.length >= 24) {
      const index = rows.findLastIndex(r => r.saved && ['cleaned', 'failed'].includes(r.saved.report.phase))
      if (index < 0) throw new AppError('QUOTA_EXCEEDED')
      ids.splice(index, 1)
    }
    if (!await store.compareAndSwap(prefix, raw, JSON.stringify([trialId, ...ids]))) conflict()
  }

  async function run(read: Load, input: Command, owner: string, parent: AbortSignal, check: () => Promise<void>) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(55000)])
    const { trialId, user, id } = input
    const who = { tenant, user }
    const state = await load(trialId)
    const previous = state.saved
    if (previous && (previous.owner !== owner || previous.command.id !== id || previous.command.user !== user)) denied()
    const cmd = 'resume' in input ? previous?.command ?? conflict() : input
    if (previous && !isDeepStrictEqual({ ...previous.command, version: cmd.version }, cmd)) conflict()
    if (previous?.until && previous.until > Date.now()) throw new AppError('TENANT_BUSY')
    const main = read(id, cmd.slot, cmd.revision)
    const spec = main.plan.review?.after
    if (main.apps.length !== 1 || !spec || main.plan.request.method !== 'GET') invalid()
    const slots = new Set(['primary', ...httpSteps(main.plan).flatMap(s => s.service ? [s.service] : [])])
    if (Object.keys(cmd.sources).length !== (demo ? 0 : slots.size)) invalid()
    const readServices = [...slots].map(slot =>
      ({ ...staging.serviceFor(id, cmd.sources[slot], false), id: slot === 'primary' ? id : slot }))
    const query: HttpBinding = { ...readServices[0], ...main, routes: staging.routes, services: readServices.slice(1) }
    const actions = new Map<string, HttpBinding>()
    for (const child of cmd.actions) {
      const row = read(child.id, cmd.slot, child.revision)
      if (row.flowOwner !== id || row.apps.length !== 1 || row.apps[0] !== row.id || actions.has(row.id)) denied()
      actions.set(row.id, { ...staging.serviceFor(row.id, child.sourceId, true), ...row, routes: staging.routes })
    }
    const resolve = (app: string) => ({ row: actions.get(app) ?? denied(), release: 1 })
    const targets = destinations(main.plan, resolve) ?? invalid()
    const stages = [targets, ...(targets.next ?? [])]
    const used = new Set<string>()
    for (const { action, compensate } of stages) {
      if (!compensate || action.method !== 'POST' || compensate.method !== 'DELETE') invalid()
      const write = resolve(action.app).row
      const undo = resolve(compensate.app).row
      used.add(write.id).add(undo.id)
      // Only a newly allocated resource can be removed. The sole argument of
      // DELETE must be the unmodified owner ID projected by this very POST.
      const post = write.plan.request
      const del = undo.plan.request
      const fields = del.params.filter(p => p.from === 'input')
      const target = fields[0]
      const mapped = compensate.bindings[0]
      if (write.sourceId !== undo.sourceId || fields.length !== 1 || target.in !== 'path' ||
          !target.required || !['id', del.owner.id].includes(target.name) ||
          del.path !== post.path + '/{' + target.name + '}' || compensate.bindings.length !== 1 ||
          mapped.param !== target.value || !post.outputs.some(o => o.alias === mapped.field &&
            o.field === post.owner.id && ['keep', 'string'].includes(o.transform)) ||
          post.params.some(p => ['id', post.owner.id].includes(p.name)) ||
          del.params.some(p => !['input', 'tenant', 'user'].includes(p.from) && p.in !== 'header')) invalid()
    }
    if (used.size !== stages.length * 2 || used.size !== actions.size) invalid()
    const scope = [query, ...actions.values()]
    const binding = hash([cmd.id, cmd.revision, [...actions.keys()], [...readServices, ...actions.values()].map(
      ({ id, sourceId, baseURL, profile, authHeader }) => ({ id, sourceId, baseURL, profile, authHeader }))])
    if (previous?.binding && previous.binding !== binding) conflict()
    async function guard() {
      signal.throwIfAborted()
      await check()
      for (const row of scope) if (!row.policy.authorizeList(who) ||
          !allow || await allow(who, row.apps[0], signal) !== true) denied()
      signal.throwIfAborted()
    }
    await guard()
    if (previous && previous.report.phase !== 'waiting_receipt') return summary(previous)
    // Resolve the independent grants before a create. Removed or accidentally
    // shared staging credentials fail closed before any test record is created.
    if (!demo) {
      const connections = [query, ...readServices.slice(1), ...actions.values()]
      const secrets = await bounded(signal, 5000, async () => Promise.all(connections.map(s => s.resolveSecret!())))
      const readers = new Set(secrets.slice(0, readServices.length))
      if (secrets.slice(readServices.length).some(s => readers.has(s))) denied()
      // Revocation takes effect immediately. Rotation cannot swap the account
      // midway through a dispatch/lookup pair. The next trial resolves afresh.
      for (const [i, service] of connections.entries()) {
        const resolve = service.resolveSecret!
        service.resolveSecret = async () => {
          const value = await resolve()
          if (secrets[i] !== value) denied()
          return value
        }
      }
    }
    let first = previous?.first
    if (first === undefined) {
      const trace: Parameters<typeof http.run>[7] = []
      const rows = await http.run({ ...query, plan: { ...main.plan, autoRepairResponse: false } },
        who, main.apps[0], cmd.input, signal, guard, undefined, trace)
      const sample = Array.isArray(rows) ? rows[0] : rows
      if (!sample || trace.length !== httpSteps(main.plan).length ||
          trace.some(t => !t.calls || !t.records || t.alternate || t.skippedErrors || t.failed))
        throw new AppError('INSUFFICIENT_EVIDENCE')
      first = continuationInput(targets.action, sample, who, resolve)
    }
    const result: RecordData['report'] = {
      ok: false, phase: 'waiting_receipt', total: stages.length, created: 0, cleaned: 0, steps: [],
    }
    const row: RecordData = { command: cmd, owner, at: previous?.at ?? Date.now(), until: Date.now() + 65000,
      first, report: previous?.report ?? result, binding }
    async function save() {
      const next = encode(state.key, JSON.stringify(record.parse(row)))
      if (!await store.compareAndSwap(state.key, state.raw, next)) conflict()
      state.raw = next
    }
    await guard()
    await save()
    try {
      await remember(trialId, id, !!previous)
      const completed: { index: number; output: Record<string, unknown> }[] = []
      async function step(index: number, cleanup: boolean, args: string) {
        const pin = cleanup ? stages[index].compensate! : stages[index].action
        const target = resolve(pin.app).row
        const request: WriteRequest = {
          user, app: pin.app, id: pin.connector, revision: pin.revision, release: pin.release,
          input: args, requestId: continuationRequestId(who, trialId, index, 0, cleanup), parent: trialId,
        }
        const childStore = isolated(trialId, pin.app)
        async function send(req: WriteRequest, ctx: ReceiptConnectorContext, lookup: boolean) {
          const { runId, idempotencyKey } = ctx
          const invoke = (lookup: boolean) => http.run(target, who, pin.app, req.input, ctx.signal,
            ctx.checkAccess, { runId, idempotencyKey, lookup })
          const proof = 'dispatch.' + runId
          const identify = (data: Awaited<ReturnType<typeof invoke>>) => {
            if (Array.isArray(data)) invalid()
            return cleanup ? 'deleted' : String(data[stages[index].compensate!.bindings[0].field])
          }
          try {
            if (!lookup) {
              const actual = identify(await invoke(false))
              if (!await childStore.compareAndSwap(proof, null, actual)) conflict()
            }
            // Always read the independent receipt route, even for a synchronous 200.
            // A mismatched receipt must never supply a deletion target on recovery.
            const value = await invoke(true)
            const expected = await childStore.read(proof)
            if (expected !== null && expected !== identify(value)) throw new AppError('INVALID_OUTPUT')
            return { runId, idempotencyKey, output: JSON.stringify(value) }
          } catch (error) {
            if (error instanceof FinalHttpRefusal) {
              if (await childStore.read(proof) !== null) throw new AppError('INVALID_OUTPUT')
              return { runId, idempotencyKey, failed: true as const }
            }
            throw error
          }
        }
        const writes = connectorWrites({
          tenant, store: childStore,
          async check(req) {
            if (!isDeepStrictEqual(req, request)) denied()
            await guard()
          },
          dispatch: (req, ctx) => send(req, ctx, false),
          lookup: (req, ctx) => send(req, ctx, true),
        })
        // Resuming an interrupted trial can only reconcile and clean up. Never
        // start another forward action, even if it was awaiting SDK approval.
        const old = (await writes.view())[0]
        if (previous && !cleanup && (!old || old.status === 'pending_approval' || old.canResume)) return 'stopped'
        if (!cleanup && httpTargetId(target.plan, httpInput(target, who, pin.app, args)) !== undefined) denied()
        let order = await writes.submit(request, guard, signal)
        const note: RecordData['report']['steps'][number] = {
          app: pin.app, runId: order.runId, operation: cleanup ? 'cleanup' : 'write', status: 'waiting_receipt',
        }
        result.steps.push(note)
        row.report = result
        await save()
        for (let attempt = 0; attempt < 2 && ['pending_approval', 'running'].includes(order.status); attempt++) {
          const decision = order.status === 'running' && !order.canResume ? 'reconcile' : 'approve'
          try {
            order = await writes.review({ tenant, user: owner }, order.runId, decision, guard, signal, trialId)
          } catch {
            order = await writes.status(who, pin.app, request.requestId, guard)
            if (order.status === 'pending_approval' || order.canResume || decision === 'reconcile') break
          }
        }
        if (order.status === 'completed' && order.output) {
          note.status = 'completed'
          if (cleanup) result.cleaned++
          else {
            result.created++
            completed.push({ index, output: JSON.parse(order.output) })
          }
        } else if (order.status === 'failed') note.status = 'failed'
        return note.status
      }

      for (const [index, stage] of stages.entries()) {
        let args = first
        if (index) {
          try { args = continuationInput(stage.action, completed[index - 1].output, who, resolve) }
          catch { result.code = 'INVALID_OUTPUT'; break }
        }
        const outcome = await step(index, false, args)
        if (outcome === 'waiting_receipt') { result.code = 'MISSING_RECEIPT'; break }
        if (outcome !== 'completed') { result.code = outcome === 'stopped' ? 'ABORTED' : 'TOOL_FAILED'; break }
      }
      // Unknown child writes block dependent cleanup until their receipt settles.
      if (result.code !== 'MISSING_RECEIPT') {
        for (const { index, output } of completed.reverse()) {
          const undo = stages[index].compensate!
          const target = resolve(undo.app).row
          const args = continuationInput(undo, output, who, resolve)
          const values = httpInput(target, who, undo.app, args)
          if (httpTargetId(target.plan, values) !== String(output[undo.bindings[0].field])) denied()
          const outcome = await step(index, true, args)
          if (outcome === 'waiting_receipt') { result.code = 'MISSING_RECEIPT'; break }
          if (outcome === 'failed') { result.code = 'TOOL_FAILED'; result.phase = 'cleanup_failed'; break }
        }
        if (result.created === result.cleaned) {
          result.ok = result.created === result.total && !result.code
          result.phase = result.ok ? 'cleaned' : 'failed'
        }
      }
      row.report = result
      await guard()
      return summary(row)
    } finally {
      row.until = 0
      await save()
    }
  }
  return { run, viewTrials }
}
