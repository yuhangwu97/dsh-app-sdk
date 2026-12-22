import { lstat } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { AppError } from '../contracts/errors.js'
import {
  mcpExtensionSchema,
  mcpNaming,
  mcpTransportSchema,
  probeMcpTools,
  type McpExtensionConfig,
} from '../runtime/mcp-extensions.js'
import {
  EXTENSION_CONFIG_KEYS,
  loadRawExtensionConfig,
  saveRawExtensionConfig,
} from './extensions-file.js'

const { idPattern, remoteNamePattern } = mcpNaming
const defaultConfig = 'dsh.extensions.json'
const resultForOutput = 'structured'

interface ParsedArgs {
  id?: string
  config: string
  tools?: string[]
  positionals: string[]
}

function invalid(detail?: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function parseArgs(args: readonly string[]): ParsedArgs {
  if (!Array.isArray(args)) invalid('Expected add mcp arguments')
  const parsed: ParsedArgs = { config: defaultConfig, positionals: [] }
  let literal = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (typeof arg !== 'string') invalid('Expected add mcp arguments')
    if (!literal && arg === '--') {
      literal = true
      continue
    }
    if (!literal && arg.startsWith('--')) {
      const equals = arg.indexOf('=')
      const flag = equals === -1 ? arg : arg.slice(0, equals)
      if (flag !== '--id' && flag !== '--config' && flag !== '--tools')
        invalid('Unknown add mcp option')
      let value: string | undefined
      if (equals === -1) {
        value = args[++index]
        if (value === '--' || (typeof value === 'string' && value.startsWith('--')))
          invalid('Missing add mcp option value')
      } else {
        value = arg.slice(equals + 1)
      }
      if (typeof value !== 'string' || value.trim() === '') invalid('Missing add mcp option value')
      if (flag === '--id') {
        if (!idPattern.test(value)) invalid('Invalid MCP extension id')
        if (parsed.id !== undefined) invalid('Duplicate --id')
        parsed.id = value
      } else if (flag === '--config') {
        parsed.config = value
      } else {
        if (parsed.tools !== undefined) invalid('Duplicate --tools')
        const names = value.split(',').map(name => name.trim())
        if (names.some(name => name === '')) invalid('Expected --tools a,b')
        parsed.tools = [...new Set(names)]
      }
      continue
    }
    parsed.positionals.push(arg)
  }
  if (parsed.positionals.length === 0) invalid('Expected an MCP url or command')
  return parsed
}

function localNames(remoteNames: readonly string[]): string[] {
  const used = new Set<string>()
  return remoteNames.map(remote => {
    let base = remote.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')
    if (base === '') base = 'tool'
    if (!/^[A-Za-z]/.test(base)) base = 'mcp_' + base
    // Leave room for a _2/_3 suffix without exceeding the 64-character tool name.
    base = base.slice(0, 60)
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(base)) base = 'mcp_tool'
    let name = base
    for (let suffix = 2; used.has(name); suffix++) name = base + '_' + suffix
    used.add(name)
    return name
  })
}

function deriveId(transport: { url?: string; command?: string }): string {
  let base = 'server'
  if (transport.url !== undefined) {
    try {
      base = new URL(transport.url).hostname
    } catch {
      base = 'server'
    }
  } else if (transport.command !== undefined) {
    base = basename(transport.command).replace(/\.(exe|cmd|bat|js|mjs|cjs|py|sh)$/i, '')
  }
  const cleaned = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 52)
  return ('mcp-' + (cleaned === '' ? 'server' : cleaned)).slice(0, 64)
}

function shownPath(target: string): string {
  const relativePath = relative(process.cwd(), target)
  if (relativePath === '' || relativePath.startsWith('..' + sep) || isAbsolute(relativePath))
    return target
  return './' + relativePath.split(sep).join('/')
}

async function readConfig(file: string): Promise<Record<string, unknown>> {
  try {
    const info = await lstat(file)
    if (!info.isFile()) invalid('Expected a regular dsh.extensions.json')
    return await loadRawExtensionConfig(file)
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: 1 }
    throw new AppError('INVALID_INPUT', 'Could not read dsh.extensions.json')
  }
}

function validateExisting(
  raw: Record<string, unknown>,
  id: string,
): { entries: McpExtensionConfig[]; names: Set<string> } {
  for (const key of Object.keys(raw)) {
    if (!(EXTENSION_CONFIG_KEYS as readonly string[]).includes(key))
      invalid('Unknown dsh.extensions.json key')
  }
  if (raw.version !== undefined && raw.version !== 1) invalid('Unsupported extension config version')
  if (raw.mcp === undefined) return { entries: [], names: new Set() }
  if (!Array.isArray(raw.mcp)) invalid('Invalid mcp extension list')
  const entries: McpExtensionConfig[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const entry of raw.mcp) {
    const parsed = mcpExtensionSchema.safeParse(entry)
    if (!parsed.success) invalid('Invalid MCP extension entry')
    if (parsed.data.id === id || ids.has(parsed.data.id)) invalid('MCP extension id already exists')
    ids.add(parsed.data.id)
    for (const tool of parsed.data.tools) {
      // Every MCP server shares the host's local tool namespace.
      if (names.has(tool.name)) invalid('Duplicate MCP tool name')
      names.add(tool.name)
    }
    entries.push(parsed.data)
  }
  return { entries, names }
}

/**
 * `dsh-app add mcp <url | command [args...]> [--id id] [--config file] [--tools a,b]`
 *
 * Probes the server before touching the config. On any failure the existing
 * config is left untouched (no write, no partial entry).
 */
export async function addMcpCommand(args: string[]): Promise<object> {
  const parsed = parseArgs(args)
  const urlMode = /^https?:\/\//i.test(parsed.positionals[0])
  let transport
  if (urlMode) {
    if (parsed.positionals.length !== 1) invalid('Expected one MCP url')
    transport = mcpTransportSchema.safeParse({ url: parsed.positionals[0] })
  } else {
    const [command, ...argv] = parsed.positionals
    transport = mcpTransportSchema.safeParse(argv.length === 0 ? { command } : { command, args: argv })
  }
  if (!transport.success) invalid('Invalid MCP transport')
  const transportConfig = transport.data

  const discovered = await probeMcpTools(transportConfig)
  if (discovered.length === 0) throw new AppError('PLUGIN_CAPABILITY_MISSING', 'MCP server exposes no tools')

  let selected = discovered
  if (parsed.tools !== undefined) {
    const wanted = new Set(parsed.tools)
    for (const name of wanted) {
      if (!discovered.some(tool => tool.name === name))
        invalid('Unknown MCP tool in --tools')
    }
    selected = discovered.filter(tool => wanted.has(tool.name))
  }
  if (selected.length === 0) invalid('No MCP tools selected')
  for (const tool of selected) {
    if (!remoteNamePattern.test(tool.name)) invalid('Unsupported MCP tool name')
  }

  const names = localNames(selected.map(tool => tool.name))
  const tools = selected.map((tool, index) => ({
    name: names[index],
    remoteName: tool.name,
    description:
      tool.description !== undefined && tool.description.trim() !== ''
        ? tool.description.trim().slice(0, 2048)
        : 'MCP tool ' + tool.name,
    result: tool.outputSchema !== undefined ? resultForOutput : ('text' as const),
  }))

  const id = parsed.id ?? deriveId(transportConfig)
  if (!idPattern.test(id)) invalid('Invalid MCP extension id')

  const configPath = resolve(parsed.config)
  const raw = await readConfig(configPath)
  const existing = validateExisting(raw, id)
  for (const name of names) {
    if (existing.names.has(name)) invalid('MCP tool name already exists')
  }

  const entry: Record<string, unknown> = {
    id,
    ...Object.fromEntries(Object.entries(transportConfig).filter(([, value]) => value !== undefined)),
    tools,
    allow: { tenants: ['local'] },
  }
  const validated = mcpExtensionSchema.safeParse(entry)
  if (!validated.success) invalid('Invalid MCP extension configuration')

  await saveRawExtensionConfig(configPath, {
    ...raw,
    version: 1,
    mcp: [...existing.entries, validated.data],
  })

  return {
    mcp: {
      id,
      transport: urlMode ? 'http' : 'stdio',
      tools: tools.map(tool => ({
        name: tool.name,
        remoteName: tool.remoteName,
        description: tool.description,
      })),
      config: configPath,
      trust: 'tools run under host privileges',
    },
    next: `createAgent({ extensions: '${shownPath(configPath)}' })`,
  }
}
