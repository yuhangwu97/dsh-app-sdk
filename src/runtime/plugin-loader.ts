import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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

export async function resolvePlugins(
  file: string,
  entries: Entry[],
  tool?: string,
): Promise<Plugin[]> {
  validateEntries(entries)
  // Validate every pin before narrowing a direct call to its declaring package.
  for (const { community, package: pkg, version } of entries) {
    if (!community) continue
    if (community.startsWith('github:')) {
      if (!parseGithubSelector(community).hash)
        throw new AppError('INVALID_INPUT', 'Expected a pinned GitHub source')
    } else if (community !== pkg + '@' + version)
      throw new AppError('INVALID_INPUT', 'Community pin mismatch')
  }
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
