export type Code =
  | 'INVALID_INPUT'
  | 'INVALID_OUTPUT'
  | 'DENIED'
  | 'TOOL_FAILED'
  | 'PLUGIN_CAPABILITY_MISSING'
  | 'PLUGIN_CONFLICT'
  | 'INSTALL_FAILED'
  | 'UNEXPECTED_TOOL'
  | 'NOT_CONFIGURED'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_LIMIT'
  | 'TENANT_BUSY'
  | 'QUOTA_EXCEEDED'
  | 'MEMORY_CONFLICT'
  | 'REVISION_CONFLICT'
  | 'DELEGATION_LIMIT'
  | 'RUNTIME_FAILED'
  | 'MISSING_RECEIPT'
  | 'INSUFFICIENT_EVIDENCE'
  | 'ABORTED'

export class AppError extends Error {
  constructor(
    public readonly code: Code,
    detail?: string,
  ) {
    super(detail ? code + ' · ' + detail : code)
    this.name = 'AppError'
  }
}

/** Internal proof of a journaled terminal failure. A code or an error from a
 * different dispatch cannot settle a running claim. */
export class FailedReceipt extends AppError {
  readonly #execution: object

  constructor(execution: object) {
    super('TOOL_FAILED')
    this.#execution = execution
  }

  static matches(error: unknown, execution: object) {
    return typeof error === 'object' && error !== null && #execution in error && error.#execution === execution
  }
}
