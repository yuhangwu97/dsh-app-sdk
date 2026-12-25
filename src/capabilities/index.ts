/**
 * Capability layer: native web tools plus adopted DSH plugin tools under one
 * policy/authorization/approval model, with optional enterprise policy storage,
 * per-tenant quotas and audit events. The capability subpath is the only public
 * surface for installing and calling capabilities; provider implementations stay
 * behind the CapabilityProvider contract.
 */
export type {
  CapabilityApprovalContext,
  CapabilityApprovalOptions,
  CapabilityApprovalReview,
  CapabilityBlockedTool,
  CapabilityDescriptor,
  CapabilityHealth,
  CapabilityInvokeContext,
  CapabilityPolicy,
  CapabilityPolicyRule,
  CapabilityPolicyTenant,
  CapabilityProvider,
  CapabilitySource,
  CapabilityTool,
} from './types.js'
export {
  parseCapabilityPolicy,
  readCapabilityPolicy,
  writeCapabilityPolicy,
  isCapabilityAllowed,
  isCapabilityApproval,
  isCapabilityExposed,
  enableCapabilityTool,
  disableCapabilityTool,
} from './policy.js'
export {
  createCapabilityRuntime,
  type CapabilityCallOptions,
  type CapabilityRuntime,
  type CapabilityRuntimeOptions,
} from './registry.js'
export { nativeWebProvider } from './web-provider.js'
export {
  CAPABILITY_MEMORY_PROVIDER_ID,
  CAPABILITY_MEMORY_SEARCH_OUTPUT_BYTES,
  CAPABILITY_MEMORY_TOOL_NAMES,
  nativeMemoryProvider,
  type CapabilityMemoryOptions,
  type CapabilityMemoryToolName,
} from './memory.js'
export {
  CAPABILITY_MEMORY_DEFAULT_LIMIT,
  CAPABILITY_MEMORY_FILE_MAX_BYTES,
  CAPABILITY_MEMORY_MAX_ID_CHARS,
  CAPABILITY_MEMORY_MAX_LIMIT,
  CAPABILITY_MEMORY_MAX_NAMESPACE_CHARS,
  CAPABILITY_MEMORY_MAX_QUERY_CHARS,
  CAPABILITY_MEMORY_MAX_RECORDS,
  CAPABILITY_MEMORY_MAX_SCOPES,
  CAPABILITY_MEMORY_MAX_SOURCE_CHARS,
  CAPABILITY_MEMORY_MAX_TAGS,
  CAPABILITY_MEMORY_MAX_TAG_CHARS,
  CAPABILITY_MEMORY_MAX_TEXT_BYTES,
  CAPABILITY_MEMORY_MAX_TEXT_CHARS,
  CAPABILITY_MEMORY_RECORD_LIMIT,
  clipMemoryText,
  createCapabilityMemoryStore,
  createFileCapabilityMemoryStore,
  createMemoryCapabilityMemoryStore,
  memoryMatchScore,
  type CapabilityMemoryForgetResult,
  type CapabilityMemoryQuery,
  type CapabilityMemoryRecord,
  type CapabilityMemoryScope,
  type CapabilityMemoryStore,
  type CapabilityMemoryStoreFactoryOptions,
  type CapabilityMemoryStoreOptions,
  type CapabilityMemoryWrite,
} from './memory-store.js'
export {
  classifyDshPluginTool,
  dshPluginProvider,
  type DshPluginClassificationOptions,
  type DshPluginProviderOptions,
  type DshPluginToolClassification,
  type DshPluginWorkerFactory,
  type DshPluginWorkerLike,
} from './dsh-plugin.js'
export { capabilitiesCommand, capabilitiesUsage } from './cli.js'
export { buildCapabilityInputSchema } from './schema.js'
export {
  boundCapabilityOutput,
  capabilityApprovalSummary,
  createCapabilityWriteTool,
  resolveCapabilityApprovalOptions,
  type ResolvedCapabilityApproval,
} from './approval.js'
export {
  createFileCapabilityPolicyStore,
  createMemoryCapabilityPolicyStore,
  type CapabilityPolicySnapshot,
  type CapabilityPolicyStore,
} from './policy-store.js'
export {
  createPostgresCapabilityPolicyStore,
  postgresCapabilityPolicySchema,
  type PostgresCapabilityPolicyStoreOptions,
} from './postgres.js'
export {
  createCapabilityQuotas,
  type CapabilityQuotaOptions,
  type CapabilityQuotas,
} from './quota.js'
export {
  createPostgresCapabilityQuotas,
  postgresCapabilityQuotaSchema,
  type PostgresCapabilityQuotaOptions,
} from './quota-postgres.js'
export {
  CAPABILITY_AUDIT_TYPES,
  createAuditJournalSink,
  createMemoryCapabilityAuditSink,
  createSafeCapabilityAuditSink,
  normalizeCapabilityAuditEvent,
  type CapabilityAuditEvent,
  type CapabilityAuditJournal,
  type CapabilityAuditOutcome,
  type CapabilityAuditSink,
  type CapabilityAuditType,
  type MemoryCapabilityAuditSink,
} from './audit.js'
export * from '../connectors/web.js'
export * from '../connectors/notify.js'
export {
  createPostgresCapabilityMemoryStore,
  postgresCapabilityMemoryStoreSchema,
  type PostgresCapabilityMemoryStoreOptions,
} from './memory-postgres.js'
export {
  createCompressedMemory,
  createMemoryDepthStore,
  createSemanticMemoryStore,
  type MemoryAuthorize,
  type MemoryAuthorizeAction,
  type MemoryCompress,
  type MemoryDepthOptions,
  type MemoryDepthPruneResult,
  type MemoryDepthStore,
  type MemoryEmbedding,
  type MemoryRerank,
  type SemanticMemoryCandidate,
  type SemanticMemoryOptions,
} from './memory-depth.js'
