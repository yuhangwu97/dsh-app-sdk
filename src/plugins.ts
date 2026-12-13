import { readFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from './core.js'
import { resolveCommunityModule, storePath } from './community-module.js'
import type { Plugin } from './runtime.js'

const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
export const manifest = z
  .array(
    z.strictObject({
      id,
      package: z.string().regex(/^(@[a-z0-9._~-]+\/)?[a-z0-9_-][a-z0-9._~-]*$/),
      version: z.string().regex(/^\d+\.\d+\.\d+(-[\w.-]+)?(\+[\w.-]+)?$/),
      community: z.string().min(1).max(1024).optional(),
      tools: z.array(id),
      config: z.record(z.string(), z.unknown()).optional(),
      contextIncludes: z.string().trim().min(1).optional(),
      probe: z
        .strictObject({
          tool: id,
          args: z.record(z.string(), z.unknown()),
          expectedText: z.string().min(1),
        })
        .optional(),
    }),
  )
  .min(1)

export type Entry = z.infer<typeof manifest>[number]

export function validateEntries(entries: Entry[]) {
  const ids = new Set(['business-tools', 'app-llm-pi-ai'])
  const tools = new Set<string>()
  for (const { package: pkg, probe, ...p } of entries) {
    if (ids.has(p.id) || (!p.tools.length && !p.contextIncludes))
      throw new AppError('INVALID_INPUT', p.id + ' · duplicate ID or missing capability')
    ids.add(p.id)
    for (const name of p.tools) {
      if (tools.has(name)) throw new AppError('INVALID_INPUT', 'Duplicate tool name')
      tools.add(name)
    }
    if (probe && !p.tools.includes(probe.tool))
      throw new AppError('INVALID_INPUT', p.id + ' · undeclared probe')
    if (isBuiltin(pkg)) throw new AppError('INVALID_INPUT', p.id + ' · expected a plugin package')
  }
}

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
      const { parseSelector } = await import('./github-source.js')
      if (!parseSelector(community).hash)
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
