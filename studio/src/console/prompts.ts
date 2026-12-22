import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { flowSteps, type studioData } from './studio.js'

const maxPrompts = 64
const maxVersions = 20
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const version = z.int().positive()
const noControl = /^[^\p{Cc}]*$/u
const name = z.string().regex(noControl).trim().min(1).max(64)
const instruction = z.string().trim().min(1).max(600)
const note = z.string().regex(noControl).trim().max(160)

const promptVersion = z.strictObject({
  revision: version, instruction, note, actor: id, at: z.iso.datetime(),
  sourceRevision: version.optional(),
})
const prompt = z.strictObject({
  id, name,
  versions: z.array(promptVersion).min(1).max(maxVersions)
    .refine(rows => rows.every((row, i) => i === 0 || rows[i - 1].revision > row.revision)),
})
export const promptData = z.array(prompt).max(maxPrompts)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)

export const promptActions = [
  z.strictObject({ type: z.literal('promptSave'), version, id, name, instruction, note }),
  z.strictObject({ type: z.literal('promptRestore'), version, id, revision: version, note }),
  z.strictObject({ type: z.literal('promptApply'), version, id, revision: version, app: id, index: z.int().nonnegative() }),
] as const

type Prompts = z.infer<typeof promptData>
type Command = z.infer<(typeof promptActions)[number]>

export function resolvePrompt(prompts: Readonly<Prompts>, id: string, revision: number): string {
  const entry = prompts.find(row => row.id === id)?.versions.find(row => row.revision === revision)
  if (!entry) throw new AppError('REVISION_CONFLICT')
  return entry.instruction
}

export function changePrompt(
  prompts: Prompts, installed: z.infer<typeof studioData>['installed'], cmd: Command, actor: string, revision: number,
): void {
  if (cmd.type === 'promptApply') {
    const item = installed.find(row => row.id === cmd.app)
    if (!item) throw new AppError('INVALID_INPUT')
    if (item.canary) throw new AppError('REVISION_CONFLICT')
    const step = item.steps[cmd.index]
    if (step?.kind !== 'agent') throw new AppError('INVALID_INPUT')
    const instruction = resolvePrompt(prompts, cmd.id, cmd.revision).trim()
    if (step.instruction.trim() === instruction) throw new AppError('REVISION_CONFLICT')

    // Draft and release snapshots can share the same steps array.
    const steps = [...item.steps]
    steps[cmd.index] = { ...step, instruction }
    if (!flowSteps.safeParse(steps).success) throw new AppError('INVALID_INPUT')
    item.steps = steps
    return
  }

  const row = prompts.find(item => item.id === cmd.id)
  if (cmd.type === 'promptSave' && row && row.name !== cmd.name) throw new AppError('REVISION_CONFLICT')
  const instruction = cmd.type === 'promptSave'
    ? cmd.instruction.trim()
    : resolvePrompt(prompts, cmd.id, cmd.revision).trim()
  const latest = row?.versions[0]
  if (latest && (latest.instruction.trim() === instruction || latest.revision >= revision)) {
    throw new AppError('REVISION_CONFLICT')
  }
  const entry = promptVersion.safeParse({
    revision, instruction, note: cmd.note, actor, at: new Date().toISOString(),
    ...(cmd.type === 'promptRestore' ? { sourceRevision: cmd.revision } : {}),
  })
  if (!entry.success) throw new AppError('INVALID_INPUT')

  if (row) {
    row.versions = [entry.data, ...row.versions.slice(0, maxVersions - 1)]
    return
  }
  if (cmd.type !== 'promptSave') throw new AppError('REVISION_CONFLICT')
  if (prompts.length >= maxPrompts) throw new AppError('QUOTA_EXCEEDED')
  prompts.push({ id: cmd.id, name: cmd.name, versions: [entry.data] })
}
