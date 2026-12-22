/**
 * Unified error model for the SDK, host runtimes, and HTTP gateway.
 *
 * Browser-safe: this module must stay free of Node.js imports because the
 * browser client bundles it (`src/gateway/chat-client.ts` extends DshError).
 *
 * Every code carries a stable, secret-free default `hint`, `docUrl`,
 * `retryable` flag and HTTP `status`. Callers never need to import a table to
 * present an error to a person or decide whether a retry is reasonable.
 */

/** All error codes the SDK can produce, sorted for determinism. */
export const DSH_ERROR_CODES = [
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

export type DshErrorCode = (typeof DSH_ERROR_CODES)[number]

/** 0.12 source-compatibility alias for {@link DshErrorCode}. */
export type Code = DshErrorCode

export interface DshErrorOptions {
  /** Replace the stable, secret-free default hint. Never include secrets or raw upstream bodies. */
  hint?: string
  /** Replace the default documentation URL. */
  docUrl?: string
  /** Replace the default retry guidance. */
  retryable?: boolean
  /** Correlation id assigned by the host or gateway when the error crosses a boundary. */
  requestId?: string
  /** Replace the default HTTP status (the gateway uses this value when mapping an error). */
  status?: number
  /** Underlying failure for logging; never serialized into the default message. */
  cause?: unknown
}

export interface DshErrorDefault {
  readonly hint: string
  readonly docUrl: string
  readonly retryable: boolean
  readonly status: number
}

const DOCS_BASE = 'https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md'

function docUrlFor(code: DshErrorCode) {
  return DOCS_BASE + '#' + code.toLowerCase()
}

type Defaults = Record<DshErrorCode, Omit<DshErrorDefault, 'docUrl'>>

const defaults: Defaults = {
  INVALID_INPUT: {
    hint: 'Check the request fields and value ranges, then retry with a corrected input.',
    retryable: false,
    status: 400,
  },
  INVALID_OUTPUT: {
    hint: 'The model or tool returned data that failed schema validation; review the output schema before retrying.',
    retryable: false,
    status: 502,
  },
  DENIED: {
    hint: 'The authenticated principal is not authorized for this resource; verify grants or ask an administrator.',
    retryable: false,
    status: 403,
  },
  TOOL_FAILED: {
    hint: 'A business tool failed before returning a verified receipt; inspect the tool result before retrying.',
    retryable: false,
    status: 502,
  },
  PLUGIN_CAPABILITY_MISSING: {
    hint: 'Install the declared DSH plugin version and verify its tools are registered.',
    retryable: false,
    status: 500,
  },
  PLUGIN_CONFLICT: {
    hint: 'Remove or rename the conflicting plugin or tool, then retry.',
    retryable: false,
    status: 409,
  },
  INSTALL_FAILED: {
    hint: 'Check package availability, pins and network access, then reinstall the plugin.',
    retryable: false,
    status: 500,
  },
  UNEXPECTED_TOOL: {
    hint: 'Declare every tool the plugin registers in the manifest or remove the extra tool.',
    retryable: false,
    status: 500,
  },
  NOT_CONFIGURED: {
    hint: 'Configure the required credential, model, knowledge source, or optional DSH dependency.',
    retryable: false,
    status: 503,
  },
  MODEL_UNAVAILABLE: {
    hint: 'Retry later, or check the provider endpoint and model routing configuration.',
    retryable: true,
    status: 502,
  },
  MODEL_LIMIT: {
    hint: 'Raise the model-call budget or reduce the number of tool steps.',
    retryable: false,
    status: 502,
  },
  TENANT_BUSY: {
    hint: 'Retry after other requests finish, or raise maxConcurrent for the tenant.',
    retryable: true,
    status: 429,
  },
  QUOTA_EXCEEDED: {
    hint: 'Wait for the quota window to reset or raise the tenant allowance.',
    retryable: false,
    status: 429,
  },
  MEMORY_CONFLICT: {
    hint: 'Reload the conversation memory and retry against the current version.',
    retryable: false,
    status: 409,
  },
  REVISION_CONFLICT: {
    hint: 'Reload the latest revision and submit the change against it.',
    retryable: false,
    status: 409,
  },
  DELEGATION_LIMIT: {
    hint: "Raise the delegation budget or reduce the team's assigned tasks.",
    retryable: false,
    status: 502,
  },
  RUNTIME_FAILED: {
    hint: 'Inspect host logs and the optional DSH installation; retry only idempotent requests after a transient failure.',
    retryable: true,
    status: 500,
  },
  MISSING_RECEIPT: {
    hint: 'Confirm the required business tool executed and returned a receipt before completing the run.',
    retryable: false,
    status: 502,
  },
  INSUFFICIENT_EVIDENCE: {
    hint: 'Add authorized knowledge sources or narrow the question; never answer without validated citations.',
    retryable: false,
    status: 422,
  },
  ABORTED: {
    hint: 'The request was cancelled or its deadline expired; start a new request if the work is still needed.',
    retryable: false,
    status: 504,
  },
  UNAUTHORIZED: {
    hint: 'Provide a valid bearer session token in the Authorization header.',
    retryable: false,
    status: 401,
  },
  NOT_FOUND: {
    hint: 'Check the endpoint path; only documented gateway routes are available.',
    retryable: false,
    status: 404,
  },
  METHOD_NOT_ALLOWED: {
    hint: 'Use the documented HTTP method for this route.',
    retryable: false,
    status: 405,
  },
  BODY_TOO_LARGE: {
    hint: 'Reduce the request body below the configured limit.',
    retryable: false,
    status: 413,
  },
  UNSUPPORTED_MEDIA_TYPE: {
    hint: 'Send application/json with an optional UTF-8 charset and no content encoding.',
    retryable: false,
    status: 415,
  },
  TIMEOUT: {
    hint: 'Retry later or raise the configured timeout if the operation is idempotent.',
    retryable: true,
    status: 504,
  },
}

/** Per-code defaults. Override per instance through the third constructor argument. */
export const DSH_ERROR_DEFAULTS: Readonly<Record<DshErrorCode, DshErrorDefault>> = Object.freeze(
  Object.fromEntries(
    DSH_ERROR_CODES.map(
      (code) => [code, Object.freeze({ ...defaults[code], docUrl: docUrlFor(code) })] as const,
    ),
  ) as Record<DshErrorCode, DshErrorDefault>,
)

const UNKNOWN_DEFAULTS: DshErrorDefault = Object.freeze({
  hint: 'Inspect host logs and report an unknown error code to the SDK maintainers.',
  docUrl: DOCS_BASE,
  retryable: false,
  status: 500,
})

export function isDshErrorCode(value: unknown): value is DshErrorCode {
  return typeof value === 'string' && Object.hasOwn(DSH_ERROR_DEFAULTS, value)
}

/**
 * One error class for host, gateway and browser-client failures.
 *
 * `AppError` is an alias of this class, so `new AppError(...)`,
 * `instanceof AppError`, `instanceof DshError`, subclasses and the
 * `code · detail` message format all keep working.
 */
export class DshError<C extends string = DshErrorCode> extends Error {
  readonly code: C
  /** Host-supplied context shown only through `message`; never mixed into `hint` or `docUrl`. */
  readonly detail?: string
  readonly hint: string
  readonly docUrl: string
  readonly retryable: boolean
  readonly status: number
  readonly requestId?: string

  constructor(code: C, detail?: string, options: DshErrorOptions = {}) {
    const fallback = isDshErrorCode(code) ? DSH_ERROR_DEFAULTS[code] : UNKNOWN_DEFAULTS
    super(
      detail ? code + ' · ' + detail : code,
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.name = 'DshError'
    this.code = code
    this.detail = detail
    // Options are normalized so a bad runtime override can never erase the
    // stable hint/documentation/status defaults.
    this.hint =
      typeof options.hint === 'string' && options.hint.trim() ? options.hint : fallback.hint
    this.docUrl =
      typeof options.docUrl === 'string' && options.docUrl.trim() ? options.docUrl : fallback.docUrl
    this.retryable =
      typeof options.retryable === 'boolean' ? options.retryable : fallback.retryable
    this.status =
      typeof options.status === 'number' &&
      Number.isInteger(options.status) &&
      options.status >= 400 &&
      options.status <= 599
        ? options.status
        : fallback.status
    this.requestId =
      typeof options.requestId === 'string' && options.requestId ? options.requestId : undefined
  }
}

/** 0.12 compatibility alias of {@link DshError}. */
export { DshError as AppError }

/** Internal proof of a journaled terminal failure. A code or an error from a
 * different dispatch cannot settle a running claim. */
export class FailedReceipt extends DshError {
  readonly #execution: object

  constructor(execution: object) {
    super('TOOL_FAILED')
    this.#execution = execution
  }

  static matches(error: unknown, execution: object) {
    return typeof error === 'object' && error !== null && #execution in error && error.#execution === execution
  }
}
