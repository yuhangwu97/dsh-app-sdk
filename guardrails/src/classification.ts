import { fail, isPlainObject, MAX_TOOL_NAME, MAX_TOOL_POLICY_NAMES } from './internal.js'

export type ToolClassification = 'read' | 'write'

export interface ToolPolicy {
  readTools?: readonly string[]
  writeTools?: readonly string[]
}

export interface ClassifiedTool {
  name: string
  classification: ToolClassification
  reason: string
}

export interface ToolFlags {
  name: string
  readOnlyHint?: unknown
  destructiveHint?: unknown
}

export function validateToolPolicyList(value: unknown, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_TOOL_POLICY_NAMES) fail('INVALID_INPUT', 'Invalid ' + field)
  const names: string[] = []
  for (const name of value) {
    if (typeof name !== 'string' || !name.trim() || name.length > MAX_TOOL_NAME || names.includes(name))
      fail('INVALID_INPUT', 'Invalid ' + field)
    names.push(name)
  }
  return names
}

export function validateToolPolicy(policy: ToolPolicy): { readTools: string[]; writeTools: string[] } {
  if (!isPlainObject(policy)) fail('INVALID_INPUT', 'Invalid tool policy')
  const readTools = validateToolPolicyList(policy.readTools, 'readTools')
  const writeTools = validateToolPolicyList(policy.writeTools, 'writeTools')
  if (readTools.some((name) => writeTools.includes(name))) fail('INVALID_INPUT', 'Conflicting tool policy')
  return { readTools, writeTools }
}

/**
 * Conservative classification: host policy overrides; a read-only hint is trusted only
 * when it is not contradicted by a destructive hint; missing/unknown flags mean write.
 */
export function classifyToolFlags(flags: ToolFlags, policy: ToolPolicy = {}): ClassifiedTool {
  if (!isPlainObject(flags) || typeof flags.name !== 'string' || !flags.name.trim() || flags.name.length > MAX_TOOL_NAME)
    fail('INVALID_INPUT', 'Invalid tool descriptor')
  const { readTools, writeTools } = validateToolPolicy(policy)
  if (writeTools.includes(flags.name))
    return { name: flags.name, classification: 'write', reason: 'host writeTools policy' }
  if (readTools.includes(flags.name))
    return { name: flags.name, classification: 'read', reason: 'host readTools policy' }
  const readOnly = flags.readOnlyHint
  const destructive = flags.destructiveHint
  if (readOnly === true && destructive !== true)
    return { name: flags.name, classification: 'read', reason: 'readOnly hint' }
  if (readOnly === true && destructive === true)
    return { name: flags.name, classification: 'write', reason: 'contradictory hints treated as write' }
  if (readOnly === false || destructive === true)
    return { name: flags.name, classification: 'write', reason: 'write hints' }
  return { name: flags.name, classification: 'write', reason: 'unknown hints treated as write' }
}
