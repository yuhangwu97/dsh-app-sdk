import { access, lstat, readFile } from 'node:fs/promises'
import { AppError } from '../contracts/errors.js'
import {
  disableCapabilityTool,
  enableCapabilityTool,
  isCapabilityAllowed,
  isCapabilityExposed,
  readCapabilityPolicy,
  writeCapabilityPolicy,
} from './policy.js'
import { createCapabilityRuntime, type CapabilityRuntime } from './registry.js'
import type { CapabilityPolicy, CapabilitySource, CapabilityTool } from './types.js'

const DEFAULT_POLICY_FILE = 'dsh.capabilities.json'
const DEFAULT_MANIFEST = 'plugins.json'
const MAX_ARGUMENT_BYTES = 64_000
const NAME = /^[^\u0000-\u001f]{1,128}$/
const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

export const capabilitiesUsage =
  'capabilities list [--tenant t] [--app a] [--manifest file] [--config file] [--json] | capabilities tools [--tenant t] [--app a] [--manifest file] [--config file] [--json] | capabilities call <tool> [json|--file args.json] [--tenant t] [--user u] [--app a] [--manifest file] [--config file] [--timeout ms] [--read-only-tools a,b] [--read-only-plugins a,b] [--write-tools a,b] [--json] | capabilities enable|disable <tool...> [--tenant t] [--app a] [--config file] [--json]'

interface Parsed {
  positionals: string[]
  tenant?: string
  user?: string
  app?: string
  manifest?: string
  config?: string
  file?: string
  timeoutMs?: number
  readOnlyTools?: string[]
  readOnlyPlugins?: string[]
  writeTools?: string[]
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'capabilities')
}

function checkName(value: string, label: string): string {
  if (typeof value !== 'string' || !NAME.test(value) || !value.trim()) invalid()
  return value
}

function parse(args: readonly string[]): Parsed {
  const parsed: Parsed = { positionals: [] }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    const take = (): string => {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('-')) invalid()
      index += 1
      return value
    }
    switch (arg) {
      case '--tenant':
        parsed.tenant = checkName(take(), 'tenant')
        break
      case '--user':
        parsed.user = checkName(take(), 'user')
        break
      case '--app':
        parsed.app = checkName(take(), 'app')
        break
      case '--manifest':
        parsed.manifest = take()
        break
      case '--config':
        parsed.config = take()
        break
      case '--file':
        parsed.file = take()
        break
      case '--timeout': {
        const value = take()
        const timeout = Number(value)
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) invalid()
        parsed.timeoutMs = timeout
        break
      }
      case '--read-only-tools':
      case '--read-only-plugins':
      case '--write-tools': {
        const value = take()
        const items = value.split(',').map(item => item.trim())
        if (!items.length || items.some(item => !TOOL_NAME.test(item))) invalid()
        if (new Set(items).size !== items.length) invalid()
        if (arg === '--read-only-tools') parsed.readOnlyTools = items
        else if (arg === '--read-only-plugins') parsed.readOnlyPlugins = items
        else parsed.writeTools = items
        break
      }
      default:
        if (arg.startsWith('-')) invalid()
        parsed.positionals.push(arg)
    }
  }
  return parsed
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

async function readArguments(file: string | undefined, positional: string | undefined): Promise<Record<string, unknown>> {
  let text: string
  if (file !== undefined) {
    if (positional !== undefined) invalid()
    let stat
    try {
      stat = await lstat(file)
    } catch {
      invalid()
    }
    if (!stat.isFile() || stat.size > MAX_ARGUMENT_BYTES) invalid()
    text = await readFile(file, 'utf8')
  } else {
    text = positional ?? '{}'
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_ARGUMENT_BYTES) invalid()
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new AppError('INVALID_INPUT', 'capability arguments')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AppError('INVALID_INPUT', 'capability arguments')
  return value as Record<string, unknown>
}

async function openRuntime(parsed: Parsed, policy: CapabilityPolicy): Promise<CapabilityRuntime> {
  const manifest =
    parsed.manifest !== undefined
      ? parsed.manifest
      : (await exists(DEFAULT_MANIFEST))
        ? DEFAULT_MANIFEST
        : undefined
  const dshPlugins =
    parsed.readOnlyTools !== undefined || parsed.readOnlyPlugins !== undefined || parsed.writeTools !== undefined
      ? {
          ...(parsed.readOnlyTools !== undefined && { readOnlyTools: parsed.readOnlyTools }),
          ...(parsed.readOnlyPlugins !== undefined && { readOnlyPlugins: parsed.readOnlyPlugins }),
          ...(parsed.writeTools !== undefined && { writeTools: parsed.writeTools }),
        }
      : undefined
  return createCapabilityRuntime({
    ...(manifest !== undefined && { plugins: manifest }),
    ...(dshPlugins !== undefined && { dshPlugins }),
    ...(parsed.app !== undefined && { app: parsed.app }),
    // CLI discovery/calls include the native memory pack with an ephemeral in-memory
    // store. Write tools stay blocked without an approval reviewer (`call` -> DENIED).
    memory: true,
    policy,
  })
}

function summarizeTools(
  tools: readonly CapabilityTool[],
  source: CapabilitySource,
  policy: CapabilityPolicy,
  tenant: string,
  app: string | undefined,
) {
  return tools.map(tool => ({
    name: tool.name,
    source,
    readOnly: tool.readOnly,
    exposed: isCapabilityExposed(policy, { ...tool, source }, app),
    allowed: isCapabilityAllowed(policy, { ...tool, source }, { tenant, user: 'capabilities' }, app),
    ...(tool.origin !== undefined && { origin: tool.origin }),
    ...(tool.originalName !== undefined && { originalName: tool.originalName }),
    ...(tool.requiresApproval === true && { requiresApproval: true }),
    description: tool.description,
  }))
}

/** Run one `dsh-app capabilities` subcommand. Returns a printable result object or undefined. */
export async function capabilitiesCommand(
  args: readonly string[],
  options: { json?: boolean; signal?: AbortSignal } = {},
): Promise<unknown> {
  if (!args.length || args[0] === '--help') return { usage: capabilitiesUsage }
  const command = args[0]
  if (!['list', 'tools', 'call', 'enable', 'disable'].includes(command)) invalid()
  const parsed = parse(args.slice(1))
  const tenant = parsed.tenant ?? 'local'
  if (command === 'enable' || command === 'disable') {
    if (!parsed.positionals.length || parsed.user !== undefined || parsed.timeoutMs !== undefined)
      invalid()
    for (const tool of parsed.positionals) if (!TOOL_NAME.test(tool)) invalid()
    const configFile = parsed.config ?? DEFAULT_POLICY_FILE
    const policy = await readCapabilityPolicy(configFile)
    let next = policy
    for (const tool of parsed.positionals)
      next =
        command === 'enable'
          ? enableCapabilityTool(next, tool, tenant, parsed.app)
          : disableCapabilityTool(next, tool, tenant, parsed.app)
    const saved = await writeCapabilityPolicy(configFile, next)
    return {
      policy: configFile,
      tenant,
      ...(parsed.app !== undefined && { app: parsed.app }),
      ...(command === 'enable' ? { enabled: parsed.positionals } : { disabled: parsed.positionals }),
      tenants: Object.keys(saved.tenants ?? {}),
    }
  }
  if (parsed.file !== undefined && command !== 'call') invalid()
  if (command === 'call' && parsed.positionals.length < 1) invalid()
  if (command !== 'call' && parsed.positionals.length) invalid()
  const configFile = parsed.config ?? DEFAULT_POLICY_FILE
  const policy = await readCapabilityPolicy(configFile)
  let runtime: CapabilityRuntime | undefined
  try {
    runtime = await openRuntime(parsed, policy)
    if (command === 'list') {
      const descriptors = await runtime.list()
      return {
        tenant,
        ...(parsed.app !== undefined && { app: parsed.app }),
        capabilities: descriptors.map(descriptor => ({
          id: descriptor.id,
          source: descriptor.source,
          version: descriptor.version,
          health: descriptor.health,
          blocked: descriptor.blocked,
          tools: summarizeTools(descriptor.tools, descriptor.source, policy, tenant, parsed.app),
        })),
      }
    }
    if (command === 'tools') {
      const descriptors = await runtime.list()
      return {
        tenant,
        ...(parsed.app !== undefined && { app: parsed.app }),
        tools: descriptors.flatMap(descriptor => summarizeTools(descriptor.tools, descriptor.source, policy, tenant, parsed.app)),
      }
    }
    const [tool, positional] = parsed.positionals
    const toolArgs = await readArguments(parsed.file, positional)
    const signal =
      parsed.timeoutMs !== undefined
        ? AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(parsed.timeoutMs)])
        : options.signal
    const text = await runtime.call(tool!, toolArgs, {
      tenant,
      user: parsed.user ?? 'cli',
      ...(parsed.app !== undefined && { app: parsed.app }),
      ...(signal !== undefined && { signal }),
    })
    if (options.json) return { tool, text }
    console.log(text)
    return undefined
  } finally {
    await runtime?.close()
  }
}
