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
export * from './context.js'

export {
  MIDDLEWARE_DEFAULT_CACHE_TTL_MS,
  MIDDLEWARE_DEFAULT_TIMEOUT_MS,
  MIDDLEWARE_MAX_BACKOFF_MS,
  MIDDLEWARE_MAX_CACHE_ENTRIES,
  MIDDLEWARE_MAX_CACHE_TTL_MS,
  MIDDLEWARE_MAX_RETRIES,
  MIDDLEWARE_MAX_TIMEOUT_MS,
  cache,
  cacheModel,
  fallback,
  metrics,
  metricsModel,
  mock,
  redact,
  redactMiddlewareValue,
  repairJson,
  retry,
  retryModel,
  routing,
  timeout,
  timeoutModel,
  validate,
  wrapModel,
  wrapTool,
  type CacheMiddlewareOptions,
  type FallbackMiddlewareOptions,
  type JsonRepairMiddlewareOptions,
  type MetricsMiddlewareOptions,
  type MockMiddlewareOptions,
  type ModelCacheMiddlewareOptions,
  type ModelMetricEvent,
  type ModelMetricsMiddlewareOptions,
  type ModelMiddleware,
  type ModelMiddlewareContext,
  type ModelNext,
  type ModelRetryMiddlewareOptions,
  type ModelRoutingOptions,
  type RedactMiddlewareOptions,
  type RetryMiddlewareOptions,
  type TimeoutMiddlewareOptions,
  type ToolMetricEvent,
  type ToolMiddleware,
  type ToolMiddlewareContext,
  type ToolNext,
  type ValidateMiddlewareOptions,
  type WrapModelOptions,
  type WrapToolOptions,
} from './middleware.js'
