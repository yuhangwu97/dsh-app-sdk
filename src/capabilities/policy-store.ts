import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { AppError } from '../contracts/errors.js'
import { parseCapabilityPolicy } from './policy.js'
import type { CapabilityPolicy } from './types.js'

const MAX_POLICY_BYTES = 256 * 1024

/** One validated policy revision. `revision` is null only for a missing policy. */
export interface CapabilityPolicySnapshot {
  policy: CapabilityPolicy
  revision: string | null
}

/**
 * Shared policy source for capability checks. `write` is an optimistic
 * compare-and-swap: `expectedRevision` is the revision read before editing and
 * must match the current revision (null means the policy must not exist yet).
 */
export interface CapabilityPolicyStore {
  read(): Promise<CapabilityPolicySnapshot>
  write(policy: CapabilityPolicy, expectedRevision: string | null): Promise<CapabilityPolicySnapshot>
}

const emptyPolicy = (): CapabilityPolicy => ({ version: 1 })
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability policy')
}

async function readRaw(file: string): Promise<{ raw: string; revision: string } | null> {
  let stat
  try {
    stat = await lstat(file)
  } catch (error) {
    if (missing(error)) return null
    invalid()
  }
  // Reject symlinks and special files rather than following them to arbitrary paths.
  if (!stat.isFile() || stat.size > MAX_POLICY_BYTES) invalid()
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    invalid()
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_POLICY_BYTES) invalid()
  return { raw, revision: sha256(Buffer.from(raw, 'utf8')) }
}

function parse(raw: string): CapabilityPolicy {
  try {
    return parseCapabilityPolicy(JSON.parse(raw))
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid()
  }
}

/**
 * File-backed capability policy for a single process/administrator path.
 *
 * Revision is the SHA-256 of the exact stored bytes. A missing file is the empty
 * policy with a null revision. Writes are serialized in this process and replaced
 * atomically with a 0600 temp file + rename. For multiple gateway nodes use the
 * PostgreSQL store in ./postgres.ts; a file store alone cannot CAS across hosts.
 */
export function createFileCapabilityPolicyStore(file: string): CapabilityPolicyStore {
  if (typeof file !== 'string' || !file.trim()) invalid()
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => {})
    return next
  }
  return Object.freeze({
    async read() {
      const current = await readRaw(file)
      if (current === null) return { policy: emptyPolicy(), revision: null }
      return { policy: parse(current.raw), revision: current.revision }
    },
    write(policy: CapabilityPolicy, expectedRevision: string | null) {
      const parsed = parseCapabilityPolicy(policy)
      if (expectedRevision !== null && (typeof expectedRevision !== 'string' || !expectedRevision.trim()))
        invalid()
      return serial(async () => {
        const current = await readRaw(file)
        const revision = current?.revision ?? null
        if (expectedRevision !== revision)
          throw new AppError('REVISION_CONFLICT', 'capability policy')
        try {
          await mkdir(dirname(file), { recursive: true })
        } catch {
          invalid()
        }
        const currentStat = await lstat(file).catch(error => {
          if (missing(error)) return null
          throw error
        })
        if (currentStat !== null && !currentStat.isFile()) invalid()
        const body = JSON.stringify(parsed) + '\n'
        const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
        try {
          await writeFile(temp, body, { mode: 0o600, flag: 'wx' })
          await rename(temp, file)
        } catch (error) {
          await unlink(temp).catch(() => {})
          if (error instanceof AppError) throw error
          invalid()
        }
        return { policy: parsed, revision: sha256(Buffer.from(body, 'utf8')) }
      })
    },
  })
}

/**
 * In-memory policy store for tests and single-process examples. Revision is the
 * SHA-256 of the parsed policy JSON.
 */
export function createMemoryCapabilityPolicyStore(
  initial?: CapabilityPolicy,
): CapabilityPolicyStore {
  let current: CapabilityPolicy | null =
    initial === undefined ? null : parseCapabilityPolicy(initial)
  let revision: string | null =
    current === null ? null : sha256(JSON.stringify(current))
  return Object.freeze({
    async read() {
      return { policy: structuredClone(current ?? emptyPolicy()), revision }
    },
    async write(policy: CapabilityPolicy, expectedRevision: string | null) {
      const parsed = parseCapabilityPolicy(policy)
      if (expectedRevision !== revision)
        throw new AppError('REVISION_CONFLICT', 'capability policy')
      current = parsed
      revision = sha256(JSON.stringify(parsed))
      return { policy: structuredClone(current), revision }
    },
  })
}
