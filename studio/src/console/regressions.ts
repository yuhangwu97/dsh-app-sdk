import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'

const suiteLimit = 20
const revision = z.int().positive()
export const suiteId = z.string().min(1).max(64).refine(value => !/[^a-zA-Z0-9_-]/.test(value))
export const suiteName = z.string().trim().min(1).max(60).refine(value => !/[\r\n\v\f\u0085\u2028\u2029]/.test(value))

const phrases = z.array(z.string().trim().min(1).max(100)).max(5)
  .transform(values => [...new Set(values)])
const regressionCase = z.strictObject({
  input: z.string().trim().min(1).max(1000),
  include: phrases,
  exclude: phrases,
  exact: z.string().trim().min(1).max(500).optional(),
}).refine(({ include, exclude, exact }) => {
  if (exact !== undefined) return include.length === 0 && exclude.length === 0
  return include.length + exclude.length > 0 && !include.some(required =>
    exclude.some(forbidden => required.includes(forbidden)))
})
const cases = z.array(regressionCase).min(1).max(5)
export type RegressionCase = z.infer<typeof regressionCase>

export const suiteActions = [
  z.strictObject({
    type: z.literal('suiteSave'), version: revision, id: suiteId, baseRevision: revision.nullable(),
    name: suiteName, cases, confirm: z.literal(true),
  }),
  z.strictObject({ type: z.literal('suiteDelete'), version: revision, id: suiteId, baseRevision: revision }),
] as const
const suiteAction = z.discriminatedUnion('type', suiteActions)

const suite = z.strictObject({ id: suiteId, name: suiteName, cases, revision, at: z.iso.datetime(), actor: suiteId })
export const suiteData = z.array(suite).max(suiteLimit)
  .refine(suites => new Set(suites.map(item => item.id)).size === suites.length)

export function changeSuite(
  suites: z.infer<typeof suiteData>, cmd: z.infer<typeof suiteAction>, actor: string, nextRevision: number,
): void {
  const parsed = suiteAction.safeParse(cmd)
  if (!parsed.success || !suiteId.safeParse(actor).success || !revision.safeParse(nextRevision).success)
    throw new AppError('INVALID_INPUT')
  const command = parsed.data
  const index = suites.findIndex(item => item.id === command.id)
  const baseRevision = suites[index]?.revision ?? null
  if (command.baseRevision !== baseRevision) throw new AppError('REVISION_CONFLICT')

  if (command.type === 'suiteDelete') {
    suites.splice(index, 1)
    return
  }
  const { id, name, cases } = command
  const entry = { id, name, cases, revision: nextRevision, at: new Date().toISOString(), actor }
  if (index === -1) {
    if (suites.length >= suiteLimit) throw new AppError('QUOTA_EXCEEDED')
    suites.push(entry)
  } else {
    suites[index] = entry
  }
}
