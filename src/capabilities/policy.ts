import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { CapabilityPolicy, CapabilityPolicyRule, CapabilityPolicyTenant, CapabilitySource } from './types.js'

const MAX_POLICY_BYTES = 256 * 1024
const MAX_ENTRIES = 1024
const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const SCOPE_NAME = /^[^\u0000-\u001f]{1,128}$/

const toolNames = z.array(z.string().regex(TOOL_NAME)).max(256)
const scopeName = z.string().regex(SCOPE_NAME).refine(value => value.trim().length > 0)
const ruleSpec = z.strictObject({
  allow: toolNames.optional(),
  deny: toolNames.optional(),
})
const tenantSpec = z.strictObject({
  allow: toolNames.optional(),
  deny: toolNames.optional(),
  apps: z.record(scopeName, ruleSpec).optional(),
})
const policySpec = z.strictObject({
  version: z.literal(1),
  deny: toolNames.optional(),
  tenants: z.record(scopeName, tenantSpec).optional(),
  approval: toolNames.optional(),
})

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability policy')
}

/** Validate and clone a policy document; unknown keys, bad names and oversized tables fail closed. */
export function parseCapabilityPolicy(value: unknown): CapabilityPolicy {
  const parsed = policySpec.safeParse(value)
  if (!parsed.success) invalid()
  const tenants = parsed.data.tenants ?? {}
  let count = Object.keys(tenants).length + (parsed.data.deny?.length ?? 0) + (parsed.data.approval?.length ?? 0)
  for (const tenant of Object.values(tenants)) {
    count += (tenant.allow?.length ?? 0) + (tenant.deny?.length ?? 0) + Object.keys(tenant.apps ?? {}).length
    for (const app of Object.values(tenant.apps ?? {}))
      count += (app.allow?.length ?? 0) + (app.deny?.length ?? 0)
    if (count > 4096) invalid()
  }
  if (count > MAX_ENTRIES * 4) invalid()
  const clone = structuredClone(parsed.data) as CapabilityPolicy
  return clone
}

function isFileMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

/** Read a local capability policy. A missing file is the empty policy. */
export async function readCapabilityPolicy(file: string): Promise<CapabilityPolicy> {
  let stat
  try {
    stat = await lstat(file)
  } catch (error) {
    if (isFileMissing(error)) return { version: 1 }
    throw new AppError('INVALID_INPUT', 'Invalid capability policy')
  }
  if (!stat.isFile() || stat.size > MAX_POLICY_BYTES) invalid()
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    invalid()
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_POLICY_BYTES) invalid()
  try {
    return parseCapabilityPolicy(JSON.parse(raw))
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid()
  }
}

/** Atomically write a validated local capability policy (0600, temp file in the same directory). */
export async function writeCapabilityPolicy(file: string, policy: CapabilityPolicy): Promise<CapabilityPolicy> {
  const parsed = parseCapabilityPolicy(policy)
  try {
    await mkdir(dirname(file), { recursive: true })
  } catch {
    throw new AppError('INVALID_INPUT', 'Invalid capability policy')
  }
  try {
    const stat = await lstat(file)
    if (!stat.isFile()) invalid()
  } catch (error) {
    if (!isFileMissing(error)) {
      if (error instanceof AppError) throw error
      invalid()
    }
  }
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(parsed, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {})
    if (error instanceof AppError) throw error
    throw new AppError('INVALID_INPUT', 'Invalid capability policy')
  }
  return parsed
}

/** Whether the canonical tool name is globally classified as requiring host approval. */
export function isCapabilityApproval(policy: CapabilityPolicy, name: string): boolean {
  return TOOL_NAME.test(name) && policy.approval?.includes(name) === true
}

function ruleAllows(rule: CapabilityPolicyRule | undefined, name: string): boolean {
  return rule?.allow?.includes(name) === true
}

function ruleDenies(rule: CapabilityPolicyRule | undefined, name: string): boolean {
  return rule?.deny?.includes(name) === true
}

/**
 * Resolve whether a tool is allowed for a principal/app. Global and app denies
 * always win; native read-only tools are enabled by default unless the tenant
 * denies them; every other tool needs an allow entry. An app-level allow list is
 * authoritative for that app and replaces the tenant allow/deny defaults.
 */
export function isCapabilityAllowed(
  policy: CapabilityPolicy,
  tool: { name: string; source?: CapabilitySource; readOnly?: boolean },
  principal: Principal,
  app?: string,
): boolean {
  if (!principal.tenant || !principal.user) return false
  if (policy.deny?.includes(tool.name)) return false
  if (!TOOL_NAME.test(tool.name)) return false
  // A read-only native tool cannot be approval-classified; fail closed everywhere.
  if (tool.source === 'native' && tool.readOnly && policy.approval?.includes(tool.name)) return false
  const tenant = policy.tenants?.[principal.tenant]
  const appRule = app && tenant?.apps ? tenant.apps[app] : undefined
  if (ruleDenies(appRule, tool.name)) return false
  if (tool.source === 'native' && tool.readOnly) return !ruleDenies(tenant, tool.name)
  // An app-level allow list is authoritative for that app and replaces the tenant
  // allow/deny defaults (global and app denies still win above).
  if (appRule?.allow !== undefined) return ruleAllows(appRule, tool.name)
  if (ruleDenies(tenant, tool.name)) return false
  return ruleAllows(tenant, tool.name)
}

/**
 * Whether a tool should be visible to at least one principal under this policy.
 * When an app scope is given, app-level allow lists replace the tenant allow list
 * for those tenants, so an app-scoped runtime never exposes a tool that only
 * another app or the tenant default allows.
 */
export function isCapabilityExposed(
  policy: CapabilityPolicy,
  tool: { name: string; source?: CapabilitySource; readOnly?: boolean },
  app?: string,
): boolean {
  if (policy.deny?.includes(tool.name)) return false
  // A read-only native tool cannot be approval-classified; fail closed everywhere.
  if (tool.source === 'native' && tool.readOnly && policy.approval?.includes(tool.name)) return false
  if (tool.source === 'native' && tool.readOnly) return true
  for (const tenant of Object.values(policy.tenants ?? {})) {
    const appRule = app !== undefined ? tenant.apps?.[app] : undefined
    if (appRule?.deny?.includes(tool.name)) continue
    if (app !== undefined) {
      if (appRule?.allow !== undefined) {
        if (appRule.allow.includes(tool.name)) return true
        continue
      }
      if (!tenant.deny?.includes(tool.name) && tenant.allow?.includes(tool.name)) return true
      continue
    }
    if (appRule === undefined) {
      for (const rule of Object.values(tenant.apps ?? {}))
        if (rule.allow?.includes(tool.name)) return true
    }
    if (!tenant.deny?.includes(tool.name) && tenant.allow?.includes(tool.name)) return true
    if (tenant.allow === undefined) {
      for (const rule of Object.values(tenant.apps ?? {}))
        if (rule.allow?.includes(tool.name)) return true
    }
  }
  return false
}

function validateName(name: string, pattern: RegExp): string {
  if (typeof name !== 'string' || !pattern.test(name)) invalid()
  return name
}

function setRule(policy: CapabilityPolicy, tenantName: string, toolName: string, app: string | undefined, allow: boolean) {
  const tenant = { ...(policy.tenants?.[tenantName] ?? {}) }
  const target = app ? { ...(tenant.apps?.[app] ?? {}) } : tenant
  const next: CapabilityPolicyRule = { ...target }
  if (allow) {
    next.allow = [...new Set([...(next.allow ?? []), toolName])].sort()
    if (next.deny?.length) next.deny = next.deny.filter(entry => entry !== toolName)
    if (!next.deny?.length) delete next.deny
  } else {
    next.deny = [...new Set([...(next.deny ?? []), toolName])].sort()
    if (next.allow?.length) next.allow = next.allow.filter(entry => entry !== toolName)
    if (!next.allow?.length) delete next.allow
  }
  if (app) tenant.apps = { ...(tenant.apps ?? {}), [app]: next }
  else {
    tenant.allow = next.allow
    tenant.deny = next.deny
    if (!tenant.allow) delete tenant.allow
    if (!tenant.deny) delete tenant.deny
  }
  return { ...policy, tenants: { ...(policy.tenants ?? {}), [tenantName]: tenant } }
}

/** Add a tool to the allow list for a tenant or app (and remove it from that scope's deny list). */
export function enableCapabilityTool(
  policy: CapabilityPolicy,
  toolName: string,
  tenantName: string,
  app?: string,
): CapabilityPolicy {
  validateName(toolName, TOOL_NAME)
  validateName(tenantName, SCOPE_NAME)
  if (app !== undefined) validateName(app, SCOPE_NAME)
  return parseCapabilityPolicy(setRule(policy, tenantName, toolName, app, true))
}

/** Deny a tool for a tenant or app (and remove it from that scope's allow list). */
export function disableCapabilityTool(
  policy: CapabilityPolicy,
  toolName: string,
  tenantName: string,
  app?: string,
): CapabilityPolicy {
  validateName(toolName, TOOL_NAME)
  validateName(tenantName, SCOPE_NAME)
  if (app !== undefined) validateName(app, SCOPE_NAME)
  return parseCapabilityPolicy(setRule(policy, tenantName, toolName, app, false))
}
