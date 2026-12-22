import { z } from 'zod'
import { idInput, invalid } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { identity, type Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'

const label = z.string().trim().min(1).max(100).refine(value => !/\p{C}/u.test(value))
const selection = (item: z.ZodType<string>) => z.array(item).min(1).max(1000)
  .refine(values => new Set(values).size === values.length)
const identifiers = selection(idInput)
const memberScope = z.strictObject({
  mode: z.literal('members'),
  roles: selection(idInput).optional(),
  departments: selection(label).optional(),
})

export const connectorAccess = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('self') }),
  z.strictObject({ mode: z.literal('records'), users: identifiers, ids: identifiers }),
  z.strictObject({ mode: z.literal('users'), users: identifiers }),
  memberScope,
]).refine(scope => scope.mode !== 'members' || scope.roles !== undefined || scope.departments !== undefined)

/** An omitted override leaves the SDK's Authorization: Bearer credential in use. */
export const connectorAuthHeader = z.string().transform(header => header.toLowerCase())
  .pipe(z.enum(['x-api-key', 'x-access-token'])).optional()

type Member = { id: string; role: string; department?: string; enabled?: boolean; active?: boolean }

/** Apply this policy after the host's application authorization and before the mapper checks record ownership. */
export function connectorPolicy(tenant: string, access: unknown, members: readonly Member[]) {
  const parsed = connectorAccess.safeParse(access)
  if (!parsed.success || typeof tenant !== 'string' || !tenant.trim()) invalid()
  const scope = parsed.data

  function allowed(who: Principal) {
    try {
      const principal = identity(who)
      if (principal.tenant !== tenant) return false
      const member = members.find(row => row.id === principal.user)
      // The Console calls its persisted member flag `active`.
      if (!member || member.role === 'auditor' || member.enabled === false || member.active === false) return false
      switch (scope.mode) {
        case 'self': return true
        case 'records':
        case 'users': return scope.users.includes(principal.user)
        case 'members':
          return member !== undefined &&
            (!scope.roles || scope.roles.includes(member.role)) &&
            (!scope.departments || (member.department !== undefined && scope.departments.includes(member.department)))
      }
    } catch {
      return false
    }
  }

  return {
    authorize: (who: Principal, id: string) => idInput.safeParse(id).success && allowed(who) &&
      (scope.mode !== 'records' || scope.ids.includes(id)),
    authorizeList: (who: Principal) => allowed(who),
  }
}
