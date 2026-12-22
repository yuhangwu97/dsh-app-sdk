import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { flowSteps, type StudioStep } from './studio.js'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const name = z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u)
const version = z.int().positive()
const portableSteps = flowSteps.refine((steps): boolean => steps.every(step => step.kind !== 'knowledgeAnswer'))
const legacyTemplate = z.strictObject({
  format: z.literal('dsh.studio/1'), name, steps: portableSteps,
})
const { x, y, label, instruction } = flowSteps.element.options
  .find(option => option.shape.kind.value === 'knowledgeAnswer')!.shape
// Keep this allowlist independent of the private fields on the Studio node.
const protectedStep = z.strictObject({
  id: id.optional(), x, y, next: z.tuple([]).optional(), label, instruction,
  kind: z.literal('knowledgeAnswer'), knowledgeRef: z.literal(''),
})
const protectedTemplate = z.strictObject({
  format: z.literal('dsh.studio/2'), name,
  steps: z.tuple([protectedStep]).refine(steps => flowSteps.safeParse(steps).success),
})
const template = z.discriminatedUnion('format', [legacyTemplate, protectedTemplate])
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
export function packStudioTemplate(input: { name: string; steps: StudioStep[] }): StudioTemplate {
  const { name, steps } = input
  const step = Array.isArray(steps) && steps.length === 1 ? steps[0] : undefined
  const parsed = step?.kind === 'knowledgeAnswer'
    ? protectedTemplate.safeParse({
      format: 'dsh.studio/2', name,
      steps: [{
        id: step.id === undefined ? undefined : 'n1', x: step.x, y: step.y, next: step.next,
        label: step.label, instruction: step.instruction, kind: step.kind, knowledgeRef: '',
      }],
    })
    : legacyTemplate.safeParse({ format: 'dsh.studio/1', name, steps })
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
