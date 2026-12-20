import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { modelCostValidation as fields } from './budget.js'

/** Trusted host configuration. Use a dedicated private POSIX directory and a
 * separate, deployment-specific 32-byte MAC key held outside the journal. */
export type ObservationJournalConfig = Readonly<{ directory: string; key: Buffer }>
const record = z.strictObject({ charge: fields.label, observation: fields.observation })
type Record = z.infer<typeof record>
type Candidate = { path: string; value: Record; modified: number }
const batchSize = 64
const maxBytes = 8192
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

// The immutable PostgreSQL reservation already exists. A journal entry can
// only complete its observation, never create a reservation or settle a bill.
export function observationJournal<T>(options: ObservationJournalConfig, scope: string,
  apply: (charge: string, observation: Record['observation']) => Promise<T>) {
  if (!options || typeof options.directory !== 'string' || !isAbsolute(options.directory) ||
      !Buffer.isBuffer(options.key) || options.key.length !== 32 || !process.getuid)
    throw new AppError('INVALID_INPUT')
  const { directory } = options
  const key = Buffer.from(options.key)
  const owner = process.getuid()
  const prefix = 'dsh-meter-v1-' + createHash('sha256').update(scope).digest('hex') + '-'
  const mac = (bytes: Buffer) => createHmac('sha256', key).update(prefix).update(bytes).digest()

  async function ready() {
    try {
      const stat = await lstat(directory)
      if (!stat.isDirectory() || stat.uid !== owner || (stat.mode & 0o7777) !== 0o700 ||
          await realpath(directory) !== directory) throw new Error()
      await access(directory, constants.W_OK | constants.R_OK | constants.X_OK)
    } catch { throw new AppError('NOT_CONFIGURED', 'Check model observation directory') }
  }

  async function stage(value: Record) {
    await ready()
    const bytes = Buffer.from(JSON.stringify(value))
    if (bytes.length > maxBytes) throw new AppError('INVALID_INPUT')
    const path = join(directory, prefix + mac(bytes).toString('hex') + '.json')
    const temporary = join(directory, '.' + randomUUID() + '.tmp')
    const dir = await open(directory, flags | constants.O_DIRECTORY)
    try {
      const file = await open(temporary, 'wx', 0o600)
      try {
        try {
          await file.writeFile(bytes)
          await file.sync()
        } finally { await file.close() }
        // Identical records share a name. Different evidence cannot replace it.
        await rename(temporary, path)
        await dir.sync()
        return path
      } catch (error) {
        await unlink(temporary).catch(() => {})
        throw error
      }
    } finally { await dir.close() }
  }

  async function read(path: string, tag: string) {
    const file = await open(path, flags)
    try {
      const stat = await file.stat()
      // Another host can acknowledge this inode between open and fstat.
      if (stat.nlink === 0) return
      if (!stat.isFile() || stat.uid !== owner || (stat.mode & 0o7177) || stat.nlink !== 1 ||
          stat.size < 1 || stat.size > maxBytes) throw new AppError('INVALID_INPUT')
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null)
        if (!bytesRead) throw new AppError('INVALID_INPUT')
        offset += bytesRead
      }
      if (!timingSafeEqual(mac(bytes), Buffer.from(tag, 'hex'))) throw new AppError('INVALID_INPUT')
      return { path, value: record.parse(JSON.parse(bytes.toString('utf8'))), modified: stat.mtimeMs }
    } finally { await file.close() }
  }

  async function acknowledge(path: string) {
    // A second worker or a crash can leave an already committed entry visible.
    // The SQL row lock makes re-observation of identical evidence harmless.
    try { await unlink(path); return true }
    catch (error) {
      if (!missing(error)) throw new AppError('RUNTIME_FAILED', 'Model observation cleanup failed')
      return false
    }
  }

  async function* entries() {
    await ready()
    for await (const file of await opendir(directory)) {
      if (!file.name.startsWith(prefix)) continue
      const tag = file.name.slice(prefix.length).match(/^([0-9a-f]{64})\.json$/)?.[1]
      const path = join(directory, file.name)
      let candidate: Candidate | undefined
      try {
        if (!tag) throw new AppError('INVALID_INPUT')
        candidate = await read(path, tag)
      } catch (error) {
        if (missing(error)) continue
        // Invalid names and unverifiable records still count. A peer may
        // have removed the entry while we were reading it.
        let modified: number
        try { modified = (await lstat(path)).mtimeMs }
        catch (error) {
          if (missing(error)) continue
          throw new AppError('RUNTIME_FAILED')
        }
        yield { path, value: null, modified }
        continue
      }
      if (candidate) yield candidate
    }
  }

  // The host must stop the original worker before confirming interruption.
  // Check the full scope outside the SQL transaction, including deferred files.
  async function assertNoEvidence(charge: string) {
    for await (const { value } of entries()) {
      if (!value) throw new AppError('INSUFFICIENT_EVIDENCE')
      if (value.charge === charge) throw new AppError('REVISION_CONFLICT')
    }
  }

  let cursor = ''
  function recover(): Promise<{ recovered: number; rejected: number }>
  function recover(options: { details: true }): Promise<{
    recovered: number; rejected: number; pending: number; oldestAgeMs: number | null
    rejection: { invalid: number; missing: number; conflict: number }
  }>
  async function recover(options?: { details: true }) {
    const rejection = { invalid: 0, missing: 0, conflict: 0 }
    let recovered = 0, pending = 0, oldest = Infinity
    function retain(modified: number) {
      pending++
      oldest = Math.min(oldest, modified)
    }
    // Directory order is unspecified. Keep only one bounded batch sorted
    // after the cursor, wrapping once. A persistent conflict consumes a SQL
    // attempt but cannot monopolise the next batch.
    const batch: Candidate[] = []
    const after = cursor
    for await (const entry of entries()) {
      if (!entry.value) {
        rejection.invalid++
        retain(entry.modified)
        continue
      }
      const ahead = entry.path > after
      const index = batch.findIndex(item =>
        (item.path > after) === ahead ? entry.path < item.path : ahead)
      if (index === -1) batch.push(entry)
      else batch.splice(index, 0, entry)
      if (batch.length > batchSize) retain(batch.pop()!.modified)
    }
    for (const { path, value, modified } of batch) {
      cursor = path
      try { await apply(value.charge, value.observation) }
      catch (error) {
        if (error instanceof AppError && error.code === 'MISSING_RECEIPT') rejection.missing++
        else if (error instanceof AppError && error.code === 'REVISION_CONFLICT') rejection.conflict++
        else throw error
        retain(modified)
        continue
      }
      if (await acknowledge(path)) recovered++
    }
    const rejected = rejection.invalid + rejection.missing + rejection.conflict
    const oldestAgeMs = pending ? Math.max(0, Math.floor(Date.now() - oldest)) : null
    return { recovered, rejected, ...(options?.details && { pending, oldestAgeMs, rejection }) }
  }

  async function observe(charge: string, observation: Record['observation']) {
    const value = record.parse({ charge, observation })
    let path: string
    try { path = await stage(value) }
    catch {
      // The provider has already responded. Still attempt to record its
      // evidence in PostgreSQL, but do not advance the business workflow.
      await apply(charge, value.observation)
      throw new AppError('RUNTIME_FAILED', 'Model observation staging failed')
    }
    // Keep the live, already-paid response only in memory during a brief
    // failover. On timeout leave recovery to the journal, never resend it.
    const deadline = performance.now() + 35_000
    async function persist() {
      for (;;) {
        try { return await apply(charge, value.observation) }
        catch (error) {
          if (!(error instanceof AppError && ['TENANT_BUSY', 'RUNTIME_FAILED'].includes(error.code))) throw error
          if (performance.now() + 500 >= deadline) throw error
          await new Promise(resolve => setTimeout(resolve, 500))
        }
      }
    }
    let timer: NodeJS.Timeout | undefined
    try {
      const row = await Promise.race([persist(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AppError('TENANT_BUSY')), 35_000)
      })])
      await acknowledge(path)
      return row
    } finally { clearTimeout(timer) }
  }

  return { ready, observe, recover, assertNoEvidence }
}
