import { lstat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { manifest } from '../../contracts/plugin.js'
import { storePath } from '../../runtime/community-module.js'
import { extensionLocation } from '../../runtime/locked-extensions.js'
import { mcpExtensionSchema } from '../../runtime/mcp-extensions.js'
import { dshPluginOptionsSchema } from '../../runtime/plugin-source.js'
import { loadPlugins, readPluginManifest, resolvePlugins } from '../../runtime/plugin-loader.js'
import {
  EXTENSION_CONFIG_KEYS,
  loadRawExtensionConfig,
  updateRawExtensionConfig,
} from '../extensions-file.js'
import { searchPlugins } from './catalog.js'
import { dshWorksIndex } from './community-search.js'
import { searchPluginDirectory } from './directory.js'
import { callPluginTool, describePluginTools } from './call.js'
import { installCommunityPlugin } from './community-install.js'
import { localJson } from './market.js'
import { pluginHistory, pluginRegistry, rollbackPlugin } from './registry.js'

function parse(input: string[], switches: string[], values: string[]) {
  const flags = new Map<string, string>()
  const args: string[] = []
  const invalid = () => new AppError('INVALID_INPUT', 'Check plugin command options')
  for (let i = 0; i < input.length; i++) {
    const key = input[i]
    if (!key.startsWith('-')) {
      args.push(key)
      continue
    }
    let name = key
    let inline: string | undefined
    if (key.startsWith('--')) {
      const equals = key.indexOf('=')
      if (equals !== -1) {
        name = key.slice(0, equals)
        inline = key.slice(equals + 1)
      }
    }
    if (flags.has(name)) throw invalid()
    if (switches.includes(name)) {
      if (inline !== undefined) throw invalid()
      flags.set(name, '1')
    } else if (values.includes(name)) {
      const value = inline ?? input[i + 1]
      if (!value || value.startsWith('-')) throw invalid()
      if (inline === undefined) i += 1
      flags.set(name, value)
    } else throw invalid()
  }
  return { args, flags }
}

export async function search(input: string[], json: boolean) {
  const { args, flags } = parse(
    input,
    ['--community', '--local', '--github', '--dshworks'],
    ['--limit', '--offset', '--index'],
  )
  const query = args.join(' ')
  const dshWorks = flags.has('--dshworks')
  if (dshWorks && ['--community', '--local', '--github', '--index'].some((key) => flags.has(key)))
    throw new AppError('INVALID_INPUT', 'Use --dshworks without other plugin sources')
  if (flags.has('--local') || (!query && !flags.size)) {
    if (flags.size > 1) throw new AppError('INVALID_INPUT')
    const plugins = searchPlugins(query)
    if (json) return { plugins }
    console.log(
      plugins.map((p) => [p.id, p.package + '@' + p.version, p.summary].join('  ')).join('\n') ||
        'No matching plugins',
    )
    return
  }
  const index = dshWorks ? dshWorksIndex : flags.get('--index')
  const github = flags.has('--github')
  const { defaultGithubIndex } = await import('./github-search.js')
  const results = await searchPluginDirectory(query, {
    ...(github ? { githubIndex: index ?? defaultGithubIndex } : { index }),
    limit: Number(flags.get('--limit') ?? 20),
    offset: Number(flags.get('--offset') ?? 0),
  })
  if (json) return results
  if (results.unavailable.length)
    console.error('Unavailable sources: ' + results.unavailable.join(', '))
  console.log(results.total + ' matches / ' + results.indexed + ' indexed')
  for (const item of results.matches) {
    const hint = item.selector ?? item.package + ' [browse only]'
    const stars = dshWorks && 'stars' in item && item.stars !== undefined ? '  ★ ' + item.stars : ''
    console.log(hint + stars + '  ' + item.title + '  ' + item.summary.slice(0, 135))
  }
  if (results.matches.some((m) => m.selector))
    console.log('Preview: dsh-app plugins install <selector> --dry-run' + (dshWorks ? ' --index ' + dshWorksIndex : ''))
}

const pluginFields = manifest.element.shape
const extensionPluginSchema = dshPluginOptionsSchema.extend({
  source: extensionLocation,
  trust: z.literal(true),
  version: pluginFields.version,
  tools: pluginFields.tools,
})
const extensionManifestSchema = z.strictObject({
  file: extensionLocation,
  trust: z.literal(true),
  allow: z.record(z.string(), pluginFields.tools),
})
const extensionConfigSchema = z.strictObject({
  version: z.literal(1).optional(),
  skills: z.array(extensionLocation).max(8).default([]),
  plugins: z.array(extensionPluginSchema).default([]),
  manifests: z.array(extensionManifestSchema).default([]),
  mcp: z.array(mcpExtensionSchema).default([]),
})

type ExtensionConfig = z.infer<typeof extensionConfigSchema>

function invalidExtension(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

/** Resolve a configured plugin source the same way loadExtensions does, for duplicate checks. */
function resolvedExtensionSource(source: string, configDir: string): string {
  if (/^file:/i.test(source)) {
    try {
      return fileURLToPath(new URL(source))
    } catch {
      return source
    }
  }
  if (pluginFields.package.safeParse(source).success) return source
  if (isAbsolute(source) || /^[\\/]{2}/.test(source) || /^[\w+.-]+:/.test(source)) return source
  return resolve(configDir, source)
}

/** Path stored in the config: relative POSIX to the config directory when possible. */
function configuredSource(pluginRoot: string, configDir: string): string {
  const rel = relative(configDir, pluginRoot)
  const posix = rel.split(sep).join('/')
  if (posix === '') return '.'
  if (isAbsolute(rel) || posix === '..' || posix.startsWith('../')) return posix
  return './' + posix
}

function shownPath(target: string): string {
  const relativePath = relative(process.cwd(), target)
  if (relativePath === '' || relativePath.startsWith('..' + sep) || isAbsolute(relativePath))
    return target
  return './' + relativePath.split(sep).join('/')
}

function validateExtensionConfig(
  raw: Record<string, unknown>,
  configDir: string,
): ExtensionConfig {
  for (const key of Object.keys(raw))
    if (!(EXTENSION_CONFIG_KEYS as readonly string[]).includes(key))
      invalidExtension('Unknown dsh.extensions.json key')
  if (raw.version !== undefined && raw.version !== 1)
    invalidExtension('Unsupported extension config version')
  const parsed = extensionConfigSchema.safeParse(raw)
  if (!parsed.success) invalidExtension('Invalid dsh.extensions.json')
  const ids = new Set(['business-tools', 'app-llm-pi-ai'])
  const sources = new Set<string>()
  const toolNames = new Set<string>()
  for (const plugin of parsed.data.plugins) {
    if (plugin.id !== undefined) {
      if (ids.has(plugin.id)) invalidExtension('Duplicate plugin id in dsh.extensions.json')
      ids.add(plugin.id)
    }
    const source = resolvedExtensionSource(String(plugin.source), configDir)
    if (sources.has(source)) invalidExtension('Duplicate plugin source in dsh.extensions.json')
    sources.add(source)
    for (const tool of plugin.tools) {
      if (toolNames.has(tool)) invalidExtension('Duplicate tool name in dsh.extensions.json')
      toolNames.add(tool)
    }
  }
  for (const entry of parsed.data.mcp)
    for (const tool of entry.tools) {
      if (toolNames.has(tool.name)) invalidExtension('Duplicate tool name in dsh.extensions.json')
      toolNames.add(tool.name)
    }
  for (const entry of parsed.data.manifests)
    for (const allowed of Object.values(entry.allow))
      for (const tool of allowed) {
        if (toolNames.has(tool)) invalidExtension('Duplicate tool name in dsh.extensions.json')
        toolNames.add(tool)
      }
  return parsed.data
}

async function readExtensionConfigForPlugin(
  file: string,
): Promise<{ exists: boolean; raw: Record<string, unknown>; parsed: ExtensionConfig }> {
  let exists = true
  try {
    const info = await lstat(file)
    if (!info.isFile()) invalidExtension('Expected a regular dsh.extensions.json')
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') exists = false
    else invalidExtension('Could not read dsh.extensions.json')
  }
  const raw = exists ? await loadRawExtensionConfig(file) : {}
  return { exists, raw, parsed: validateExtensionConfig(raw, dirname(file)) }
}

/**
 * Register an installed community plugin in `dsh.extensions.json` so
 * `createAgent({ extensions: 'dsh.extensions.json' })` loads it. Fails closed
 * before writing on duplicate id, source or tool collisions.
 */
async function registerInstalledPlugin(
  configFile: string,
  options: { config?: Record<string, unknown>; contextIncludes?: string },
  result: { id: string; package: string; version: string; selector: string; tools: string[] },
): Promise<{ extensions: string; next: string }> {
  const configDir = dirname(configFile)
  const project = resolve('.')
  const pluginRoot = resolve(storePath(project, result.selector), 'node_modules', result.package)
  const source = configuredSource(pluginRoot, configDir)
  const entry = {
    id: result.id,
    source,
    trust: true as const,
    version: result.version,
    tools: result.tools,
    ...(options.config !== undefined && { config: options.config }),
    ...(options.contextIncludes !== undefined && { contextIncludes: options.contextIncludes }),
  }
  const resolvedSource = resolvedExtensionSource(source, configDir)
  // The plugin installation already finished; the lock only covers re-reading the newest
  // config, validating duplicates against it and the atomic save. Concurrent additions of
  // unrelated entries therefore survive.
  await updateRawExtensionConfig(configFile, (raw) => {
    const current = raw ?? {}
    const parsed = validateExtensionConfig(current, configDir)
    const existing = parsed.plugins
    const tools = new Set([
      ...existing.flatMap((plugin) => plugin.tools),
      ...parsed.mcp.flatMap((mcp) => mcp.tools.map((tool) => tool.name)),
      ...parsed.manifests.flatMap((item) => Object.values(item.allow).flat()),
    ])
    let alreadyRegistered = false
    for (const plugin of existing) {
      const otherSource = resolvedExtensionSource(String(plugin.source), configDir)
      const sameEntry =
        plugin.id === entry.id &&
        otherSource === resolvedSource &&
        plugin.version === entry.version &&
        plugin.trust === true &&
        (plugin.config === undefined
          ? entry.config === undefined
          : isDeepStrictEqual(plugin.config, entry.config)) &&
        plugin.contextIncludes === entry.contextIncludes &&
        isDeepStrictEqual([...plugin.tools].sort(), [...entry.tools].sort())
      if (sameEntry) {
        alreadyRegistered = true
        continue
      }
      if (otherSource === resolvedSource) invalidExtension('Plugin source is already configured')
      if (plugin.id !== undefined && plugin.id === entry.id)
        invalidExtension('Plugin id is already configured')
      for (const tool of entry.tools)
        if (plugin.tools.includes(tool)) invalidExtension('Tool name is already configured')
    }
    if (alreadyRegistered) return { ...current, version: 1 }
    for (const tool of entry.tools)
      if (tools.has(tool)) invalidExtension('Tool name is already configured')
    const reserved = new Set(['business-tools', 'app-llm-pi-ai'])
    if (reserved.has(entry.id)) invalidExtension('Plugin id is already configured')
    return {
      ...current,
      version: 1,
      plugins: [...existing, entry],
    }
  }).catch((error) => {
    if (
      error instanceof AppError &&
      /^(Could not (write|lock|read)|dsh\.extensions\.json is locked|Expected a JSON-serializable)/.test(error.message)
    )
      throw new AppError(
        'INVALID_INPUT',
        'Could not update dsh.extensions.json; the plugin remains installed in plugins.json',
      )
    throw error
  })
  const shown = shownPath(configFile)
  return {
    extensions: shown,
    next: "createAgent({ extensions: '" + shown.replace(/'/g, "\\'") + "' })",
  }
}

export async function communityInstall(input: string[]) {
  const { args, flags } = parse(
    input,
    ['--trust', '--dry-run', '--community'],
    ['--options', '--index', '--config'],
  )
  if (args.length !== 1)
    throw new AppError('INVALID_INPUT', 'Specify one community plugin per install')
  let options: {
    id?: string
    config?: Record<string, unknown>
    contextIncludes?: string
  } = {}
  if (flags.has('--options')) {
    try {
      const { data } = await localJson(flags.get('--options')!, 64_000)
      options = manifest.element
        .pick({ id: true, config: true, contextIncludes: true })
        .partial()
        .strict()
        .parse(data)
    } catch {
      throw new AppError(
        'INVALID_INPUT',
        'Expected options JSON with id, config or contextIncludes',
      )
    }
  }
  const configFlag = flags.get('--config')
  const configFile = configFlag === undefined ? undefined : resolve(configFlag)
  // Fail closed before installing when an existing config is unreadable or invalid.
  if (configFile !== undefined) await readExtensionConfigForPlugin(configFile)
  const result = await installCommunityPlugin(args[0], {
    ...options,
    index: flags.get('--index'),
    dryRun: flags.has('--dry-run'),
    trust: flags.has('--trust'),
  })
  if (result.dryRun || configFile === undefined) return result
  const registered = await registerInstalledPlugin(configFile, options, result)
  return { ...result, extensions: registered.extensions, next: registered.next }
}

export async function useTools(command: string, input: string[]) {
  const { args, flags } = parse(input, [], ['--manifest', '--file', '--timeout'])
  const timeoutMs = Number(flags.get('--timeout') ?? 30000)
  const file = flags.get('--manifest') ?? 'plugins.json'
  if (command === 'tools' && !args.length && !flags.has('--file'))
    return { tools: await describePluginTools(await loadPlugins(file), { timeoutMs }) }
  if (
    command !== 'call' ||
    !args.length ||
    args.length > 2 ||
    (args.length === 2 && flags.has('--file'))
  )
    throw new AppError('INVALID_INPUT')
  let data
  try {
    data = flags.has('--file')
      ? (await localJson(flags.get('--file')!, 64000)).data
      : JSON.parse(args[1] ?? '{}')
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a JSON argument object or --file args.json')
  }
  const { path, entries } = await readPluginManifest(file)
  const selected = await resolvePlugins(path, entries, args[0])
  if (selected.length !== 1)
    throw new AppError('DENIED', 'Tool is not installed. Use plugins tools')
  return callPluginTool(selected, args[0], data as Record<string, unknown>, { timeoutMs })
}

export async function rollback(input: string[]) {
  const { args, flags } = parse(input, ['--dry-run', '--trust'], [])
  if (args.length !== 1 || !manifest.element.shape.id.safeParse(args[0]).success)
    throw new AppError('INVALID_INPUT', 'Specify one plugin id for rollback')
  return rollbackPlugin(args[0], {
    dryRun: flags.has('--dry-run'),
    trust: flags.has('--trust'),
  })
}

export async function registry(input: string[]) {
  const { args, flags } = parse(input, [], [])
  if (args.length !== 0 || flags.size)
    throw new AppError('INVALID_INPUT', 'plugins registry takes no arguments')
  return pluginRegistry()
}

export async function history(input: string[]) {
  const { args, flags } = parse(input, [], [])
  if (args.length !== 1 || !manifest.element.shape.id.safeParse(args[0]).success)
    throw new AppError('INVALID_INPUT', 'Specify one plugin id for history')
  return pluginHistory(args[0])
}

export async function batch(input: string[]) {
  const { args, flags } = parse(input, ['--trust', '--call', '--dry-run'], ['--concurrency'])
  if (
    args.length !== 1 ||
    (flags.has('--dry-run') && (flags.has('--trust') || flags.has('--call'))) ||
    !/^[1-4]$/.test(flags.get('--concurrency') ?? '2')
  ) {
    throw new AppError('INVALID_INPUT', 'Expected one batch file and concurrency 1–4')
  }
  let data: unknown
  try {
    data = (await localJson(args[0], 4 * 1024 * 1024)).data
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a local JSON batch file up to 4 MiB')
  }
  if (!Array.isArray(data)) throw new AppError('INVALID_INPUT')
  const { checkPluginBatch } = await import('./batch.js')
  const result = await checkPluginBatch(data, {
    trust: flags.has('--trust'),
    call: flags.has('--call'),
    concurrency: Number(flags.get('--concurrency') ?? 2),
  })
  if (!result.ok) process.exitCode = 1
  return result
}
