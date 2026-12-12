import { readFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from './core.js'
import type { Plugin } from './runtime.js'

const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
export const manifest = z
  .array(
    z.strictObject({
      id,
      package: z.string().regex(/^(@[a-z0-9_-]+\/)?[a-z0-9_-][a-z0-9._-]*$/),
      version: z.string().regex(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/),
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

export async function resolvePlugins(file: string, entries: Entry[]): Promise<Plugin[]> {
  validateEntries(entries)
  const fromProject = createRequire(file)
  const plugins: Plugin[] = []
  for (const { package: pkg, version, probe, ...p } of entries) {
    try {
      // Read metadata as data, even when a package remaps its package.json export.
      const metadata = JSON.parse(await readFile(fromProject.resolve(pkg + '/package.json'), 'utf8'))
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

/** Resolve a trusted local manifest without importing plugins, running probes or installing packages. */
export async function loadPlugins(file: string | URL): Promise<Plugin[]> {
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
  return resolvePlugins(path, entries)
}
