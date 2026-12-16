import type { Context } from './principal.js'

export interface BusinessTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  invoke(args: unknown, context: Context): Promise<string>
}
