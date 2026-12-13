import { createRequire, findPackageJSON, isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, basename, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile, realpath, stat } from 'node:fs/promises'
import { parse } from 'yaml'
import { exports as resolveExports } from 'resolve.exports'
import { z } from 'zod'
import { AppError } from './core.js'
import { manifest } from './plugins.js'
import { probeRuntime } from './agent.js'
import type { Plugin } from './runtime.js'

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
const optionsSchema = z.strictObject({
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
  dsh: z.object({ bundle: z.object({ patch: z.string().min(1) }).optional() }).optional(),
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
    const path = await realpath(target)
    const directory = (await stat(path)).isDirectory()
    let id: string
    let entry: string
    let version: string | null = null
    let name: string | null = null
    let config = options.config
    if (pkg || directory) {
      const dir = directory ? path : dirname(path)
      const info = metadata.parse(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')))
      if (pkg && info.name !== pkg) throw Error()
      name = info.name
      version = info.version
      id = name.replace(/^@/, '').replace(/[/.]/g, '-')
      const bundlePath = info.dsh?.bundle?.patch
      if (bundlePath) {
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
      const req = createRequire(pkg ? from : join(dir, 'package.json'))
      const exported =
        info.exports !== undefined
          ? resolveExports(info as Parameters<typeof resolveExports>[0], '.')?.[0]
          : undefined
      entry = await inPackage(dir, exported ? resolve(dir, exported) : req.resolve(pkg ?? dir))
    } else {
      if (!(await stat(path)).isFile()) throw Error()
      id = basename(path, extname(path)).replace(/\./g, '-')
      entry = path
    }
    if (!/\.[cm]?js$/i.test(entry))
      throw new AppError('INVALID_INPUT', 'Expected a compiled JavaScript plugin')
    if (options.version && options.version !== version)
      throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Check plugin version')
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
  const parsed = optionsSchema.extend({ tools: fields.tools }).safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { tools, ...rest } = parsed.data
  if (new Set(tools).size !== tools.length || (!tools.length && !rest.contextIncludes))
    throw new AppError('INVALID_INPUT', 'Declare all tools or a context marker')
  const { plugin } = await resolveSource(source, rest)
  return { ...plugin, tools }
}

/** Starts a real sdk-minimal child with the trusted plugin. Sends no requests to a remote model. */
export async function inspectDshPlugin(source: string | URL, options: DshPluginOptions = {}) {
  const parsed = optionsSchema.safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { plugin, name, version } = await resolveSource(source, parsed.data)
  const { observed, messages } = await probeRuntime(
    {
      model: { apiKey: '' },
      plugins: [{ ...plugin, tools: [] }],
      tools: [],
      timeoutMs: 30_000,
      maxModelCalls: 1,
    },
    new AbortController().signal,
  )
  if (!fields.tools.safeParse(observed).success || new Set(observed).size !== observed.length)
    throw new AppError('UNEXPECTED_TOOL')
  if (!observed.length && !plugin.contextIncludes)
    throw new AppError(
      'PLUGIN_CAPABILITY_MISSING',
      'No tools observed. Check config or supply contextIncludes',
    )
  if (plugin.contextIncludes && !messages.includes(plugin.contextIncludes))
    throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Missing context marker')
  return {
    profile: 'sdk-minimal' as const,
    id: plugin.id,
    package: name,
    version,
    tools: observed,
    contextChecked: !!plugin.contextIncludes,
  }
}
