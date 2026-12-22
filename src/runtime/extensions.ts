import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { manifest, type Plugin } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'
import { extensionLocation, extensionLock, prepareLockedExtensions, type LockedExtensionOptions } from './locked-extensions.js'
import {
  loadMcpExtensionTools,
  mcpExtensionSchema,
  type McpExtensionConfig,
} from './mcp-extensions.js'
import { loadApprovedPlugins, type ApprovedPluginOptions } from './plugin-loader.js'
import { dshPluginOptionsSchema, loadDshPlugin, type DshPluginOptions } from './plugin-source.js'
import { loadSkill, type Skill } from './skills.js'

type Source = string | URL
export type { ExtensionLock, LockedExtensionOptions } from './locked-extensions.js'
export type { McpExtensionConfig } from './mcp-extensions.js'

export interface ExtensionOptions {
  /** Use the deployment lock on its own, without the other extension options. */
  locked?: LockedExtensionOptions
  skills?: readonly Source[]
  plugins?: readonly (DshPluginOptions & {
    source: Source; trust: true; version: string; tools: readonly string[]
  })[]
  manifests?: readonly (ApprovedPluginOptions & { file: Source })[]
  /** Include mcpTool(), tool() and groups returned by openapi(). */
  tools?: readonly (BusinessTool | readonly BusinessTool[])[]
  /** Reviewed MCP server entries loaded into BusinessTool[] before any run. */
  mcp?: readonly McpExtensionConfig[]
}
export interface AppExtensions {
  skills: Skill[]
  plugins: Plugin[]
  tools: BusinessTool[]
}

const MAX_CONFIG_BYTES = 1024 * 1024
const fields = manifest.element.shape
const business = z.custom<BusinessTool>(tool => !!tool && typeof tool === 'object' &&
  'invoke' in tool && typeof tool.invoke === 'function' &&
  'name' in tool && fields.id.safeParse(tool.name).success)
const skills = z.array(extensionLocation).max(8).default([])
const plugins = z.array(dshPluginOptionsSchema.extend({
  source: extensionLocation, trust: z.literal(true), version: fields.version, tools: fields.tools,
})).default([])
const manifests = z.array(z.strictObject({
  file: extensionLocation, trust: z.literal(true), allow: z.record(z.string(), fields.tools),
})).default([])
const mcp = z.array(mcpExtensionSchema).default([])
const options = z.strictObject({
  skills,
  plugins,
  manifests,
  tools: z.array(z.union([business, z.array(business)])).default([]),
  mcp,
})
const lockedOptions = z.strictObject({
  locked: z.strictObject({ manifest: extensionLock, mcpTools: z.array(business).default([]) }),
})
/** `dsh.extensions.json` is JSON only: functions cannot be expressed and `tools` is rejected. */
const configFile = z.strictObject({
  version: z.literal(1).optional(),
  skills,
  plugins,
  manifests,
  mcp,
})

function distinct(names: string[], kind: string) {
  if (new Set(names).size !== names.length) throw new AppError('INVALID_INPUT', 'Duplicate ' + kind)
}

function configPath(input: string | URL) {
  try {
    if (typeof input === 'string' && /^file:/i.test(input)) input = new URL(input)
    if (input instanceof URL) {
      if (input.protocol !== 'file:' || input.host || input.search || input.hash) throw Error()
      input = fileURLToPath(input)
    }
    if (
      typeof input !== 'string' || !input.trim() || /^[\\/]{2}/.test(input) ||
      (!isAbsolute(input) && /^[\w+.-]+:/.test(input))
    ) throw Error()
    return resolve(input)
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a local dsh.extensions.json path or file URL')
  }
}

async function readConfig(path: string): Promise<unknown> {
  let handle: FileHandle | undefined
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw Error()
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > MAX_CONFIG_BYTES) throw Error()
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error()
    return value
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a readable dsh.extensions.json up to 1 MiB')
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Resolve a path-like config entry against the config file directory. Package names stay bare. */
function resolveLocation(value: string | URL, base: string): string | URL {
  if (value instanceof URL) return value
  if (!value.trim()) return value
  if (
    /^file:/i.test(value) || isAbsolute(value) || /^[\\/]{2}/.test(value) ||
    /^[\w+.-]+:/.test(value)
  ) return value
  return resolve(base, value)
}

function resolvePluginSource(value: string | URL, base: string): string | URL {
  if (value instanceof URL) return value
  return fields.package.safeParse(value).success ? value : resolveLocation(value, base)
}

async function loadConfigFile(input: string | URL): Promise<AppExtensions> {
  const file = configPath(input)
  const parsed = configFile.safeParse(await readConfig(file))
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid extension configuration')
  const base = dirname(file)
  const { skills: configSkills, plugins: configPlugins, manifests: configManifests, mcp: configMcp } =
    parsed.data
  return loadExtensions({
    skills: configSkills.map(skill => resolveLocation(skill, base)),
    plugins: configPlugins.map(({ source, from, ...rest }) => ({
      ...rest,
      source: resolvePluginSource(source, base),
      ...(from !== undefined && { from: resolveLocation(from, base) }),
    })),
    manifests: configManifests.map(({ file: manifestFile, ...rest }) => ({
      ...rest,
      file: resolveLocation(manifestFile, base),
    })),
    mcp: configMcp.map(({ cwd, ...rest }) => ({
      ...rest,
      ...(cwd !== undefined && { cwd: String(resolveLocation(cwd, base)) }),
    })),
  })
}

/** Resolve reviewed, already installed extensions at startup, without discovery or installation. */
export async function loadExtensions(
  input: ExtensionOptions | string | URL,
): Promise<AppExtensions> {
  if (typeof input === 'string' || input instanceof URL) return loadConfigFile(input)
  if (input && Object.hasOwn(input, 'locked')) {
    const parsed = lockedOptions.safeParse(input)
    if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid or mixed extension lock configuration')
    const { manifest, mcpTools } = parsed.data.locked
    return loadExtensions(await prepareLockedExtensions(manifest, mcpTools))
  }
  const parsed = options.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid extension configuration')
  const { skills, plugins, manifests, tools, mcp } = parsed.data
  const combined = tools.flat()
  const [loadedSkills, direct, groups, mcpTools] = await Promise.all([
    Promise.all(skills.map(loadSkill)),
    Promise.all(plugins.map(({ source, trust: _, ...spec }) =>
      loadDshPlugin(source, { ...spec, config: structuredClone(spec.config) }))),
    Promise.all(manifests.map(({ file, ...policy }) => loadApprovedPlugins(file, policy))),
    mcp.length ? loadMcpExtensionTools(mcp) : Promise.resolve([] as BusinessTool[]),
  ])
  const loadedPlugins = [...direct, ...groups.flat()]
  const loadedTools = [...combined, ...mcpTools]
  distinct(loadedSkills.map(skill => skill.name), 'skill')
  distinct(['business-tools', 'app-llm-pi-ai', ...loadedPlugins.map(p => p.id)], 'plugin ID')
  distinct([...loadedTools.map(t => t.name), ...loadedPlugins.flatMap(p => p.tools)], 'tool')
  return { skills: loadedSkills, plugins: loadedPlugins, tools: loadedTools }
}

/** Check the reviewed deployment artifacts before resolving any locked extensions. */
export async function loadLockedExtensions(input: LockedExtensionOptions): Promise<AppExtensions> {
  return loadExtensions({ locked: input })
}
