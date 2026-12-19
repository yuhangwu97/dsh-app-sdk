import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import { idInput } from '../connectors/base.js'
import { businessCatalog } from '../connectors/business-catalog.js'
import type { BusinessIdentity, BusinessOperation } from '../connectors/business.js'

export interface OfficeMember extends Principal {
  active: boolean
  employeeId: string
  department?: string
  roles: readonly string[]
  costCenters: readonly string[]
  warehouses: readonly string[]
}

type Fields = Readonly<Record<string, string | number>>
type RoleMap = Partial<Record<BusinessOperation, readonly string[]>>
export interface EnterpriseIdentityOptions {
  directory(who: Principal, signal: AbortSignal): OfficeMember | null | Promise<OfficeMember | null>
  /** Each operation requires at least one matching role. Omitted operations are denied. */
  grants: RoleMap
  /** Eligible reviewers, not a sequence of approval stages. */
  reviewers?: RoleMap
  timeoutMs?: number
}

export interface EnterpriseIdentity extends BusinessIdentity {
  member(who: Principal): Promise<OfficeMember>
}

const label = z.string().min(1).max(256).refine(s => s.trim() === s && !/[\p{Cc}\p{Cf}]/u.test(s))
const profile = z.object({
  tenant: label, user: label, active: z.literal(true), employeeId: idInput,
  department: label.optional(), roles: z.array(label),
  costCenters: z.array(idInput), warehouses: z.array(idInput),
})

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'office identity')
}

function denied(): never {
  throw new AppError('DENIED')
}

function rules(input: RoleMap, writesOnly: boolean) {
  if (!input || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) invalid()
  const result = new Map<BusinessOperation, Set<string>>()
  for (const [key, values] of Object.entries(input)) {
    const op = key as BusinessOperation
    const roles = z.array(label).min(1).safeParse(values)
    if (!roles.success || !Object.hasOwn(businessCatalog, op) ||
        (writesOnly && !('message' in businessCatalog[op]))) invalid()
    result.set(op, new Set(roles.data))
  }
  return result
}

/** Enforce resource bounds even when an operation is granted to the caller's role. */
function scoped(m: OfficeMember, fields: Fields, own: boolean) {
  return (!own || !('employeeId' in fields) || fields.employeeId === m.employeeId) &&
    (!('costCenter' in fields) || m.costCenters.some(id => id === fields.costCenter)) &&
    (!('warehouseId' in fields) || m.warehouses.some(id => id === fields.warehouseId)) &&
    (!('targetWarehouseId' in fields) || m.warehouses.some(id => id === fields.targetWarehouseId))
}

export function enterpriseIdentity(options: EnterpriseIdentityOptions): EnterpriseIdentity {
  const { directory, grants, reviewers = {}, timeoutMs = 3000 } = options ?? invalid()
  if (typeof directory !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
    invalid()
  const access = rules(grants, false)
  const review = rules(reviewers, true)

  async function member(principal: Principal): Promise<OfficeMember> {
    const who = identity(principal)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(null) }, timeoutMs)
    })
    try {
      const result = await Promise.race([directory(who, controller.signal), deadline])
      const m = profile.parse(result)
      if (controller.signal.aborted || m.tenant !== who.tenant || m.user !== who.user) denied()
      return m
    } catch {
      return denied()
    } finally {
      clearTimeout(timer!)
    }
  }

  async function applicant(who: Principal, op: BusinessOperation, fields: Fields) {
    const roles = access.get(op)
    if (!roles || !businessCatalog[op].input.strict().safeParse(fields).success) denied()
    const m = await member(who)
    if (!m.roles.some(r => roles.has(r)) || !scoped(m, fields, true)) denied()
    return m
  }
  const authorize: EnterpriseIdentity['authorize'] = async (who, op, fields) => {
    try {
      await applicant(who, op, fields)
      return true
    } catch { return false }
  }
  const reviewer: EnterpriseIdentity['reviewer'] = async (who, op, fields, { owner }) => {
    try {
      const roles = review.get(op)
      if (!roles || who.tenant !== owner.tenant || who.user === owner.user) return false
      const [requester, m] = await Promise.all([applicant(owner, op, fields), member(who)])
      // A second login for the same employee is not an independent reviewer.
      return requester.employeeId !== m.employeeId && m.roles.some(r => roles.has(r)) && scoped(m, fields, false)
    } catch { return false }
  }
  const bind: EnterpriseIdentity['bind'] = async (who, op, input) => {
    const roles = access.get(op)
    if (!roles || !input || typeof input !== 'object' || Array.isArray(input)) denied()
    const shape = businessCatalog[op].input.shape
    const fields = { ...input }
    const m = await member(who)
    if (!m.roles.some(r => roles.has(r))) denied()
    if ('employeeId' in shape && !('employeeId' in fields)) fields.employeeId = m.employeeId
    if ('costCenter' in shape && !('costCenter' in fields) && m.costCenters.length === 1)
      fields.costCenter = m.costCenters[0]
    if ('warehouseId' in shape && !('warehouseId' in fields) && m.warehouses.length === 1)
      fields.warehouseId = m.warehouses[0]
    if (!scoped(m, fields, true)) denied()
    return fields
  }
  return Object.freeze({ member, authorize, reviewer, bind })
}
