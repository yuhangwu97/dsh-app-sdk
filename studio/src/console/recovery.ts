import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { receipt } from './cost.js'
import type { StudioInvocation, RecoveryKey } from './invocation.js'

const path = z.string().regex(/^[a-zA-Z0-9_@/#-]{1,160}$/)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const record = z.strictObject({
  scope: digest,
  expiresAt: z.iso.datetime(),
  status: z.enum(['ready', 'paused', 'complete']),
  pending: path.optional(),
  completed: z.array(z.strictObject({
    id: path, hash: digest, output: z.string().min(1).max(16000).optional(),
  })).max(64),
  receipts: z.array(receipt).max(32),
})
export const progressSchema = z.strictObject({
  status: z.enum(['ready', 'paused', 'unknown', 'complete', 'expired']),
  expiresAt: z.iso.datetime(),
  pending: path.optional(),
  completed: z.array(path).max(64),
})
type Progress = z.infer<typeof progressSchema>
type Row = z.infer<typeof record>
type OpenRecovery = ReturnType<typeof recoveryCenter>
export type Recovery = NonNullable<Awaited<ReturnType<OpenRecovery>>>

function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// The row key authenticates the ciphertext. Neither inputs nor bare input hashes
// are visible to storage. Never serialize the server key or return saved values.
function seal(key: Buffer, name: string, row: Row) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(name))
  const parsed = record.safeParse(row)
  if (!parsed.success) throw new AppError('RUNTIME_FAILED')
  const body = Buffer.concat([cipher.update(JSON.stringify(parsed.data)), cipher.final()])
  return JSON.stringify(Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64'))
}
function open(key: Buffer, name: string, raw: string): Row {
  try {
    const data = Buffer.from(JSON.parse(raw), 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(name))
    decipher.setAuthTag(data.subarray(12, 28))
    const text = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
    return record.parse(JSON.parse(text.toString()))
  } catch { throw new AppError('RUNTIME_FAILED') }
}

/** One authenticated CAS journal per published request. Never take over an
 * unresolved external call, even when a worker timed out or lost its lease. */
export function recoveryCenter(store: CheckpointStore, option?: RecoveryKey) {
  if (option !== undefined && option !== true && !digest.safeParse(option).success)
    throw new AppError('INVALID_INPUT')
  const secret = option === true ? randomBytes(32) : option ? Buffer.from(option, 'hex') : undefined
  return async (request: StudioInvocation, owner: Principal, context: unknown, receipts: Row['receipts'] = []) => {
    const mode = request.checkpoint
    if (!secret) {
      if (mode) throw new AppError('NOT_CONFIGURED')
      return
    }
    const key = secret
    // One checkpoint namespace per member. requestId is client-chosen, so a shared
    // tenant/app namespace would let another member pre-occupy it and block the
    // owner until expiry; the stored scope still binds the full owner and input.
    const name = 'console.recovery.v2.' + hash([owner.tenant, owner.user, request.id, request.requestId])
    let raw = await store.read(name)
    if (!mode) {
      if (raw !== null) throw new AppError('REVISION_CONFLICT')
      return
    }
    const scope = hash([owner, request.input, context, ...(request.lookupId ? [request.lookupId] : [])])
    const creating = mode === 'start' || mode === 'pause'
    if (creating !== (raw === null)) throw new AppError('REVISION_CONFLICT')
    let row: Row = raw === null
      ? { scope, status: 'ready', expiresAt: new Date(Date.now() + 86400000).toISOString(),
        completed: [], receipts: [] }
      : open(key, name, raw)
    if (row.scope !== scope) throw new AppError('DENIED')

    function progress(status?: 'paused' | 'complete'): Progress {
      const state = row.pending ? 'unknown' : row.status === 'complete' ? 'complete'
        : Date.parse(row.expiresAt) <= Date.now() ? 'expired' : row.status
      return {
        status: status ?? state, expiresAt: row.expiresAt,
        ...(!status && row.pending && { pending: row.pending }),
        completed: row.completed.map(step => step.id),
      }
    }
    async function save(next: Row) {
      const encoded = seal(key, name, next)
      if (await store.compareAndSwap(name, raw, encoded) !== true) throw new AppError('REVISION_CONFLICT')
      raw = encoded
      row = next
    }
    function ensureReady() {
      if (progress().status !== 'ready') throw new AppError('REVISION_CONFLICT')
    }
    if (mode !== 'status') {
      if (!creating && !['paused', 'ready'].includes(progress().status)) throw new AppError('REVISION_CONFLICT')
      await save({ ...row, status: 'ready' })
      receipts.push(...row.receipts)
    }
    // Replay control flow deterministically. Revalidate fresh retrievals before
    // using any downstream output, including when the original route was empty.
    async function verify(id: string, result: unknown) {
      ensureReady()
      const previous = row.completed.find(step => step.id === id)
      const fingerprint = hash(result)
      if (previous) {
        if (previous.hash !== fingerprint) throw new AppError('DENIED')
        return
      }
      await save({ ...row, completed: [...row.completed, { id, hash: fingerprint }] })
    }
    async function effect(id: string, input: string, execute: () => Promise<string>, check: () => Promise<void>) {
      ensureReady()
      const previous = row.completed.find(step => step.id === id)
      const fingerprint = hash(input)
      if (previous) {
        if (previous.hash !== fingerprint || !previous.output) throw new AppError('DENIED')
        return previous.output
      }
      await save({ ...row, pending: id })
      try {
        await check()
      } catch (error) {
        // No dispatch yet. Keep this boundary resumable even after a timeout.
        await save({ ...row, pending: undefined })
        throw error
      }
      const output = await execute()
      if (typeof output !== 'string' || !output.trim() || output.length > 16000)
        throw new AppError('INVALID_OUTPUT')
      await save({ ...row, pending: undefined, receipts: [...receipts],
        completed: [...row.completed, { id, hash: fingerprint, output }] })
      return output
    }
    return {
      progress, effect, verify,
      hasOutput: (id: string) => row.completed.some(step => step.id === id && !!step.output),
      pause: async () => {
        if (row.pending !== '@commit') throw new AppError('REVISION_CONFLICT')
        await save({ ...row, status: 'paused', pending: undefined })
      },
      claimCommit: async () => { ensureReady(); await save({ ...row, pending: '@commit' }) },
      assertCommit: () => {
        if (row.pending !== '@commit' || Date.parse(row.expiresAt) <= Date.now())
          throw new AppError('REVISION_CONFLICT')
      },
      cancelCommit: () => save({ ...row, pending: undefined }),
      complete: () => save({ ...row, status: 'complete', pending: undefined, receipts: [],
        completed: row.completed.map(({ id, hash }) => ({ id, hash })) }),
    }
  }
}
