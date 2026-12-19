import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { manifest } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'

type Source = string | URL
const fields = manifest.element.shape

export interface ExtensionLock {
  /** The host reviewed the manifest, artifacts, dependencies and configuration. */
  trust: true
  skills?: readonly { file: Source; sha256: string }[]
  plugins?: readonly {
    directory: Source
    package: string
    version: string
    sha256: string
    tools: readonly string[]
    id?: string
    config?: Record<string, unknown>
    contextIncludes?: string
  }[]
  /** Exact model-facing names of the host-injected MCP tools. */
  mcpTools?: readonly string[]
}

export interface LockedExtensionOptions {
  manifest: ExtensionLock
  /** Supply already configured adapters, normally created with mcpTool(). */
  mcpTools?: readonly BusinessTool[]
}

const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
export const extensionLocation = z.union([
  z.string().trim().min(1), z.instanceof(URL).transform(url => new URL(url)),
])
export const extensionLock = z.strictObject({
  trust: z.literal(true),
  skills: z.array(z.strictObject({ file: extensionLocation, sha256 })).max(8).default([]),
  plugins: z.array(z.strictObject({
    directory: extensionLocation, package: fields.package, id: fields.id.optional(),
    version: fields.version, tools: fields.tools, config: fields.config,
    contextIncludes: fields.contextIncludes, sha256,
  })).default([]),
  mcpTools: fields.tools.default([]),
})

function local(source: Source): string {
  if (typeof source === 'string' && /^file:/i.test(source)) source = new URL(source)
  if (source instanceof URL) {
    if (source.protocol !== 'file:' || source.host || source.search || source.hash) throw Error()
    source = fileURLToPath(source)
  }
  if (/^[\\/]{2}/.test(source) || (!isAbsolute(source) && /^[\w+.-]+:/.test(source))) throw Error()
  return resolve(source)
}

async function fileDigest(path: string, limit = Infinity): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > limit) throw Error()
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let size = 0
    while (true) {
      const { bytesRead } = await file.read(buffer)
      if (!bytesRead) break
      size += bytesRead
      if (size > limit) throw Error()
      hash.update(buffer.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

async function packageDigest(root: string): Promise<string> {
  const files: [string, string][] = []
  async function visit(directory: string, prefix: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const key = prefix + entry.name
      if (entry.isDirectory()) await visit(path, key + '/')
      else if (entry.isFile()) files.push([key, await fileDigest(path)])
      else throw Error()
    }
  }
  await visit(root, '')
  files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return createHash('sha256').update(JSON.stringify(files)).digest('hex')
}

/** Read local package bytes only. Pin this result during review, separately from startup. */
export async function extensionPackageDigest(directory: Source) {
  try {
    const root = await realpath(local(directory))
    const digest = await packageDigest(root)
    const info = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    return { package: fields.package.parse(info.name), version: fields.version.parse(info.version), sha256: digest }
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a readable, installed plugin directory')
  }
}

export async function prepareLockedExtensions(
  { skills, plugins, mcpTools: expected }: z.infer<typeof extensionLock>,
  injected: BusinessTool[],
) {
  const tools = injected.map(tool => ({ ...tool, parameters: structuredClone(tool.parameters) }))
  const names = new Set(tools.map(tool => tool.name))
  const allowed = new Set(expected)
  if (names.size !== tools.length || allowed.size !== expected.length)
    throw new AppError('INVALID_INPUT', 'Duplicate MCP tool in extension lock')
  if (tools.some(tool => !allowed.has(tool.name)))
    throw new AppError('UNEXPECTED_TOOL', 'Host MCP tool is absent from the extension lock')
  if (names.size !== allowed.size)
    throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Locked MCP tool is missing from host injection')

  // Snapshot host configuration before the first asynchronous artifact check.
  const configured = plugins.map(plugin => ({ ...plugin, config: structuredClone(plugin.config) }))
  const [verifiedSkills, verifiedPlugins] = await Promise.all([
    Promise.all(skills.map(async ({ file, sha256 }) => {
      try {
        const path = local(file)
        if (basename(path) !== 'SKILL.md' || await fileDigest(path, 32 * 1024) !== sha256) throw Error()
        return path
      } catch {
        throw new AppError('INVALID_INPUT', 'Locked SKILL.md is unreadable or changed')
      }
    })),
    Promise.all(configured.map(async ({ directory, package: name, sha256, ...spec }) => {
      try {
        const root = await realpath(local(directory))
        const info = await extensionPackageDigest(root)
        if (info.sha256 !== sha256 || info.package !== name || info.version !== spec.version) throw Error()
        return { source: pathToFileURL(root), trust: true as const, ...spec }
      } catch {
        throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Locked plugin is unreadable or changed: ' + name)
      }
    })),
  ])
  return { skills: verifiedSkills, plugins: verifiedPlugins, tools }
}
