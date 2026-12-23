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
export { dshPluginProvider, type DshPluginProviderOptions } from './dsh-plugin.js'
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
