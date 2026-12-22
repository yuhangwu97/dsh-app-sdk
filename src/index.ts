export {
  AppError,
  DshError,
  type Code,
  type DshErrorCode,
  type DshErrorOptions,
} from './contracts/errors.js'
export { identity, type Principal, type Context } from './contracts/principal.js'
export type { BusinessTool } from './contracts/tool.js'
export type { Passage, Knowledge } from './contracts/knowledge.js'
export type { Plugin } from './contracts/plugin.js'
export type {
  Model,
  ModelUsage,
  HostModel,
  HostStep,
  HostStepRequest,
  HostStepResult,
} from './contracts/model.js'
export type { RunTrace, RunStatus, TraceSink } from './contracts/trace.js'
export { z } from 'zod'
export { tool } from './runtime/tool.js'
export { workflow, type Workflow } from './orchestration/workflow.js'
export {
  askKnowledge,
  type AnswerOptions,
} from './knowledge/answer.js'
export { textKnowledge } from './knowledge/adapters/memory.js'
export {
  markdownKnowledge,
  type MarkdownDocument,
  type MarkdownKnowledge,
} from './knowledge/adapters/memory.js'
export {
  createAgent,
  type AgentOptions,
  type AgentEvent,
  type AgentGenerateOptions,
  type AgentResult,
  type AgentStreamOptions,
  type Report,
} from './runtime/agent.js'
export type { RuntimeEvent, RuntimeEventSink } from './runtime/events.js'
export {
  createAgentTeam,
  type AgentTeam,
  type TeamOptions,
} from './orchestration/team.js'
export {
  memoryCheckpointStore,
  type CheckpointStore,
  type Review,
  type ApprovalOptions,
  type CheckpointResult,
} from './orchestration/checkpoint.js'
export {
  createMemory,
  type ConversationMemory,
  type MemoryOptions,
  type MemoryScope,
  type MemoryTurn,
  type MemorySnapshot,
} from './governance/memory.js'
export { loadDshPlugin, type DshPluginOptions } from './runtime/dsh-plugin.js'
export {
  loadExtensions,
  type ExtensionOptions,
  type ExtensionLock,
  type LockedExtensionOptions,
  type AppExtensions,
  type McpExtensionConfig,
} from './runtime/extensions.js'
export { loadSkill, type Skill, type SkillInfo } from './runtime/skills.js'
export {
  mcpTool,
  type McpClient,
  type McpV1Client,
  type McpToolOptions,
} from './runtime/mcp.js'
export {
  createApp,
  type DshApp,
  type App,
  type AppConfig,
  type IntegratedApp,
  type IntegratedConfig,
} from './gateway/app.js'
export type { AppPreset, PresetConfig } from './gateway/presets.js'
export type { ComposedApp, ComposedConfig } from './gateway/composed.js'
export type { AppEvent, AppOptions, AppOutcome, CompletedRun } from './gateway/app-events.js'
