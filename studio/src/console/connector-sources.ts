import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { invalid } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { httpServiceId } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { loadDshCredentials, type CredentialProvider } from '@yuhangwu97/dsh-app-sdk/internal/runtime/dsh-adapter/credentials.js'
import { connectorProfile, type ConnectorProfile } from './connector-auth.js'
import { connectorAuthHeader } from './connector-policy.js'

export const sourceId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
export const connectionFields = {
  baseURL: z.string().url().max(2048).regex(/^https:\/\/(?!\/)[^\\\s@?#\p{C}]+$/u),
  profile: connectorProfile.optional(), authHeader: connectorAuthHeader,
}
export const connectorServices = z.array(z.strictObject({
  id: httpServiceId, ...connectionFields, sourceId: sourceId.optional(),
}).refine(s => !s.profile || !s.authHeader)).max(5).refine(items => new Set(items.map(s => s.id)).size === items.length)

const grant = z.strictObject({
  alias: sourceId, ref: z.string().min(1).max(256),
  trialWrite: z.literal(true).optional(),
  connectors: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/)).min(1).max(48),
  ...connectionFields,
}).refine(g => !g.profile || !g.authHeader)

export interface ConnectorSources {
  provider: Pick<CredentialProvider, 'resolve'>
  grants: readonly z.input<typeof grant>[]
}

type Target = { id: string; baseURL: string; sourceId?: string; authHeader?: string; profile?: ConnectorProfile }

// A browser can select an alias only. Never interpret a client-supplied value as
// a DSH environment variable, nor let an alias forward a secret to a new issuer.
export function connectorSources(input: ConnectorSources | undefined, hosts: Set<string>) {
  const grants = new Map<string, { details: Omit<z.infer<typeof grant>, 'ref'>; resolve(): Promise<string> }>()
  if (input) {
    const parsed = z.array(grant).max(64).safeParse(input.grants)
    if (!parsed.success || typeof input.provider?.resolve !== 'function') invalid()
    const { credentialRef } = loadDshCredentials()
    for (const { ref, ...details } of parsed.data) {
      if (!hosts.has(new URL(details.baseURL).origin) || grants.has(details.alias)) invalid()
      const name = (() => { try { return credentialRef(ref) } catch { return invalid() } })()
      grants.set(details.alias, {
        details,
        async resolve() {
          try {
            const current = await input.provider.resolve(name)
            if (typeof current?.value === 'string' && /^[!-~]{1,8192}$/.test(current.value)) return current.value
          } catch { /* A provider error could contain the reference or value. */ }
          throw new AppError('NOT_CONFIGURED')
        },
      })
    }
  }
  function select(target: Target) {
    if (!target.sourceId) return
    const item = grants.get(target.sourceId)
    if (!item) throw new AppError('DENIED')
    const rule = item.details
    if (!rule.connectors.includes(target.id) || rule.baseURL !== target.baseURL ||
        rule.authHeader !== target.authHeader || !isDeepStrictEqual(rule.profile, target.profile))
      throw new AppError('DENIED')
    return item.resolve
  }
  return { select, view: () => structuredClone([...grants.values()].map(g => g.details)) }
}
