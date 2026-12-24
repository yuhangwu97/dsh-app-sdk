/**
 * Self-contained guardrail error contract.
 *
 * The package must not depend on the core SDK. These 26 code names mirror the
 * existing SDK error codes so adapters can map failures without introducing a
 * 27th code (notably no CAPABILITY_UNAVAILABLE). Statuses and retryability keep
 * the same meaning as the SDK error table.
 */
export const GUARDRAIL_ERROR_CODES = [
  'ABORTED',
  'BODY_TOO_LARGE',
  'DELEGATION_LIMIT',
  'DENIED',
  'INSTALL_FAILED',
  'INSUFFICIENT_EVIDENCE',
  'INVALID_INPUT',
  'INVALID_OUTPUT',
  'MEMORY_CONFLICT',
  'METHOD_NOT_ALLOWED',
  'MISSING_RECEIPT',
  'MODEL_LIMIT',
  'MODEL_UNAVAILABLE',
  'NOT_CONFIGURED',
  'NOT_FOUND',
  'PLUGIN_CAPABILITY_MISSING',
  'PLUGIN_CONFLICT',
  'QUOTA_EXCEEDED',
  'REVISION_CONFLICT',
  'RUNTIME_FAILED',
  'TENANT_BUSY',
  'TIMEOUT',
  'TOOL_FAILED',
  'UNAUTHORIZED',
  'UNEXPECTED_TOOL',
  'UNSUPPORTED_MEDIA_TYPE',
] as const

export type GuardrailErrorCode = (typeof GUARDRAIL_ERROR_CODES)[number]

export interface GuardrailErrorDefault {
  readonly status: number
  readonly retryable: boolean
  readonly hint: string
}

const defaults: Record<GuardrailErrorCode, GuardrailErrorDefault> = {
  ABORTED: { status: 504, retryable: false, hint: 'The request was cancelled or its deadline expired; start a new request if the work is still needed.' },
  BODY_TOO_LARGE: { status: 413, retryable: false, hint: 'Reduce the request body below the configured limit.' },
  DELEGATION_LIMIT: { status: 502, retryable: false, hint: "Raise the delegation budget or reduce the team's assigned tasks." },
  DENIED: { status: 403, retryable: false, hint: 'The authenticated principal is not authorized for this resource; verify grants or ask an administrator.' },
  INSTALL_FAILED: { status: 500, retryable: false, hint: 'Check package availability, pins and network access, then reinstall the plugin.' },
  INSUFFICIENT_EVIDENCE: { status: 422, retryable: false, hint: 'Add authorized knowledge sources or narrow the question; never answer without validated citations.' },
  INVALID_INPUT: { status: 400, retryable: false, hint: 'Check the request fields and value ranges, then retry with a corrected input.' },
  INVALID_OUTPUT: { status: 502, retryable: false, hint: 'The tool or host returned data that failed validation or bounds; review the output before retrying.' },
  MEMORY_CONFLICT: { status: 409, retryable: false, hint: 'Reload the conversation memory and retry against the current version.' },
  METHOD_NOT_ALLOWED: { status: 405, retryable: false, hint: 'Use the documented method for this operation.' },
  MISSING_RECEIPT: { status: 502, retryable: false, hint: 'Confirm the required business tool executed and returned a receipt before completing the run.' },
  MODEL_LIMIT: { status: 502, retryable: false, hint: 'Raise the model-call budget or reduce the number of tool steps.' },
  MODEL_UNAVAILABLE: { status: 502, retryable: true, hint: 'Retry later, or check the provider endpoint and model routing configuration.' },
  NOT_CONFIGURED: { status: 503, retryable: false, hint: 'Configure the required credential, model, knowledge source, or optional dependency.' },
  NOT_FOUND: { status: 404, retryable: false, hint: 'Check the identifier or endpoint path; only documented resources are available.' },
  PLUGIN_CAPABILITY_MISSING: { status: 500, retryable: false, hint: 'Install the declared plugin version and verify its tools are registered.' },
  PLUGIN_CONFLICT: { status: 409, retryable: false, hint: 'Remove or rename the conflicting plugin or tool, then retry.' },
  QUOTA_EXCEEDED: { status: 429, retryable: false, hint: 'Wait for the quota window to reset or raise the tenant allowance.' },
  REVISION_CONFLICT: { status: 409, retryable: false, hint: 'Reload the latest revision and submit the change against it.' },
  RUNTIME_FAILED: { status: 500, retryable: true, hint: 'Inspect host logs and the optional runtime; retry only idempotent requests after a transient failure.' },
  TENANT_BUSY: { status: 429, retryable: true, hint: 'Retry after other requests finish, or raise the configured concurrency/capacity.' },
  TIMEOUT: { status: 504, retryable: true, hint: 'Retry later or raise the configured timeout if the operation is idempotent.' },
  TOOL_FAILED: { status: 502, retryable: false, hint: 'A business tool failed or its outcome is unknown; inspect the receipt and reconcile before retrying.' },
  UNAUTHORIZED: { status: 401, retryable: false, hint: 'Provide a valid bearer session token or host principal.' },
  UNEXPECTED_TOOL: { status: 500, retryable: false, hint: 'Declare every tool the tool provider registers and remove the extra tool.' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, retryable: false, hint: 'Send application/json with an optional UTF-8 charset and no content encoding.' },
}

export const GUARDRAIL_ERROR_DEFAULTS: Readonly<Record<GuardrailErrorCode, GuardrailErrorDefault>> = Object.freeze(
  Object.fromEntries(
    GUARDRAIL_ERROR_CODES.map((code) => [code, Object.freeze({ ...defaults[code] })] as const),
  ) as Record<GuardrailErrorCode, GuardrailErrorDefault>,
)

export function isGuardrailErrorCode(value: unknown): value is GuardrailErrorCode {
  return typeof value === 'string' && Object.hasOwn(GUARDRAIL_ERROR_DEFAULTS, value)
}

export interface GuardrailErrorOptions {
  /** True only when the business system confirmed the write did not commit and will not commit. */
  knownFailure?: boolean
  cause?: unknown
}

const UNKNOWN_DEFAULTS: GuardrailErrorDefault = Object.freeze({
  status: 500,
  retryable: false,
  hint: 'Inspect host logs and report an unknown error code to the package maintainers.',
})

/**
 * One error class for kernel and adapter failures, self-contained (no SDK import).
 * `knownFailure: true` is meaningful only for a write `execute` throw: the kernel
 * may then record a terminal failed receipt. Any other throw is treated as an
 * unknown outcome (pending receipt + reconcile), never as proof of non-commitment.
 */
export class GuardrailError extends Error {
  readonly code: string
  readonly detail?: string
  readonly hint: string
  readonly retryable: boolean
  readonly status: number
  readonly knownFailure: boolean

  constructor(
    code: GuardrailErrorCode | (string & {}),
    detail?: string,
    options: GuardrailErrorOptions = {},
  ) {
    const fallback = isGuardrailErrorCode(code) ? GUARDRAIL_ERROR_DEFAULTS[code] : UNKNOWN_DEFAULTS
    super(detail ? code + ' · ' + detail : code, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'GuardrailError'
    this.code = code
    this.detail = detail
    this.hint = fallback.hint
    this.retryable = fallback.retryable
    this.status = fallback.status
    this.knownFailure = options.knownFailure === true
  }
}
