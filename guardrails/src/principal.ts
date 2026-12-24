import { GuardrailError } from './errors.js'

/** Authenticated host identity. `tenant` is the isolation boundary; `user` separates reviewer from owner. */
export type GuardrailPrincipal = Readonly<{ tenant: string; user: string }>

/** Validate and freeze a host principal. Missing/blank/invalid identity fails closed with DENIED. */
export function identity(value: unknown): GuardrailPrincipal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new GuardrailError('DENIED')
  const record = value as Record<string, unknown>
  if (
    typeof record.tenant !== 'string' ||
    !record.tenant.trim() ||
    record.tenant.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(record.tenant) ||
    typeof record.user !== 'string' ||
    !record.user.trim() ||
    record.user.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(record.user)
  )
    throw new GuardrailError('DENIED')
  return Object.freeze({ tenant: record.tenant, user: record.user })
}
