import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import {
  manifest,
  parseGithubSelector,
  validateEntries,
  type Entry,
  type Plugin,
} from '../contracts/plugin.js'
import { resolveCommunityModule, storePath } from './community-module.js'

export { manifest, validateEntries, type Entry }

function validateManifest(entries: Entry[]) {
  validateEntries(entries)
  // Validate every pin before narrowing a manifest to a set of packages.
  for (const { community, package: pkg, version } of entries) {
    if (!community) continue
    if (community.startsWith('github:')) {
      if (!parseGithubSelector(community).hash)
        throw new AppError('INVALID_INPUT', 'Expected a pinned GitHub source')
    } else if (community !== pkg + '@' + version)
      throw new AppError('INVALID_INPUT', 'Community pin mismatch')
  }
}

export async function resolvePlugins(
  file: string,
  entries: Entry[],
  tool?: string,
): Promise<Plugin[]> {
  validateManifest(entries)
  return resolveEntries(file, entries, tool)
}

async function resolveEntries(file: string, entries: Entry[], tool?: string): Promise<Plugin[]> {
  const fromProject = createRequire(file)
  const plugins: Plugin[] = []
  for (const row of entries) {
    if (tool !== undefined && !row.tools.includes(tool)) continue
    if (row.community) {
      plugins.push(await resolveCommunityModule(storePath(dirname(file), row.community), row))
      continue
    }
    const { package: pkg, version, probe, community, ...p } = row
    try {
      // Read metadata as data, even when a package remaps its package.json export.
      const metadata = JSON.parse(
        await readFile(fromProject.resolve(pkg + '/package.json'), 'utf8'),
      )
      if (metadata.name !== pkg || metadata.version !== version)
        throw new AppError('PLUGIN_CAPABILITY_MISSING', p.id + ' · expected ' + pkg + '@' + version)
      plugins.push({ ...p, entry: pathToFileURL(fromProject.resolve(pkg)).href })
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError(
        'PLUGIN_CAPABILITY_MISSING',
        p.id + ' · check package entry and package.json exports',
      )
    }
  }
  return plugins
}

export async function readPluginManifest(file: string | URL) {
  let path: string
  let entries: Entry[]
  try {
    const local = typeof file === 'string' && /^file:/i.test(file) ? new URL(file) : file
    if (local instanceof URL) {
      if (local.protocol !== 'file:' || local.host || local.search || local.hash)
        throw new AppError('INVALID_INPUT')
      path = fileURLToPath(local)
    } else {
      if (
        typeof local !== 'string' ||
        !local.trim() ||
        /^(?:[a-z][a-z0-9+.-]*:\/\/|[\\/]{2})/i.test(local)
      )
        throw new AppError('INVALID_INPUT')
      path = resolve(local)
    }
    entries = manifest.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a readable local plugin manifest')
  }
  return { path, entries }
}

/** Resolve a trusted local manifest without importing plugins, running probes or installing packages. */
export async function loadPlugins(file: string | URL): Promise<Plugin[]> {
  const { path, entries } = await readPluginManifest(file)
  return resolvePlugins(path, entries)
}

export interface ApprovedPluginOptions {
  /** The host has reviewed the manifest, plugin code, configuration and dependencies. */
  trust: true
  /** Exact npm pins or GitHub commit selectors mapped to each plugin's full tool inventory. */
  allow: Readonly<Record<string, readonly string[]>>
}

const approvals = z.strictObject({
  trust: z.literal(true),
  allow: z.record(z.string().min(1), manifest.element.shape.tools.min(1)),
})

/** Resolve only approved, already installed tool plugins. Never install, probe or run them here. */
export async function loadApprovedPlugins(
  file: string | URL,
  options: ApprovedPluginOptions,
): Promise<Plugin[]> {
  // Copy host policy before file I/O. A partial grant must never widen to a whole DSH bundle.
  const parsed = approvals.safeParse(options)
  if (!parsed.success || !Object.keys(parsed.data.allow).length)
    throw new AppError('INVALID_INPUT', 'Trust and at least one approved plugin are required')
  const allowed = new Map<string, Set<string>>()
  for (const [pin, tools] of Object.entries(parsed.data.allow)) {
    const names = new Set(tools)
    if (names.size !== tools.length) throw new AppError('INVALID_INPUT', 'Duplicate approved tool')
    allowed.set(pin, names)
  }
  const { path, entries } = await readPluginManifest(file)
  validateManifest(entries)
  const selected: Entry[] = []
  const matched = new Set<string>()
  for (const row of entries) {
    const pin = row.community ?? row.package + '@' + row.version
    const names = allowed.get(pin)
    if (!names) continue
    if (matched.has(pin)) throw new AppError('PLUGIN_CONFLICT', 'Ambiguous approved pin')
    if (row.tools.some((name) => !names.has(name)))
      throw new AppError('UNEXPECTED_TOOL', 'Approve the full plugin inventory or omit the plugin')
    if (row.tools.length !== names.size)
      throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Approved tool missing from manifest')
    selected.push(row)
    matched.add(pin)
  }
  if (matched.size !== allowed.size)
    throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Approved pin missing from manifest')
  return resolveEntries(path, selected)
}
