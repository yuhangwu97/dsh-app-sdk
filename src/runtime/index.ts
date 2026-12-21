export { tool } from './tool.js'
export {
  createAgent,
  type AgentOptions,
  type AgentEvent,
  type AgentGenerateOptions,
  type AgentResult,
  type AgentStreamOptions,
  type Report,
} from './agent.js'
export type { RuntimeOptions } from './run-types.js'
export type { RuntimeEvent, RuntimeEventSink } from './events.js'
export type { HostModel, HostStep, HostStepRequest, HostStepResult } from '../contracts/model.js'
export { loadPlugins, loadApprovedPlugins, type ApprovedPluginOptions } from './plugin-loader.js'
export * from './mcp.js'
export * from './skills.js'
export { loadDshPlugin, inspectDshPlugin, type DshPluginOptions } from './dsh-plugin.js'
export * from './extensions.js'
