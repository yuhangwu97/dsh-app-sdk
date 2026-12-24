// Local plugin install registry + previous-version snapshots for explicit rollback.
// `plugins.json` and `.dsh-plugins/` remain the source of truth; this bounded
// sidecar records installs and keeps the previous store copy + manifest row so
// `plugins rollback <id> --trust` can restore it without any network access.
import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { manifest, validateEntries, type Entry } from '../../contracts/plugin.js'

const fields = manifest.element.shape
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const shaBytes = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export const REGISTRY_VERSION = 1 as const
export const REGISTRY_MAX_BYTES = 256 * 1024
export const REGISTRY_MAX_PLUGINS = 128
export const REGISTRY_HISTORY_LIMIT = 10
export const SNAPSHOT_MAX_FILES = 2048
export const SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024
const SNAPSHOT_MANIFEST_MAX_BYTES = 2 * 1024 * 1024

const CONFLICT = 'Check plugins.json, dependency versions and concurrent edits'
const REGISTRY_CORRUPT = 'Plugin install registry is corrupt or unreadable'
const SNAPSHOT_CORRUPT = 'Previous plugin snapshot is missing or corrupt'
const NO_PREVIOUS = 'No previous plugin version recorded'
const NO_STORE = 'Previous plugin version has no local store snapshot; reinstall it with plugins install'
const TOO_LARGE = 'Previous plugin store is too large to snapshot'
const MISMATCH = 'Plugin install registry does not match plugins.json'

const conflict = () => new AppError('PLUGIN_CONFLICT', CONFLICT)
const registryCorrupt = () => new AppError('INVALID_INPUT', REGISTRY_CORRUPT)
const snapshotCorrupt = () => new AppError('INVALID_INPUT', SNAPSHOT_CORRUPT)
const mismatch = () => new AppError('INVALID_INPUT', MISMATCH)

const kindSchema = z.enum(['manifest', 'package', 'community'])
export type PluginInstallKind = z.infer<typeof kindSchema>

const installedAtSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)

const selectorSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      !/[\s\u0000-\u001f\u007f]/.test(value) &&
      !value.startsWith('/') &&
      !value.startsWith('\\') &&
      !/^[A-Za-z]:/.test(value) &&
      !value.includes('://') &&
      !value.startsWith('file:') &&
      !value.split(/[\\/]/).includes('..') &&
      (value.startsWith('github:') ||
        /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(
          value,
        )),
  )

const snapshotRefSchema = z
  .string()
  .regex(/^\.rollback\/[a-zA-Z][a-zA-Z0-9_-]{0,63}\/[0-9a-f]{64}$/)

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/)

const previousSchema = z.strictObject({
  version: fields.version,
  package: fields.package,
  selector: selectorSchema,
  installedAt: installedAtSchema,
  snapshot: snapshotRefSchema,
})

const historySchema = z.strictObject({
  action: z.enum(['install', 'rollback']),
  package: fields.package,
  version: fields.version,
  selector: selectorSchema,
  kind: kindSchema,
  installedAt: installedAtSchema,
})

const recordSchema = z.strictObject({
  id: fields.id,
  package: fields.package,
  version: fields.version,
  selector: selectorSchema,
  kind: kindSchema,
  trust: z.literal(true),
  installedAt: installedAtSchema,
  tools: z.array(fields.id).max(1024),
  previous: previousSchema.optional(),
  history: z.array(historySchema).max(REGISTRY_HISTORY_LIMIT),
})

const registrySchema = z.strictObject({
  version: z.literal(REGISTRY_VERSION),
  plugins: z.array(recordSchema).max(REGISTRY_MAX_PLUGINS),
})

function safeRelativePath(value: string) {
  if (typeof value !== 'string' || !value.length || value.length > 512) return false
  if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return false
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

const snapshotFileSchema = z.strictObject({
  path: z.string().refine(safeRelativePath),
  size: z.number().int().min(0).max(SNAPSHOT_MAX_BYTES),
  sha256: digestSchema,
})

const snapshotManifestSchema = z.strictObject({
  version: z.literal(1),
  ref: snapshotRefSchema,
  digest: digestSchema,
  record: recordSchema,
  row: manifest.element,
  store: z
    .union([
      z.null(),
      z.strictObject({
        hash: digestSchema,
        selector: selectorSchema,
        files: z.array(snapshotFileSchema).max(SNAPSHOT_MAX_FILES),
      }),
    ])
    .refine(
      (store) =>
        store === null ||
        store.files.reduce((total, file) => total + file.size, 0) <= SNAPSHOT_MAX_BYTES,
    ),
})

type SnapshotManifest = z.infer<typeof snapshotManifestSchema>
export type RegistryRecord = z.infer<typeof recordSchema>
export type Registry = z.infer<typeof registrySchema>
export type RegistryHistoryEntry = z.infer<typeof historySchema>

export interface RegistryState {
  registry: Registry
  raw: string | null
}

export function registryFile(project: string) {
  return join(project, '.dsh-plugins', 'registry.v1.json')
}

/** Read the bounded registry sidecar. Missing means empty; anything else fails closed. */
export async function readRegistry(project: string = process.cwd()): Promise<RegistryState> {
  const file = registryFile(project)
  try {
    const info = await lstat(file)
    if (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o777) !== 0o600)
      throw registryCorrupt()
    if (info.size > REGISTRY_MAX_BYTES) throw registryCorrupt()
    const bytes = await readFile(file)
    if (bytes.byteLength > REGISTRY_MAX_BYTES) throw registryCorrupt()
    const raw = bytes.toString('utf8')
    const parsed = registrySchema.safeParse(JSON.parse(raw))
    if (!parsed.success) throw registryCorrupt()
    return { registry: parsed.data, raw }
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { registry: { version: REGISTRY_VERSION, plugins: [] }, raw: null }
    throw registryCorrupt()
  }
}

async function writeRegistry(project: string, state: RegistryState, next: Registry) {
  const parsed = registrySchema.safeParse(next)
  if (!parsed.success) throw registryCorrupt()
  const text = JSON.stringify(parsed.data, null, 2) + '\n'
  if (Buffer.byteLength(text) > REGISTRY_MAX_BYTES) throw registryCorrupt()
  const folder = join(project, '.dsh-plugins')
  const existing = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) throw conflict()
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const ignore = join(folder, '.gitignore')
  try {
    await writeFile(ignore, '*\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  // Re-read under the caller's install lock before replacing: a changed or corrupt
  // registry must never be overwritten by an older view.
  const current = await readRegistry(project)
  if (current.raw !== state.raw) throw conflict()
  const temp = registryFile(project) + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
    await rename(temp, registryFile(project))
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw conflict()
    throw new AppError('INVALID_INPUT', 'Could not write plugin install registry')
  } finally {
    await unlink(temp).catch(() => {})
  }
}

function recordDigest(record: Pick<RegistryRecord, 'id' | 'package' | 'version' | 'selector' | 'kind' | 'trust' | 'installedAt' | 'tools'>) {
  return sha(
    JSON.stringify([
      record.id,
      record.package,
      record.version,
      record.selector,
      record.kind,
      record.trust,
      record.installedAt,
      record.tools,
    ]),
  )
}

function rowSelector(row: Entry) {
  return row.community ?? row.package + '@' + row.version
}

function snapshotPath(project: string, ref: string) {
  if (!snapshotRefSchema.safeParse(ref).success) throw snapshotCorrupt()
  return join(project, '.dsh-plugins', ref)
}

function storeDirectory(project: string, selector: string) {
  return join(project, '.dsh-plugins', sha(selector))
}

async function copyStoreFiles(
  source: string,
  destination: string,
  files: { path: string; size: number; sha256: string }[],
  current: string,
  total: { value: number },
): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const full = join(source, entry.name)
    const rel = current ? current + '/' + entry.name : entry.name
    if (!safeRelativePath(rel)) throw snapshotCorrupt()
    const info = await lstat(full)
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      await mkdir(join(destination, entry.name), { recursive: true, mode: 0o700 })
      await copyStoreFiles(full, join(destination, entry.name), files, rel, total)
      continue
    }
    if (!info.isFile()) throw snapshotCorrupt()
    if (files.length >= SNAPSHOT_MAX_FILES || total.value + info.size > SNAPSHOT_MAX_BYTES)
      throw new AppError('INVALID_INPUT', TOO_LARGE)
    const bytes = await readFile(full)
    if (bytes.byteLength !== info.size || bytes.byteLength > SNAPSHOT_MAX_BYTES)
      throw snapshotCorrupt()
    total.value += bytes.byteLength
    await writeFile(join(destination, entry.name), bytes, { flag: 'wx', mode: 0o600 })
    files.push({ path: rel, size: bytes.byteLength, sha256: shaBytes(bytes) })
  }
}

async function verifySnapshotStore(project: string, snapshotDir: string, manifest: SnapshotManifest) {
  const storeDir = join(snapshotDir, 'store')
  const info = await lstat(storeDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!manifest.store) {
    if (info) throw snapshotCorrupt()
    return
  }
  if (!info || info.isSymbolicLink() || !info.isDirectory()) throw snapshotCorrupt()
  if (manifest.store.hash !== sha(manifest.store.selector)) throw snapshotCorrupt()
  if (manifest.store.selector !== manifest.record.selector) throw snapshotCorrupt()
  const expected = new Map(manifest.store.files.map((file) => [file.path, file]))
  let count = 0
  let total = 0
  async function walk(dir: string, current: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = current ? current + '/' + entry.name : entry.name
      const item = await lstat(full)
      if (item.isSymbolicLink()) throw snapshotCorrupt()
      if (item.isDirectory()) {
        await walk(full, rel)
        continue
      }
      if (!item.isFile()) throw snapshotCorrupt()
      const declared = expected.get(rel)
      if (!declared) throw snapshotCorrupt()
      const bytes = await readFile(full)
      if (
        bytes.byteLength !== declared.size ||
        bytes.byteLength !== item.size ||
        shaBytes(bytes) !== declared.sha256
      )
        throw snapshotCorrupt()
      expected.delete(rel)
      count += 1
      total += bytes.byteLength
      if (count > SNAPSHOT_MAX_FILES || total > SNAPSHOT_MAX_BYTES) throw snapshotCorrupt()
    }
  }
  await walk(storeDir, '')
  if (expected.size) throw snapshotCorrupt()
}

async function verifySnapshot(project: string, ref: string): Promise<SnapshotManifest> {
  const snapshotDir = snapshotPath(project, ref)
  const info = await lstat(snapshotDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info || info.isSymbolicLink() || !info.isDirectory()) throw snapshotCorrupt()
  const manifestFile = join(snapshotDir, 'manifest.json')
  const manifestInfo = await lstat(manifestFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (
    !manifestInfo ||
    manifestInfo.isSymbolicLink() ||
    !manifestInfo.isFile() ||
    manifestInfo.size > SNAPSHOT_MANIFEST_MAX_BYTES
  )
    throw snapshotCorrupt()
  let parsed: SnapshotManifest
  try {
    const bytes = await readFile(manifestFile)
    if (bytes.byteLength > SNAPSHOT_MANIFEST_MAX_BYTES) throw snapshotCorrupt()
    const result = snapshotManifestSchema.safeParse(JSON.parse(bytes.toString('utf8')))
    if (!result.success) throw snapshotCorrupt()
    parsed = result.data
    validateEntries([parsed.row])
  } catch (error) {
    if (error instanceof AppError) throw error
    throw snapshotCorrupt()
  }
  if (parsed.ref !== ref) throw snapshotCorrupt()
  if (recordDigest(parsed.record) !== parsed.digest) throw snapshotCorrupt()
  if (ref !== '.rollback/' + parsed.record.id + '/' + parsed.digest) throw snapshotCorrupt()
  if (
    parsed.row.id !== parsed.record.id ||
    parsed.row.package !== parsed.record.package ||
    parsed.row.version !== parsed.record.version ||
    rowSelector(parsed.row) !== parsed.record.selector ||
    parsed.record.kind !== (parsed.row.community ? 'community' : parsed.record.kind)
  )
    throw snapshotCorrupt()
  await verifySnapshotStore(project, snapshotDir, parsed)
  return parsed
}

export interface PreviousInstall {
  row: Entry
  record?: RegistryRecord
  kind: PluginInstallKind
}

export interface PreparedSnapshot {
  ref: string
  record: RegistryRecord
  created: boolean
}

/**
 * Snapshot the previous local store + manifest row before a replacement install.
 * The caller must hold the install lock. Failed installs call discardSnapshot().
 */
export async function prepareSnapshot(
  project: string,
  previous: PreviousInstall,
): Promise<PreparedSnapshot> {
  let row: Entry
  try {
    row = manifest.element.parse(previous.row)
    validateEntries([row])
  } catch {
    throw mismatch()
  }
  const selector = rowSelector(row)
  const now = new Date().toISOString()
  let record: RegistryRecord
  if (previous.record) {
    const parsed = recordSchema.safeParse(previous.record)
    if (!parsed.success) throw mismatch()
    record = parsed.data
    if (
      record.id !== row.id ||
      record.package !== row.package ||
      record.version !== row.version ||
      record.selector !== selector ||
      record.kind !== (row.community ? 'community' : record.kind)
    )
      throw mismatch()
  } else {
    const synthesized = recordSchema.safeParse({
      id: row.id,
      package: row.package,
      version: row.version,
      selector,
      kind: row.community ? 'community' : previous.kind,
      trust: true,
      installedAt: now,
      tools: [...row.tools],
      history: [],
    })
    if (!synthesized.success) throw mismatch()
    record = synthesized.data
  }
  const digest = recordDigest(record)
  const ref = '.rollback/' + record.id + '/' + digest
  const snapshotDir = snapshotPath(project, ref)
  const existing = await lstat(snapshotDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (existing) {
    const verified = await verifySnapshot(project, ref)
    return { ref, record: verified.record, created: false }
  }
  const folder = join(project, '.dsh-plugins')
  const folderInfo = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (folderInfo && (folderInfo.isSymbolicLink() || !folderInfo.isDirectory())) throw conflict()
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const rollbackRoot = join(folder, '.rollback', record.id)
  await mkdir(rollbackRoot, { recursive: true, mode: 0o700 })
  const store = storeDirectory(project, selector)
  const storeInfo = await lstat(store).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (storeInfo && (storeInfo.isSymbolicLink() || !storeInfo.isDirectory())) throw conflict()
  const stage = await mkdtemp(join(rollbackRoot, '.stage-'))
  try {
    const files: { path: string; size: number; sha256: string }[] = []
    if (storeInfo) {
      await mkdir(join(stage, 'store'), { recursive: true, mode: 0o700 })
      await copyStoreFiles(store, join(stage, 'store'), files, '', { value: 0 })
    }
    const snapshot: SnapshotManifest = {
      version: 1,
      ref,
      digest,
      record,
      row,
      store: storeInfo ? { hash: sha(selector), selector, files } : null,
    }
    const text = JSON.stringify(snapshot)
    if (Buffer.byteLength(text) > SNAPSHOT_MANIFEST_MAX_BYTES) throw new AppError('INVALID_INPUT', TOO_LARGE)
    await writeFile(join(stage, 'manifest.json'), text, { flag: 'wx', mode: 0o600 })
    try {
      await rename(stage, snapshotDir)
      return { ref, record, created: true }
    } catch (error) {
      const again = await lstat(snapshotDir).catch(() => undefined)
      if (again) {
        await verifySnapshot(project, ref)
        return { ref, record, created: false }
      }
      throw error
    }
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => {})
    throw error instanceof AppError ? error : snapshotCorrupt()
  }
}

/** Remove a snapshot created for a replacement whose install failed. */
export async function discardSnapshot(project: string, ref: string) {
  const snapshotDir = snapshotPath(project, ref)
  await rm(snapshotDir, { recursive: true, force: true }).catch(() => {})
  const idDir = join(project, '.dsh-plugins', '.rollback', ref.split('/')[1] ?? '')
  const rollbackDir = join(project, '.dsh-plugins', '.rollback')
  await rm(idDir, { recursive: true, force: true }).catch(() => {})
  await rm(rollbackDir, { recursive: true, force: true }).catch(() => {})
}

export interface InstallRecordInput {
  entry: Entry
  kind: PluginInstallKind
  selector: string
  previous?: { row: Entry; record: RegistryRecord; ref: string }
}

/**
 * Record successful installs/replacements. Must run under the install lock; the
 * registry state must be the one read before the install started (CAS checked).
 */
export async function recordInstalls(
  project: string,
  state: RegistryState,
  inputs: readonly InstallRecordInput[],
) {
  const now = new Date().toISOString()
  const next = state.registry.plugins.map((record) => ({ ...record }))
  for (const input of inputs) {
    let entry: Entry
    try {
      entry = manifest.element.parse(input.entry)
      validateEntries([entry])
    } catch {
      throw mismatch()
    }
    if (!kindSchema.safeParse(input.kind).success || !selectorSchema.safeParse(input.selector).success)
      throw new AppError('INVALID_INPUT')
    const index = next.findIndex((record) => record.id === entry.id)
    const existing = index === -1 ? undefined : next[index]
    if (input.previous) {
      if (existing && existing.version !== input.previous.record.version) throw mismatch()
      if (!snapshotRefSchema.safeParse(input.previous.ref).success) throw snapshotCorrupt()
      const history = (existing?.history ?? input.previous.record.history ?? []).slice(
        -REGISTRY_HISTORY_LIMIT,
      )
      const record = recordSchema.parse({
        id: entry.id,
        package: entry.package,
        version: entry.version,
        selector: input.selector,
        kind: input.kind,
        trust: true,
        installedAt: now,
        tools: [...entry.tools],
        previous: {
          version: input.previous.record.version,
          package: input.previous.record.package,
          selector: input.previous.record.selector,
          installedAt: input.previous.record.installedAt,
          snapshot: input.previous.ref,
        },
        history: [
          ...history,
          {
            action: 'install',
            package: entry.package,
            version: entry.version,
            selector: input.selector,
            kind: input.kind,
            installedAt: now,
          },
        ].slice(-REGISTRY_HISTORY_LIMIT),
      })
      if (index === -1) next.push(record)
      else next[index] = record
      continue
    }
    if (existing) {
      if (
        existing.package === entry.package &&
        existing.version === entry.version &&
        existing.selector === input.selector
      ) {
        // Repeating the same pinned install is a no-op; keep the recorded time/history.
        continue
      }
      // A different version must go through prepareSnapshot() first.
      throw conflict()
    }
    next.push(
      recordSchema.parse({
        id: entry.id,
        package: entry.package,
        version: entry.version,
        selector: input.selector,
        kind: input.kind,
        trust: true,
        installedAt: now,
        tools: [...entry.tools],
        history: [
          {
            action: 'install',
            package: entry.package,
            version: entry.version,
            selector: input.selector,
            kind: input.kind,
            installedAt: now,
          },
        ],
      }),
    )
  }
  if (next.length > REGISTRY_MAX_PLUGINS) throw registryCorrupt()
  const registry = registrySchema.parse({ version: REGISTRY_VERSION, plugins: next })
  await writeRegistry(project, state, registry)
}

/** Bounded registry view for `plugins registry`. */
export async function pluginRegistry(project: string = process.cwd()): Promise<Registry> {
  return (await readRegistry(project)).registry
}

/** Bounded history view for `plugins history <id>`. */
export async function pluginHistory(
  id: string,
  project: string = process.cwd(),
): Promise<{ id: string; history: RegistryHistoryEntry[] }> {
  if (!fields.id.safeParse(id).success) throw new AppError('INVALID_INPUT')
  const registry = await pluginRegistry(project)
  const record = registry.plugins.find((item) => item.id === id)
  return { id, history: record?.history ?? [] }
}

export interface PluginRollbackOptions {
  directory?: string
  dryRun?: boolean
  trust?: boolean
}

const rollbackSettings = z.strictObject({
  directory: z.string().trim().min(1).optional(),
  dryRun: z.boolean().optional(),
  trust: z.boolean().optional(),
})

async function readOptionalPluginsFile(file: string) {
  try {
    const info = await lstat(file)
    if (info.isSymbolicLink() || !info.isFile()) throw mismatch()
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error instanceof AppError ? error : mismatch()
  }
}

function parsePluginRows(raw: string | null) {
  if (raw === null) throw new AppError('INVALID_INPUT', 'Expected a project plugins.json')
  try {
    const rows = manifest.parse(JSON.parse(raw))
    validateEntries(rows)
    return rows
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('INVALID_INPUT', 'Expected a project plugins.json')
  }
}

async function writeSnapshotStore(
  project: string,
  snapshot: SnapshotManifest,
  staging: string,
): Promise<void> {
  if (!snapshot.store) throw new AppError('NOT_CONFIGURED', NO_STORE)
  const source = join(snapshotPath(project, snapshot.ref), 'store')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  for (const file of snapshot.store.files) {
    if (!safeRelativePath(file.path)) throw snapshotCorrupt()
    const target = join(staging, file.path)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const bytes = await readFile(join(source, file.path))
    if (bytes.byteLength !== file.size || shaBytes(bytes) !== file.sha256)
      throw snapshotCorrupt()
    await writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
  }
}

/**
 * Preview or apply an explicit rollback to the recorded previous plugin version.
 * Preview (default or dry-run) never writes. `--trust` restores the snapshot
 * store contents and plugins.json row atomically under the install lock, with no
 * network access, then consumes the single-level `previous` entry.
 */
export async function rollbackPlugin(id: string, options: PluginRollbackOptions = {}) {
  const parsedOptions = rollbackSettings.safeParse(options)
  if (!parsedOptions.success || !fields.id.safeParse(id).success)
    throw new AppError('INVALID_INPUT')
  const { directory, dryRun = false, trust = false } = parsedOptions.data
  const project = resolve(directory ?? '.')
  const state = await readRegistry(project)
  const record = state.registry.plugins.find((item) => item.id === id)
  if (!record?.previous) throw new AppError('INVALID_INPUT', NO_PREVIOUS)
  const snapshot = await verifySnapshot(project, record.previous.snapshot)
  if (
    snapshot.record.id !== id ||
    snapshot.record.package !== record.previous.package ||
    snapshot.record.version !== record.previous.version ||
    snapshot.record.selector !== record.previous.selector ||
    snapshot.record.installedAt !== record.previous.installedAt
  )
    throw snapshotCorrupt()
  const plugin = {
    id: record.id,
    package: record.package,
    version: record.version,
    selector: record.selector,
    kind: record.kind,
    installedAt: record.installedAt,
    tools: record.tools,
  }
  const previous = {
    version: record.previous.version,
    package: record.previous.package,
    selector: record.previous.selector,
    installedAt: record.previous.installedAt,
  }
  const preview = {
    ok: true,
    dryRun: true,
    executed: false,
    manifest: 'plugins.json',
    plugin,
    previous,
    command: 'dsh-app plugins rollback ' + id + ' --trust',
  }
  if (dryRun || !trust) return preview
  if (!snapshot.store) throw new AppError('NOT_CONFIGURED', NO_STORE)
  const lock = resolve(project, '.dsh-app-install.lock')
  const handle = await open(lock, 'wx', 0o600).catch(() => {
    throw conflict()
  })
  const folder = join(project, '.dsh-plugins')
  const store = storeDirectory(project, snapshot.store.selector)
  const staging = join(folder, '.restore-' + randomUUID())
  let backup: string | undefined
  let oldRowBytes: string | null = null
  let storeSwapped = false
  let rowSwapped = false
  try {
    const locked = await readRegistry(project)
    if (locked.raw !== state.raw) throw conflict()
    const currentRecord = locked.registry.plugins.find((item) => item.id === id)
    if (
      !currentRecord ||
      currentRecord.version !== record.version ||
      currentRecord.package !== record.package ||
      currentRecord.selector !== record.selector ||
      currentRecord.installedAt !== record.installedAt ||
      currentRecord.previous?.snapshot !== record.previous.snapshot
    )
      throw conflict()
    const fresh = await verifySnapshot(project, record.previous.snapshot)
    const file = resolve(project, 'plugins.json')
    oldRowBytes = await readOptionalPluginsFile(file)
    const rows = parsePluginRows(oldRowBytes)
    const rowIndex = rows.findIndex((row) => row.id === id)
    if (rowIndex === -1) throw conflict()
    const row = rows[rowIndex]
    if (
      row.package !== record.package ||
      row.version !== record.version ||
      rowSelector(row) !== record.selector
    )
      throw conflict()
    const restoredRows = rows.map((item, index) => (index === rowIndex ? fresh.row : item))
    validateEntries(restoredRows)
    const target = store
    const targetInfo = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (targetInfo && (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()))
      throw conflict()
    await writeSnapshotStore(project, fresh, staging)
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, JSON.stringify(restoredRows, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      })
      if (targetInfo) {
        backup = join(folder, '.restore-old-' + randomUUID())
        await rename(target, backup)
      }
      await rename(staging, target)
      storeSwapped = true
      try {
        await rename(temp, file)
        rowSwapped = true
      } catch (error) {
        // Restore the previous store before reporting the failure.
        await rm(target, { recursive: true, force: true }).catch(() => {})
        if (backup) await rename(backup, target).catch(() => {})
        storeSwapped = false
        throw error
      }
    } finally {
      await unlink(temp).catch(() => {})
    }
    const now = new Date().toISOString()
    const next = locked.registry.plugins.map((item) => {
      if (item.id !== id) return item
      const history = [
        ...item.history,
        {
          action: 'rollback' as const,
          package: fresh.record.package,
          version: fresh.record.version,
          selector: fresh.record.selector,
          kind: fresh.record.kind,
          installedAt: now,
        },
      ].slice(-REGISTRY_HISTORY_LIMIT)
      return recordSchema.parse({
        id: fresh.record.id,
        package: fresh.record.package,
        version: fresh.record.version,
        selector: fresh.record.selector,
        kind: fresh.record.kind,
        trust: true,
        installedAt: fresh.record.installedAt,
        tools: [...fresh.record.tools],
        history,
      })
    })
    try {
      await writeRegistry(project, locked, { version: REGISTRY_VERSION, plugins: next })
    } catch (error) {
      // Compensate: restore the pre-rollback row and store.
      if (rowSwapped && oldRowBytes !== null) {
        try {
          await writeFile(file, oldRowBytes, { mode: 0o600 })
        } catch {
          // Best effort; the registry still describes the un-rolled-back state.
        }
      }
      if (storeSwapped) {
        await rm(target, { recursive: true, force: true }).catch(() => {})
        if (backup) await rename(backup, target).catch(() => {})
      }
      throw error
    }
    if (backup) {
      await rm(backup, { recursive: true, force: true }).catch(() => {})
      backup = undefined
    }
    return {
      ok: true,
      dryRun: false,
      executed: true,
      manifest: 'plugins.json',
      plugin: {
        id: fresh.record.id,
        package: fresh.record.package,
        version: fresh.record.version,
        selector: fresh.record.selector,
        kind: fresh.record.kind,
        installedAt: fresh.record.installedAt,
        tools: fresh.record.tools,
      },
      previous: {
        version: record.version,
        package: record.package,
        selector: record.selector,
        installedAt: record.installedAt,
      },
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    if (backup) await rm(backup, { recursive: true, force: true }).catch(() => {})
    await handle.close()
    await rm(lock, { force: true }).catch(() => {})
  }
}
