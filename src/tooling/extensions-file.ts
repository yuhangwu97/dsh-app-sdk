import { constants } from 'node:fs'
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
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
