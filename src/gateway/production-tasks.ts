import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { TenantQuota } from '../governance/quota.js'
import { createApp } from './app.js'
import type { AppOutcome } from './app-events.js'
import type { ComposedConfig } from './composed.js'
import { createAppContext } from './production-context.js'

export interface AppTaskOptions {
  name: string
  version: string
  store: CheckpointStore
  /** Optional separate admission budget for new queue entries. */
  submissionQuota?: TenantQuota
}

const id = z.string().max(256).regex(/\S/)
const text = z.string().max(65_536).regex(/\S/)
const request = z.strictObject({
  input: text.refine(v => !v.trimStart().startsWith('/')),
  thread: id.optional(),
  query: text.optional(),
}).refine(v => Buffer.byteLength(JSON.stringify(v)) <= 65_536)

export type AppTaskRequest = z.infer<typeof request>

const envelope = z.strictObject({
  scope: z.hash('sha256'), version: id, fingerprint: z.hash('sha256'),
})
const saved = z.discriminatedUnion('status', [
  envelope.extend({ status: z.literal('queued'), request }),
  envelope.extend({ status: z.enum(['running', 'cancelled', 'completed', 'failed']) }),
  envelope.extend({ status: z.literal('pending_approval'), runId: id }),
])
type Row = z.infer<typeof saved>

export interface AppTaskStatus {
  taskId: string
  status: Row['status']
  /** Reference for the separate, authenticated tool approval flow. */
  runId?: string
}

export type AppTaskResult = AppTaskStatus & {
  /** Delivered only to the worker that won the claim. Never saved by this adapter. */
  result?: AppOutcome
}

function digest(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function fingerprint(scope: string, { input, thread, query }: AppTaskRequest) {
  return digest([scope, input, thread, query])
}

function invalid(): never { throw new AppError('INVALID_INPUT', 'app task') }
function denied(): never { throw new AppError('DENIED') }

function decode(raw: string, scope: string, version: string) {
  try {
    if (Buffer.byteLength(raw) <= 70_000) {
      const row = saved.parse(JSON.parse(raw))
      if (row.scope === scope && row.version === version &&
          (row.status !== 'queued' || row.fingerprint === fingerprint(scope, row.request))) return row
    }
  } catch {
    // Never include a damaged row or a validation error in a response.
  }
  return denied()
}

/** One authenticated application per worker. The host schedules resume with a fresh session. */
export function createAppTasks(config: ComposedConfig, options: AppTaskOptions) {
  const { name, version, store, submissionQuota } = options
  const { tenant, authenticate, authorizeOperation, memory, knowledge } = config
  if (!id.safeParse(name).success || !id.safeParse(version).success || 'mode' in config ||
      typeof authenticate !== 'function' || typeof store?.read !== 'function' ||
      typeof store.compareAndSwap !== 'function' ||
      (store.tenant !== undefined && store.tenant !== tenant) ||
      (submissionQuota !== undefined && (submissionQuota.tenant !== tenant ||
        typeof submissionQuota.consume !== 'function'))) invalid()

  // Checkpoint adapters may attach SQL parameters (including queued input) to exceptions.
  async function read(key: string) {
    try {
      const raw = await store.read(key)
      if (raw === null || typeof raw === 'string') return raw
    } catch { /* Report only the stable error code. */ }
    throw new AppError('RUNTIME_FAILED')
  }

  async function swap(key: string, expected: string | null, next: string) {
    try {
      const changed = await store.compareAndSwap(key, expected, next)
      if (typeof changed === 'boolean') return changed
    } catch { /* A lost CAS reply must not authorize a second dispatch. */ }
    throw new AppError('RUNTIME_FAILED')
  }

  async function resolve(session: string, expected?: Principal) {
    try {
      const principal = await authenticate(session)
      if (!principal) denied()
      const who = identity(principal)
      if (who.tenant === tenant && (!expected || who.user === expected.user)) return who
    } catch {
      // Authentication failures are indistinguishable from revocation.
    }
    return denied()
  }

  // The gateway sees a private handle, never a caller-selected principal. Each gateway
  // session check also observes cancellation by another worker and any change of identity.
  const active = new Map<string, { controller: AbortController; verify(): Promise<Principal> }>()
  const app = createApp({ ...config, authenticate: key => active.get(key)?.verify() ?? null })
  const context = createAppContext(config.context)

  async function bind(session: string, taskId: string) {
    if (!id.safeParse(taskId).success || typeof session !== 'string' || !session.trim()) invalid()
    const owner = await resolve(session)
    const scope = digest([tenant, name, owner.user, taskId])
    const key = 'app-task.v1.' + scope
    async function check() {
      if (authorizeOperation) {
        try {
          if (await authorizeOperation(owner, 'run') !== true) denied()
        } catch { denied() }
      }
      await resolve(session, owner)
    }
    await check()

    async function load() {
      const raw = await read(key)
      if (raw === null) denied()
      return { raw, row: decode(raw, scope, version) }
    }

    async function view(row: Row): Promise<AppTaskStatus> {
      await check()
      return row.status === 'pending_approval'
        ? { taskId, status: row.status, runId: row.runId }
        : { taskId, status: row.status }
    }

    return { key, scope, owner, check, load, view }
  }

  return {
    async start(session: string, taskId: string, input: AppTaskRequest): Promise<AppTaskStatus> {
      const parsed = request.safeParse(input)
      if (!parsed.success || Boolean(parsed.data.thread) !== Boolean(memory) ||
          (parsed.data.query !== undefined && !knowledge)) invalid()
      const item = parsed.data
      context.check(item.input, item.query ?? (knowledge ? item.input : undefined))
      const { key, scope, owner, check, load, view } = await bind(session, taskId)
      const row: Row = { scope, version, fingerprint: fingerprint(scope, item), status: 'queued', request: item }
      if (await read(key) === null) {
        await submissionQuota?.consume(owner)
        await check()
        if (await swap(key, null, JSON.stringify(row)) === true) return view(row)
      }
      const current = await load()
      if (current.row.fingerprint !== row.fingerprint) throw new AppError('REVISION_CONFLICT')
      return view(current.row)
    },

    async status(session: string, taskId: string) {
      const { load, view } = await bind(session, taskId)
      return view((await load()).row)
    },

    async cancel(session: string, taskId: string): Promise<AppTaskStatus> {
      const { key, load, view, check } = await bind(session, taskId)
      // A queued task can race a single claim. No transition goes back to queued.
      for (let i = 0; i < 2; i++) {
        const { row, raw } = await load()
        if (row.status !== 'queued' && row.status !== 'running') return view(row)
        const cancelled: Row = { scope: row.scope, version, fingerprint: row.fingerprint, status: 'cancelled' }
        await check()
        if (await swap(key, raw, JSON.stringify(cancelled)) === true) {
          active.get(key)?.controller.abort()
          return view(cancelled)
        }
      }
      return view((await load()).row)
    },

    async resume(session: string, taskId: string): Promise<AppTaskResult> {
      const { key, scope, owner, load, view, check } = await bind(session, taskId)
      const { row, raw } = await load()
      if (row.status !== 'queued') return view(row)
      const base = { scope, version, fingerprint: row.fingerprint }
      const running = JSON.stringify({ ...base, status: 'running' })
      await check()
      if (await swap(key, raw, running) !== true) return view((await load()).row)

      const controller = new AbortController()
      active.set(key, {
        controller,
        async verify() {
          if (await read(key) !== running) {
            controller.abort()
            denied()
          }
          return resolve(session, owner)
        },
      })
      const { input, thread, query } = row.request
      let result: AppOutcome
      try {
        result = await app.run(key, input, { thread, query, signal: controller.signal })
      } catch (error) {
        const failed: Row = { ...base, status: 'failed' }
        if (await swap(key, running, JSON.stringify(failed)) !== true)
          return view((await load()).row)
        throw new AppError(error instanceof AppError ? error.code : 'RUNTIME_FAILED')
      } finally {
        active.delete(key)
      }
      const terminal: Row = result.status === 'pending_approval'
        ? { ...base, status: result.status, runId: result.runId }
        : { ...base, status: 'completed' }
      if (await swap(key, running, JSON.stringify(terminal)) !== true)
        return view((await load()).row)
      return { ...await view(terminal), result }
    },
  }
}
