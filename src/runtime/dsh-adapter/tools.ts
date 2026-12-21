import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { requireDsh } from './dependencies.js'

export type { ParameterSchemaSpec }
export type DshTools = typeof import('@deepseek-ai/dsh-tools')

/** Load DSH's tool schema compiler/validators. */
export function loadDshTools(): DshTools {
  return requireDsh<DshTools>('@deepseek-ai/dsh-tools')
}
