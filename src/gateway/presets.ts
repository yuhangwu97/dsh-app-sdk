import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir, realpath, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { createMemory } from '../governance/memory.js'
import { loadSkillSet } from '../runtime/skills.js'
import type { ComposedConfig } from './composed.js'

// Explicit presets are independent of the four synchronous single-operation modes.
const profiles = {
  chat: [2, 8, 'Answer conversationally. Ask for missing details.'],
  knowledge: [2, 4, 'Use the supplied evidence and cite the sources for factual claims.'],
  'customer-service': [4, 6, 'Use authorized records and policy. Never promise an action without its receipt.'],
  office: [8, 8, 'Use authorized company tools. Ask for missing details. Check current records before proposing changes. Report approval requests separately from confirmed receipts. Never infer identity, privileges, amounts or revisions.'],
  assistant: [6, 8, 'Help with the requested task and clearly identify unresolved steps.'],
  workflow: [8, 4, 'Follow the requested sequence. Report only actions confirmed by tools.'],
  research: [8, 4, 'Compare sources, cite evidence and explain disagreements.'],
  review: [3, 2, 'Report specific findings, evidence and uncertainty.'],
} as const

export type AppPreset = keyof typeof profiles
type Directory = string | URL
export type PresetConfig = Omit<ComposedConfig, 'model' | 'memory' | 'knowledge' | 'skills'> & {
  preset: AppPreset
  mode?: never
  model: ComposedConfig['model'] | 'deepseek'
  /** Explicitly retain only the user's own input in process memory unless retain is supplied. */
  memory?: ComposedConfig['memory'] | true
  knowledge?: ComposedConfig['knowledge'] | { directory: Directory; readers: 'tenant' | readonly string[] }
  skills?: ComposedConfig['skills'] | { directory: Directory; names: readonly string[] }
}

function invalid(field: string): never {
  throw new AppError('INVALID_INPUT', 'preset.' + field)
}

const directory = z.union([z.string().regex(/\S/), z.instanceof(URL)])
const source = z.strictObject({ directory, readers: z.union([z.literal('tenant'), z.array(z.string().regex(/\S/)).min(1)]) })

/** Read a bounded snapshot from a trusted local directory. No traversal of subdirectories or links. */
async function documents(value: unknown) {
  const parsed = source.safeParse(value)
  if (!parsed.success) invalid('knowledge')
  const { directory, readers } = parsed.data
  try {
    const root = resolve(typeof directory === 'string' ? directory : fileURLToPath(directory))
    if (!(await lstat(root)).isDirectory()) invalid('knowledge.directory')
    const absolute = await realpath(root)
    const files = (await readdir(absolute)).filter(name => !name.startsWith('.') && /\.md$/i.test(name)).sort()
    if (!files.length || files.length > 128) invalid('knowledge.directory')
    let total = 0
    const rows = []
    for (const name of files) {
      const path = join(absolute, name)
      const entry = await lstat(path)
      if (!entry.isFile() || entry.nlink !== 1 || entry.size > 512 * 1024 ||
          (total += entry.size) > 4 * 1024 * 1024) invalid('knowledge.file')
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const info = await file.stat()
        if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino ||
            info.nlink !== 1 || info.size !== entry.size) invalid('knowledge.file')
        const bytes = Buffer.alloc(info.size + 1)
        let n = 0
        while (n < bytes.length) {
          const { bytesRead } = await file.read(bytes, n, bytes.length - n)
          if (!bytesRead) break
          n += bytesRead
        }
        if (n !== info.size) invalid('knowledge.file')
        const markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n))
        rows.push({ id: name.slice(0, -3), markdown,
          revision: createHash('sha256').update(markdown).digest('hex'),
          ...(readers === 'tenant' ? {} : { readers }) })
      } finally {
        await file.close()
      }
    }
    return rows
  } catch {
    invalid('knowledge.directory')
  }
}

/** Resolve shortcuts once. The resulting configuration is also usable by createAppTasks. */
export async function resolvePreset(input: PresetConfig): Promise<ComposedConfig> {
  if (!input || typeof input !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).some(key => typeof key !== 'string' ||
        !Object.prototype.propertyIsEnumerable.call(input, key)) ||
      typeof input.preset !== 'string' || !Object.hasOwn(profiles, input.preset) || 'mode' in input)
    invalid('preset')
  const { preset, model, knowledge, skills, memory, ...config } = input
  if (typeof config.authenticate !== 'function' || typeof config.tenant !== 'string' || !config.tenant.trim())
    invalid('identity')
  if ((preset === 'knowledge' || preset === 'research') && !knowledge) invalid('knowledge')
  if (knowledge !== undefined && (!knowledge || typeof knowledge !== 'object')) invalid('knowledge')
  if (skills !== undefined && (!skills || typeof skills !== 'object')) invalid('skills')
  const [calls, turns, guidance] = profiles[preset]
  const key = model === 'deepseek' ? process.env.DEEPSEEK_API_KEY?.trim() : undefined
  if (model === 'deepseek' && !key) throw new AppError('NOT_CONFIGURED', 'DEEPSEEK_API_KEY')
  let selected: ComposedConfig['skills']
  if (skills && 'directory' in skills) {
    const spec = z.strictObject({ directory, names: z.array(z.string()).min(1).max(8) }).safeParse(skills)
    if (!spec.success) invalid('skills')
    selected = await loadSkillSet(spec.data.directory, spec.data.names)
  } else selected = skills
  return {
    ...config,
    model: model === 'deepseek' ? { apiKey: key! } : model,
    instructions: config.instructions ?? guidance,
    maxModelCalls: config.maxModelCalls ?? calls,
    context: { maxTurns: turns, maxHistoryBytes: 8192, ...config.context },
    knowledge: knowledge && 'directory' in knowledge ? await documents(knowledge) : knowledge,
    skills: selected,
    memory: memory === true ? createMemory({ maxTurns: turns }) : memory,
    retain: memory === true && config.retain === undefined ? ({ input }) => ({ user: input }) : config.retain,
  }
}
