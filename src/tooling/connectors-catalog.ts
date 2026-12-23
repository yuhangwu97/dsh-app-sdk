import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'

/** Official DSH connector bundle ids, in the official catalog order. */
export const CONNECTOR_IDS = [
  'feishu',
  'wecom',
  'dingtalk',
  'tencent-meeting',
  'notion',
  'tencent-docs',
  'linear',
] as const

export type ConnectorId = (typeof CONNECTOR_IDS)[number]

const CONNECTOR_PACKAGES: Record<ConnectorId, string> = {
  feishu: '@deepseek-ai/dsh-feishu',
  wecom: '@deepseek-ai/dsh-wecom',
  dingtalk: '@deepseek-ai/dsh-dingtalk',
  'tencent-meeting': '@deepseek-ai/dsh-tencent-meeting',
  notion: '@deepseek-ai/dsh-notion',
  'tencent-docs': '@deepseek-ai/dsh-tencent-docs',
  linear: '@deepseek-ai/dsh-linear',
}

export const CONNECTOR_PIN = '0.3.0-rc.4'
export const CONNECTOR_INSTALL_PROFILE = 'web'
export const CONNECTOR_MANIFEST_MAX_BYTES = 256 * 1024
const DEFAULT_MANIFEST = new URL('../../examples/dsh-connectors.json', import.meta.url)

const localizedText = z.strictObject({
  en: z.string().trim().min(1).max(512),
  zh: z.string().trim().min(1).max(512),
})

function installCommandFor(packageName: string, version: string): string {
  return `dsh plugin --profile ${CONNECTOR_INSTALL_PROFILE} add ${packageName}@${version}`
}

const connectorSchema = z
  .strictObject({
    id: z.enum(CONNECTOR_IDS),
    package: z.string().regex(/^@deepseek-ai\/dsh-[a-z0-9-]+$/),
    version: z.literal(CONNECTOR_PIN),
    title: localizedText,
    description: localizedText,
    capabilities: z.array(z.string().trim().min(1).max(80)).min(1).max(16),
    kind: z.literal('connector-bundle'),
    appRuntimePreset: z.literal(false),
    requiresDshProfile: z.literal(true),
    install: z.string().trim().min(1).max(256),
    docsUrl: z.string().url().max(512),
    notes: z.string().trim().min(1).max(1024),
  })
  .superRefine((entry, ctx) => {
    if (entry.package !== CONNECTOR_PACKAGES[entry.id])
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Connector package does not match its id',
        path: ['package'],
      })
    if (entry.install !== installCommandFor(entry.package, entry.version))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Connector install command does not match its package pin',
        path: ['install'],
      })
  })

export type ConnectorEntry = z.infer<typeof connectorSchema>

/** Strict schema for the shipped official connector catalog (exactly seven pinned entries). */
export const connectorManifest = z.array(connectorSchema).length(CONNECTOR_IDS.length)

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid connector catalog')
}

function invalidQuery(): never {
  throw new AppError('INVALID_INPUT', 'Invalid connector query')
}

/** Validate raw catalog data; duplicate/missing ids or packages fail closed. */
export function parseConnectorManifest(value: unknown): ConnectorEntry[] {
  const parsed = connectorManifest.safeParse(value)
  if (!parsed.success) invalid()
  const ids = new Set<string>()
  const packages = new Set<string>()
  for (const entry of parsed.data) {
    if (ids.has(entry.id) || packages.has(entry.package)) invalid()
    ids.add(entry.id)
    packages.add(entry.package)
  }
  for (const id of CONNECTOR_IDS) if (!ids.has(id)) invalid()
  return structuredClone(parsed.data) as ConnectorEntry[]
}

function manifestPath(file?: string | URL): string {
  const source =
    file ?? (process.env.DSH_CONNECTORS_MANIFEST?.trim() || DEFAULT_MANIFEST)
  if (source instanceof URL) {
    if (source.protocol !== 'file:' || source.host || source.search || source.hash) invalid()
    return fileURLToPath(source)
  }
  if (
    typeof source !== 'string' ||
    !source.trim() ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ||
    /^[\\/]{2}/.test(source)
  )
    invalid()
  return resolve(source)
}

async function readBoundedFile(file?: string | URL): Promise<string> {
  let handle: FileHandle | undefined
  try {
    handle = await open(
      manifestPath(file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const info = await handle.stat()
    if (!info.isFile() || info.size > CONNECTOR_MANIFEST_MAX_BYTES) invalid()
    const buffer = Buffer.alloc(CONNECTOR_MANIFEST_MAX_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > CONNECTOR_MANIFEST_MAX_BYTES) invalid()
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
    } catch {
      return invalid()
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    return invalid()
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Read and validate the official connector catalog from a bounded regular file.
 * Defaults to the shipped `examples/dsh-connectors.json` (or `DSH_CONNECTORS_MANIFEST`).
 */
export async function readConnectorCatalog(file?: string | URL): Promise<ConnectorEntry[]> {
  let raw: string
  try {
    raw = await readBoundedFile(file)
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid()
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    invalid()
  }
  return parseConnectorManifest(value)
}

function queryTerm(query: string): string {
  if (typeof query !== 'string' || query.length > 128 || /[\u0000-\u001f\u007f]/.test(query))
    invalidQuery()
  return query.trim().toLowerCase()
}

/** Search official connectors by id, package, localized title/description, capability or notes. */
export async function searchConnectors(
  query = '',
  options: { manifest?: string | URL } = {},
): Promise<ConnectorEntry[]> {
  const term = queryTerm(query)
  const entries = await readConnectorCatalog(options.manifest)
  if (!term) return entries
  return entries.filter((entry) =>
    [
      entry.id,
      entry.package,
      `${entry.package}@${entry.version}`,
      entry.title.en,
      entry.title.zh,
      entry.description.en,
      entry.description.zh,
      ...entry.capabilities,
      entry.notes,
    ]
      .join(' ')
      .toLowerCase()
      .includes(term),
  )
}

/** Resolve one official connector by id, package, or exact package@version pin. */
export async function connectorEntry(
  key: string,
  options: { manifest?: string | URL } = {},
): Promise<ConnectorEntry> {
  if (typeof key !== 'string' || key.length > 214 || /[\u0000-\u001f\u007f]/.test(key))
    invalidQuery()
  const value = key.trim()
  if (!value) invalidQuery()
  const entries = await readConnectorCatalog(options.manifest)
  const match = entries.find(
    (entry) =>
      entry.id === value ||
      entry.package === value ||
      `${entry.package}@${entry.version}` === value,
  )
  if (!match) throw new AppError('INVALID_INPUT', 'Choose an exact connector from connectors list')
  return match
}

/** Return the fixed DSH profile install command for a validated connector; never executes it. */
export function connectorInstallCommand(
  entry: Pick<ConnectorEntry, 'package' | 'version'>,
): string {
  const valid =
    entry !== null &&
    typeof entry === 'object' &&
    typeof entry.package === 'string' &&
    Object.values(CONNECTOR_PACKAGES).includes(entry.package) &&
    entry.version === CONNECTOR_PIN
  if (!valid) invalid()
  return installCommandFor(entry.package, entry.version)
}

export const connectorsUsage = 'connectors list [term] [--json]'

/** Run one `dsh-app connectors` subcommand (`list [term] [--json]`). */
export async function connectorsCommand(
  args: readonly string[],
  options: { manifest?: string | URL; json?: boolean } = {},
): Promise<unknown> {
  const normalized = args.filter((arg) => arg !== '--json')
  if (!normalized.length || normalized[0] === '--help') return { usage: connectorsUsage }
  if (normalized[0] !== 'list') throw new AppError('INVALID_INPUT', connectorsUsage)
  const rest = normalized.slice(1)
  if (rest.length > 1 || rest.some((arg) => arg.startsWith('-')))
    throw new AppError('INVALID_INPUT', connectorsUsage)
  const connectors = await searchConnectors(
    rest[0] ?? '',
    options.manifest !== undefined ? { manifest: options.manifest } : {},
  )
  return { connectors }
}
