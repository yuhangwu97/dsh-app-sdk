import type { ModelUsage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/model.js'

export interface ProviderEvidence {
  providerRequestId?: string
  responseModel?: string
  usage?: ModelUsage
}

// A fresh execution context keeps the observer private to this billable call.
// Never take a callback or observation from the business request payload.
type Observer = (evidence: ProviderEvidence) => Promise<unknown>
const observers = new WeakMap<object, Observer>()

export function withProviderObserver<T extends object>(context: T, observer: Observer): T {
  const copy = { ...context }
  observers.set(copy, observer)
  return copy
}

export function providerObserver(context: object) {
  return observers.get(context)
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
