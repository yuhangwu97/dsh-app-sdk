import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { AppError } from '../contracts/errors.js'

/** Host-reviewed local config bound. Keep the same limit as runtime/extensions.ts. */
export const EXTENSION_CONFIG_MAX_BYTES = 1024 * 1024
export const EXTENSION_CONFIG_KEYS = ['version', 'skills', 'plugins', 'manifests', 'mcp'] as const

const unreadable = (): never => {
  throw new AppError('INVALID_INPUT', 'Expected a readable dsh.extensions.json up to 1 MiB')
}
const invalid = (detail = 'Invalid dsh.extensions.json'): never => {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Read one bounded, strict JSON object. Callers own schema validation and key policy. */
export async function loadRawExtensionConfig(file: string): Promise<Record<string, unknown>> {
  if (typeof file !== 'string' || !file.trim()) invalid('Expected a local dsh.extensions.json path')
  let handle: FileHandle | undefined
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > EXTENSION_CONFIG_MAX_BYTES) throw Error()
    const buffer = Buffer.alloc(EXTENSION_CONFIG_MAX_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > EXTENSION_CONFIG_MAX_BYTES) throw Error()
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)))
    if (!isPlainRecord(value)) throw Error()
    return value
  } catch {
    throw unreadable()
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Replace the config atomically with an owner-only file. Never leaves a partial write behind. */
export async function saveRawExtensionConfig(
  file: string,
  data: Record<string, unknown>,
): Promise<void> {
  if (typeof file !== 'string' || !file.trim()) invalid('Expected a local dsh.extensions.json path')
  if (!isPlainRecord(data)) invalid('Expected an extension configuration object')
  let body: string
  try {
    body = JSON.stringify(data, null, 2) + '\n'
  } catch {
    throw invalid('Expected a JSON-serializable extension configuration')
  }
  const target = resolve(file)
  const directory = dirname(target)
  const temporary = join(
    directory,
    '.' + basename(target) + '.' + process.pid + '.' + randomUUID() + '.tmp',
  )
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(temporary, body, { flag: 'wx', mode: 0o600 })
    await rename(temporary, target)
  } catch {
    await unlink(temporary).catch(() => {})
    throw invalid('Could not write dsh.extensions.json')
  }
}

/** How long one update waits for a concurrent writer before failing closed. */
export const EXTENSION_CONFIG_LOCK_WAIT_MS = 2_000
/** A lock file older than this is treated as left behind by a crashed writer. */
export const EXTENSION_CONFIG_LOCK_STALE_MS = 30_000
const LOCK_RETRY_MS = 20

type ExtensionConfigUpdater = (
  current: Record<string, unknown> | undefined,
) => Record<string, unknown> | Promise<Record<string, unknown>>

/** Create the exclusive `<config>.lock` file; returns an idempotent release function. */
async function acquireConfigLock(target: string): Promise<() => Promise<void>> {
  const lock = target + '.lock'
  const deadline = Date.now() + EXTENSION_CONFIG_LOCK_WAIT_MS
  for (;;) {
    try {
      const handle = await open(lock, 'wx', 0o600)
      await handle.close().catch(() => {})
      let released = false
      return async () => {
        if (released) return
        released = true
        await unlink(lock).catch(() => {})
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST')
        return invalid('Could not lock dsh.extensions.json')
      // Remove a lock left behind by a crashed writer; never follow a symlink lock.
      try {
        const info = await lstat(lock)
        const stale = !info.isFile() || Date.now() - info.mtimeMs > EXTENSION_CONFIG_LOCK_STALE_MS
        if (stale) {
          const removed = await unlink(lock).then(() => true, () => false)
          if (removed) continue
        }
      } catch {
        continue // The lock vanished; retry immediately.
      }
      if (Date.now() >= deadline)
        return invalid('dsh.extensions.json is locked by another update; retry')
      await delay(LOCK_RETRY_MS)
    }
  }
}

/**
 * Apply one update to `dsh.extensions.json` under an exclusive lock file
 * (`<config>.lock`, created with `wx`). Slow work (skill loading, MCP probing, plugin
 * installation) belongs BEFORE this call: only the re-read + validate + atomic save
 * critical section runs under the lock, so concurrent updates cannot drop each other's
 * entries. The updater receives the latest parsed config (`undefined` when the file
 * does not exist yet) and returns the complete next config; its output is validated
 * and written atomically. The lock is released on every path, and a lock older than
 * the stale window is cleaned up so a crashed writer cannot block updates forever.
 */
export async function updateRawExtensionConfig(
  file: string,
  update: ExtensionConfigUpdater,
): Promise<Record<string, unknown>> {
  if (typeof file !== 'string' || !file.trim()) invalid('Expected a local dsh.extensions.json path')
  if (typeof update !== 'function') invalid('Expected an extension configuration updater')
  const target = resolve(file)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const release = await acquireConfigLock(target)
  try {
    let missing = false
    try {
      await lstat(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') missing = true
      else return invalid('Could not read dsh.extensions.json')
    }
    let current: Record<string, unknown> | undefined
    if (!missing) current = await loadRawExtensionConfig(target)
    const next = await update(current)
    if (!isPlainRecord(next)) invalid('Expected an extension configuration object')
    await saveRawExtensionConfig(target, next)
    return next
  } finally {
    await release()
  }
}
