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
