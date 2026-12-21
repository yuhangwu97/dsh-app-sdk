// Import from a trusted service. No database, login endpoint or listener starts on import.
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import {
  createEnterpriseSessions,
  provisionEnterpriseTenant,
} from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { createStudioHost } from './studio-host.mjs'

// Run once after the operator approved the tenant and verified the initial administrator.
// A duplicate request raises REVISION_CONFLICT. Never reset the tenant on a retry.
export function onboard({ tenant, pool, administrator, policy, studio, providers, modelManagement, connectors, vectors, webhooks, apiKeys, templateRecipients }) {
  return provisionEnterpriseTenant({
    tenant, pool, studio, providers, modelManagement, connectors, vectors, webhooks, apiKeys, templateRecipients,
    seed: {
      policy, apps: [],
      members: [{ ...administrator, role: 'admin', active: true }],
    },
  })
}

// Called at startup with a trusted registry. A provider is scoped to one tenant and client.
// findMember returns the unique active member ID, or null for missing/ambiguous bindings.
export function openEnterpriseHost({
  tenants, origin, publishOrigin, readSession, findMember, allow, embedOrigins,
}) {
  if (!Array.isArray(tenants) || typeof findMember !== 'function' ||
    tenants.some(row => !row || typeof row.pool?.connect !== 'function'))
    throw new AppError('INVALID_INPUT')
  function provider(tenant, issuer, clientId) {
    return {
      issuer, clientId,
      resolveUser: (subject, signal) => findMember({ tenant, issuer, clientId, subject }, signal),
    }
  }
  const sessions = createEnterpriseSessions({
    readSession,
    tenants: tenants.map(({ tenant, issuer, consoleClientId, appClientId }) => ({
      tenant,
      consoleProviders: [provider(tenant, issuer, consoleClientId)],
      appProviders: [provider(tenant, issuer, appClientId)],
    })),
  })
  return createStudioHost({
    origin, publishOrigin, embedOrigins, allow, ...sessions,
    tenants: tenants.map(({ tenant, pool, name, schedules, queue, studio, providers, modelManagement, connectors, vectors, webhooks, apiKeys, templateRecipients }) => ({
      tenant, name, schedules, queue, studio, providers, modelManagement, connectors, vectors, webhooks, apiKeys, templateRecipients, store: postgresCheckpointStore({ tenant, pool }),
    })),
  })
}
