import { createRequire, findPackageJSON, isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, basename, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile, realpath, stat } from 'node:fs/promises'
import { parse } from 'yaml'
import { exports as resolveExports } from 'resolve.exports'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { manifest, type Plugin } from '../contracts/plugin.js'
import { loadDshAppBoot } from './dsh-adapter/index.js'

export interface DshPluginOptions {
  /** Resolve packages relative to this module, e.g. import.meta.url. Defaults to cwd. */
  from?: string | URL
  id?: string
  /** Optional exact pin, verified before any plugin code is executed. */
  version?: string
  config?: Record<string, unknown>
  /** Required for a plugin that only adds context. */
  contextIncludes?: string
}

const fields = manifest.element.shape
export const dshPluginOptionsSchema = z.strictObject({
  id: fields.id.optional(),
  from: z.union([z.string(), z.instanceof(URL)]).optional(),
  config: fields.config,
  contextIncludes: fields.contextIncludes,
  version: fields.version.optional(),
})
const metadata = z.object({
  name: fields.package,
  exports: z.unknown().optional(),
  version: fields.version,
  dsh: z.object({
    bundle: z.object({
      patch: z.union([z.string().min(1), z.tuple([z.string().min(1)])]),
      platforms: z.unknown().optional(),
    }).optional(),
  }).optional(),
})
// Reproduce only the ordinary self-insert shape. Never silently drop extra
// mounts, mutations, scope changes or disabled flags from a Cordis patch.
const bundle = z.tuple([
  z.strictObject({
    insert: z.tuple([
      z.strictObject({ id: fields.id, name: fields.package, config: fields.config }),
    ]),
  }),
])

function local(value: string | URL) {
  const url = typeof value === 'string' && /^file:/i.test(value) ? new URL(value) : value
  if (typeof url === 'string') {
    if (!url.trim() || /^(?:[a-z][a-z0-9+.-]*:\/\/|[\\/]{2})/i.test(url))
      throw new AppError('INVALID_INPUT')
    return resolve(url)
  }
  if (url.protocol !== 'file:' || url.host || url.search || url.hash)
    throw new AppError('INVALID_INPUT')
  return fileURLToPath(url)
}

async function inPackage(root: string, path: string) {
  const target = await realpath(path)
  const rel = relative(root, target)
  if (isAbsolute(rel) || /^\.\.(?:[/\\]|$)/.test(rel) || !(await stat(target)).isFile())
    throw new AppError('INVALID_INPUT', 'Expected a file inside the plugin package')
  return target
}

export async function resolveSource(source: string | URL, options: DshPluginOptions) {
  try {
    const from = options.from === undefined ? resolve('package.json') : local(options.from)
    const pkg =
      typeof source === 'string' && fields.package.safeParse(source).success ? source : null
    if (pkg && (isBuiltin(pkg) || pkg.startsWith('-'))) throw new AppError('INVALID_INPUT')
    const target = pkg ? findPackageJSON(pkg, from) : local(source)
    if (!target) throw Error()
    // Resolve workspace links at the package root, never at a remapped metadata export.
    const path = await realpath(pkg ? dirname(target) : target)
    const directory = (await stat(path)).isDirectory()
    let id: string
    let entry: string
    let version: string | null = null
    let name: string | null = null
    let config = options.config
    if (pkg || directory) {
      const dir = path
      const file = await inPackage(dir, join(dir, 'package.json'))
      const raw = JSON.parse(await readFile(file, 'utf8'))
      const info = metadata.parse(raw)
      if (pkg && info.name !== pkg) throw Error()
      if (options.version && options.version !== info.version)
        throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Expected ' + info.name + '@' + options.version)
      const { assertBundlePlatform, evaluatePluginCompatibility } = await loadDshAppBoot()
      if (evaluatePluginCompatibility(raw))
        throw new AppError(
          'PLUGIN_CAPABILITY_MISSING',
          info.name + ' is incompatible with this DSH runtime',
        )
      assertBundlePlatform(info.dsh?.bundle?.platforms, process.platform)
      name = info.name
      version = info.version
      id = name.replace(/^@/, '').replace(/[/.]/g, '-')
      const declared = info.dsh?.bundle?.patch
      if (declared) {
        const bundlePath = typeof declared === 'string' ? declared : declared[0]
        const patch = await inPackage(dir, resolve(dir, bundlePath))
        if ((await stat(patch)).size > 65536) throw new AppError('INVALID_INPUT')
        const data = bundle.safeParse(
          parse(await readFile(patch, 'utf8'), { maxAliasCount: 0, stringKeys: true }),
        )
        if (!data.success || data.data[0].insert[0].name !== name)
          throw new AppError(
            'INVALID_INPUT',
            'Use the native DSH client for complex bundle patches',
          )
        const mount = data.data[0].insert[0]
        id = mount.id
        if (mount.config) config = { ...mount.config, ...config }
      }
      const req = createRequire(pkg ? from : file)
      let exported: string | undefined
      if (info.exports != null) {
        try {
          exported = resolveExports(info as Parameters<typeof resolveExports>[0], '.')?.[0]
        } catch {
          // Keep existing require-only packages working. Do not bypass an
          // exports map via an absolute directory lookup or a private main.
          if (!pkg) throw Error()
        }
        if (exported && !exported.startsWith('./')) throw Error()
      }
      entry = await inPackage(dir, exported ? resolve(dir, exported) : req.resolve(pkg ?? dir))
    } else {
      if (!(await stat(path)).isFile()) throw Error()
      if (options.version) throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Check plugin version')
      id = basename(path, extname(path)).replace(/\./g, '-')
      entry = path
    }
    if (!/\.[cm]?js$/i.test(entry))
      throw new AppError('INVALID_INPUT', 'Expected a compiled JavaScript plugin')
    id = options.id ?? id
    if (!fields.id.safeParse(id).success || ['business-tools', 'app-llm-pi-ai'].includes(id))
      throw new AppError('INVALID_INPUT', 'Set a valid plugin ID')
    const plugin = {
      id,
      entry: pathToFileURL(entry).href,
      ...(config && { config }),
      ...(options.contextIncludes && { contextIncludes: options.contextIncludes }),
    }
    return { plugin, name, version }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(
      'PLUGIN_CAPABILITY_MISSING',
      'Check the installed DSH package or local JavaScript entry',
    )
  }
}

/** Resolve and pin a reviewed tool inventory. Actual registration is checked by agent.ready(). */
export async function loadDshPlugin(
  source: string | URL,
  options: DshPluginOptions & { tools: readonly string[] },
): Promise<Plugin> {
  const parsed = dshPluginOptionsSchema.extend({ tools: fields.tools }).safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { tools, ...rest } = parsed.data
  if (new Set(tools).size !== tools.length || (!tools.length && !rest.contextIncludes))
    throw new AppError('INVALID_INPUT', 'Declare all tools or a context marker')
  const { plugin } = await resolveSource(source, rest)
  return { ...plugin, tools }
}
