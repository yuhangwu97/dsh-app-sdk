import { AppError } from '../contracts/errors.js'
import type { BusinessTool } from '../contracts/tool.js'
import { webTools, type WebToolsOptions } from '../connectors/web.js'
import type { CapabilityDescriptor, CapabilityProvider, CapabilityTool } from './types.js'
import { sdkVersion } from './version.js'

function describeTool(tool: BusinessTool): CapabilityTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { type: 'object', properties: tool.parameters, additionalProperties: false },
    readOnly: true,
    origin: 'web',
  }
}

/**
 * Native web pack provider over the host-owned web tools. It exposes only
 * read-only tools; the capability runtime wraps them with policy, authorization
 * and output bounds and reuses the compiled parameter map from the underlying tool.
 */
export function nativeWebProvider(options: WebToolsOptions = {}): CapabilityProvider {
  let tools: BusinessTool[] | undefined
  const build = (): BusinessTool[] => (tools ??= webTools(options))
  const descriptor = (): CapabilityDescriptor => ({
    id: 'web',
    source: 'native',
    version: sdkVersion(),
    tools: build().map(describeTool),
    blocked: [],
    health: { state: 'ready' },
  })
  return {
    id: 'web',
    source: 'native',
    version: sdkVersion(),
    async describe() {
      try {
        return { tools: descriptor().tools, health: { state: 'ready' as const } }
      } catch {
        return { tools: [], health: { state: 'unavailable' as const, detail: 'web pack unavailable' } }
      }
    },
    async invoke(tool, args, context) {
      const target = build().find(entry => entry.name === tool)
      if (!target) throw new AppError('DENIED', tool)
      return target.invoke(args, { principal: context.principal, signal: context.signal })
    },
  }
}
