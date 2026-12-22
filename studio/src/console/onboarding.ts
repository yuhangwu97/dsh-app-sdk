import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { OAuthSubject } from '@yuhangwu97/dsh-app-sdk/internal/contracts/gateway.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'
import type { PostgresPool } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import { organizationLookup, type OrganizationProvider } from '@yuhangwu97/dsh-app-sdk/internal/governance/organization.js'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/postgres.js'
import type { StudioConnectorBinding } from './connectors.js'
import type { StudioWebhooks } from './webhooks.js'
import type { LibraryVectorOptions } from './vectors.js'
import type { StudioProvider } from './cost.js'
import {
  createEnterpriseConsole,
  type ConsoleSeed,
  type EnterpriseConsole,
  type StudioOptions,
} from './console.js'

export interface EnterpriseProvisionOptions {
  tenant: string
  /** A workflow-only pool bound to this tenant by the database administrator. */
  pool: PostgresPool
  seed: ConsoleSeed
  studio?: StudioOptions
  providers?: readonly StudioProvider[]
  modelManagement?: Parameters<typeof createEnterpriseConsole>[0]['modelManagement']
  connectors?: readonly StudioConnectorBinding[]
  vectors?: LibraryVectorOptions
  webhooks?: StudioWebhooks
  apiKeys?: boolean
  templateRecipients?: readonly string[]
}

/** One trusted provisioning job per tenant. A concurrent or repeated insert fails with REVISION_CONFLICT. */
export async function provisionEnterpriseTenant({
  tenant, pool, seed, studio, providers, modelManagement, connectors, vectors, webhooks, apiKeys, templateRecipients,
}: EnterpriseProvisionOptions): Promise<EnterpriseConsole> {
  if (typeof pool?.connect !== 'function') throw new AppError('INVALID_INPUT')
  const store = postgresCheckpointStore({ tenant, pool })
  const instance = createEnterpriseConsole({ tenant, store, studio, providers, modelManagement,
    connectors, vectors, webhooks, apiKeys, templateRecipients })
  await instance.bootstrap(seed)
  return instance
}

/** Server-side record issued after the host verified the IdP login and the tenant membership. */
export type EnterpriseSession = OAuthSubject & Readonly<{
  tenant: string
  /** Stable console member ID bound at login. A later remapping requires a new session. */
  user: string
  purpose: 'console' | 'app'
  /** Unix milliseconds. */
  expiresAt: number
}>

export interface EnterpriseSessionTenant {
  tenant: string
  consoleProviders: readonly OrganizationProvider[]
  appProviders: readonly OrganizationProvider[]
}

export interface EnterpriseSessionOptions {
  tenants: readonly EnterpriseSessionTenant[]
  /** Read an active server session on every call. Return null after revocation. */
  readSession: (token: string, signal: AbortSignal) =>
    EnterpriseSession | null | Promise<EnterpriseSession | null>
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)

/** Resolve trusted sessions for createStudioHost. Handlers still check live membership and permissions. */
export function createEnterpriseSessions({ tenants, readSession }: EnterpriseSessionOptions) {
  if (!Array.isArray(tenants) || !tenants.length || typeof readSession !== 'function')
    throw new AppError('INVALID_INPUT')
  type Lookups = Record<EnterpriseSession['purpose'], ReturnType<typeof organizationLookup>>
  const routes = new Map<string, Lookups>()
  for (const row of tenants) {
    if (!validId(row?.tenant) || routes.has(row.tenant)) throw new AppError('INVALID_INPUT')
    routes.set(row.tenant, {
      console: organizationLookup(row.tenant, row.consoleProviders),
      app: organizationLookup(row.tenant, row.appProviders),
    })
  }

  function resolver(purpose: EnterpriseSession['purpose']) {
    return async (token: string, signal: AbortSignal): Promise<Principal | null> => {
      if (!signal || signal.aborted || typeof token !== 'string' || !token || token.length > 8192)
        return null
      try {
        const session = await readSession(token, signal)
        if (!session || signal.aborted || session.purpose !== purpose) return null
        const { tenant, user, issuer, subject, clientId, expiresAt } = session
        if (!validId(user) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null
        const lookup = routes.get(tenant)?.[purpose]
        if (!lookup) return null
        const who = await lookup({ issuer, subject, clientId }, signal)
        return who?.user === user && !signal.aborted && expiresAt > Date.now() ? who : null
      } catch {
        return null
      }
    }
  }
  return Object.freeze({ authenticate: resolver('console'), authenticateApp: resolver('app') })
}
