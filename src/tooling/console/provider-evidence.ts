import type { ModelUsage } from '../../contracts/model.js'

export interface ProviderEvidence {
  providerRequestId?: string
  responseModel?: string
  usage?: ModelUsage
}

// Gateway-private evidence survives a failed final authorization check without
// attaching upstream data to errors returned by the public transport.
const evidence = new WeakMap<Error, Readonly<ProviderEvidence>>()

export function recordProviderEvidence(error: Error, value: ProviderEvidence) {
  evidence.set(error, Object.freeze({ ...value }))
}

export function readProviderEvidence(error: unknown) {
  return error instanceof Error ? evidence.get(error) : undefined
}
