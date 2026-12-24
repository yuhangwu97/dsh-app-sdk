/**
 * @yuhangwu97/dsh-app-guardrails
 *
 * Framework-agnostic write guardrail kernel:
 * authorize -> approve -> execute(idempotencyKey) -> reconcile -> receipt/audit.
 *
 * The root entry is self-contained (no DSH, no SDK, no MCP client, no framework
 * imports). MCP lives in `@yuhangwu97/dsh-app-guardrails/mcp`; structural adapters
 * live in `@yuhangwu97/dsh-app-guardrails/adapters/*`.
 */
export {
  GUARDRAIL_ERROR_CODES,
  GUARDRAIL_ERROR_DEFAULTS,
  GuardrailError,
  isGuardrailErrorCode,
  type GuardrailErrorCode,
  type GuardrailErrorDefault,
  type GuardrailErrorOptions,
} from './errors.js'
export { identity, type GuardrailPrincipal } from './principal.js'
export { summarizeArgs } from './summary.js'
export {
  classifyToolFlags,
  validateToolPolicy,
  validateToolPolicyList,
  type ClassifiedTool,
  type ToolClassification,
  type ToolFlags,
  type ToolPolicy,
} from './classification.js'
export {
  createFileReceiptStore,
  createMemoryReceiptStore,
  type Receipt,
  type ReceiptStatus,
  type ReceiptStore,
} from './stores.js'
export {
  createWriteGuardrail,
  type ApprovalRequest,
  type ApprovalStatus,
  type ApprovalView,
  type AuditEvent,
  type AuditEventType,
  type AuditSink,
  type ExecuteContext,
  type GuardrailApprovalPolicy,
  type GuardrailCallOptions,
  type GuardrailCallResult,
  type GuardrailDecision,
  type GuardrailDecisionResult,
  type GuardrailReconcileResult,
  type GuardrailResumeResult,
  type GuardrailTool,
  type ReconcileContext,
  type ReconcileResult,
  type ToolDescription,
  type WriteGuardrail,
  type WriteGuardrailOptions,
} from './kernel.js'
export {
  DEFAULT_TIMEOUT_MS,
  MAX_ARGS_BYTES,
  MAX_AUDIT_EVENTS,
  MAX_APPROVALS,
  MAX_IDEMPOTENCY_KEY_CHARS,
  MAX_OUTPUT_BYTES,
  MAX_OUTPUT_BYTES_LIMIT,
  MAX_SUMMARY_CHARS,
  defaultIdempotencyKey,
} from './internal.js'
