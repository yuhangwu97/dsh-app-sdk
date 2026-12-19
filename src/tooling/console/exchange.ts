import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { flowSteps } from './studio.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const name = z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u)
const version = z.int().positive()
const portableSteps = flowSteps.refine((steps): boolean => steps.every(step => step.kind !== 'knowledgeAnswer'))
const template = z.strictObject({
  format: z.literal('dsh.studio/1'), name, steps: portableSteps,
})
const checksum = (item: z.infer<typeof template>) =>
  createHash('sha256').update(JSON.stringify(item)).digest('hex')
const packet = z.strictObject({ template, sha256: z.string().regex(/^[a-f0-9]{64}$/) })
  .refine(p => checksum(p.template) === p.sha256 && Buffer.byteLength(JSON.stringify(p)) <= 48000)
export type StudioTemplate = z.infer<typeof packet>

/** Integrity check only. The receiving administrator must review the source and instructions. */
export function parseStudioTemplate(input: unknown): StudioTemplate {
  const result = packet.safeParse(input)
  if (!result.success) throw new AppError('INVALID_INPUT')
  return result.data
}
export function packStudioTemplate(input: Pick<StudioTemplate['template'], 'name' | 'steps'>): StudioTemplate {
  const parsed = template.safeParse({ format: 'dsh.studio/1', name: input.name, steps: input.steps })
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  return parseStudioTemplate({ template: parsed.data, sha256: checksum(parsed.data) })
}

export const recipients = z.array(id).max(32).refine(values => new Set(values).size === values.length)
export const shelf = z.array(z.strictObject({
  id, packet, at: z.iso.datetime(), shared: recipients,
})).max(40)
export const templateActions = [
  z.strictObject({ type: z.literal('saveTemplate'), version, id, app: id, name }),
  z.strictObject({ type: z.literal('importTemplate'), version, id, packet: z.union([
    packet,
    // A direct export from the existing canvas carries no checksum. Always import as a new draft.
    z.strictObject({ id, template: id, steps: portableSteps })
      .transform(flow => packStudioTemplate({ name: flow.id, steps: flow.steps })),
  ]) }),
  z.strictObject({ type: z.literal('shareTemplate'), version, id, recipient: id, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('removeTemplate'), version, id }),
  z.strictObject({ type: z.literal('installTemplate'), version, id, template: id, name, budget: z.int().nonnegative() }),
] as const
