import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { Principal } from '@yuhangwu97/dsh-app-sdk/internal/contracts/principal.js'

export interface StudioContext {
  principal: Principal
  app: string
  requestId: string
  nodeId: string
  /** Descriptive assignment only. Never use this as an authorization role. */
  role?: string
  /** Request a JSON object. Knowledge prompts require a numbered answer. */
  responseFormat?: 'knowledge' | 'json'
  input: string
  instruction: string
  signal: AbortSignal
  checkAccess: () => Promise<void>
}
export interface StudioPlugin {
  /** Re-read authorized data during checkpoint recovery. Read-only operations only. */
  refreshOnResume?: boolean
  id: string
  name: string
  version: string
  tools: readonly string[]
  summary: string
  /** A reviewed, host-bound operation. Never resolve module paths from a flow. */
  execute: (context: StudioContext) => string | Promise<string>
}

// Prepared artifacts are immutable and may be shared. Installing into a tenant
// or removing from it only changes its checkpoint, never another tenant's files.
export interface StudioExtension extends StudioPlugin {
  /** Lower-case SHA-256 of the host-reviewed artifact or dependency lock. */
  integrity: string
  /** Idempotently stage the reviewed artifact. Never grant access from this callback. */
  prepare?: () => Promise<void>
}

const semver = createRequire(import.meta.url)('semver') as {
  valid(input: string): string | null
  compare(left: string, right: string): number
}
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const pin = z.string().regex(/^[a-f0-9]{64}$/)
const label = z.string().trim().min(1).max(120).regex(/^[^\p{C}]+$/u)
const metadata = z.object({
  id, name: label, summary: z.string().trim().min(1).max(600),
  version: z.string().max(96).refine(value => semver.valid(value) === value),
  tools: z.array(id).min(1).max(64).refine(tools => new Set(tools).size === tools.length),
  integrity: pin, refreshOnResume: z.boolean().optional(),
})
const installed = metadata.extend({ pin, locked: z.boolean() }).strict()
export const extensionData = z.array(installed).max(100)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)
type Entry = z.infer<typeof installed>
type Snapshot = { extensions?: Entry[] }
const target = { version: z.int().positive(), id, pin }
export const extensionActions = [
  z.strictObject({ ...target, type: z.literal('pluginInstall') }),
  z.strictObject({ ...target, type: z.literal('pluginUpgrade') }),
  z.strictObject({ ...target, type: z.literal('pluginLock'), locked: z.boolean() }),
  z.strictObject({ ...target, type: z.literal('pluginRemove') }),
] as const
type Command = z.infer<(typeof extensionActions)[number]>
type Offer = Omit<Entry, 'locked'>
type Release = { offer: Offer; execute: StudioExtension['execute']; prepare?: StudioExtension['prepare'] }
function conflict(): never { throw new AppError('PLUGIN_CONFLICT') }

export function extensionCenter(options: readonly StudioExtension[] = [], fixed: ReadonlyMap<string, unknown>) {
  if (!Array.isArray(options) || options.length > 256) throw new AppError('INVALID_INPUT')
  const catalog = new Map<string, Release[]>()
  for (const item of options) {
    const parsed = metadata.safeParse(item)
    if (!parsed.success || fixed.has(item.id) || typeof item.execute !== 'function' ||
        (item.prepare !== undefined && typeof item.prepare !== 'function')) throw new AppError('INVALID_INPUT')
    const { id, name, version, tools, integrity } = parsed.data
    const versions = catalog.get(id) ?? []
    if (versions.some(v => v.offer.name !== name || semver.compare(v.offer.version, version) === 0))
      conflict()
    const pin = createHash('sha256').update(JSON.stringify([id, name, version, tools, integrity,
      ...(parsed.data.refreshOnResume ? ['refresh'] : [])])).digest('hex')
    const offer = { ...parsed.data, pin }
    versions.push({ offer, execute: item.execute.bind(item), prepare: item.prepare?.bind(item) })
    catalog.set(id, versions.sort((a, b) => semver.compare(b.offer.version, a.offer.version)))
  }
  function active(row: Entry) {
    return catalog.get(row.id)?.find(release => release.offer.pin === row.pin)
  }
  function describe(id: string, snapshot: Snapshot) {
    const current = snapshot.extensions?.find(row => row.id === id)
    const versions = catalog.get(id) ?? []
    const visible = current ?? versions[0]?.offer
    if (!visible) return
    const offers = versions.filter(r => !current || semver.compare(r.offer.version, current.version) > 0)
    return {
      ...visible, managed: true, locked: !!current?.locked, installed: !!current,
      available: !!current && !!active(current), offers: offers.map(r => r.offer),
    }
  }
  function targetRelease(state: Snapshot, cmd: Command) {
    const row = state.extensions?.find(r => r.id === cmd.id)
    const release = catalog.get(cmd.id)?.find(r => r.offer.pin === cmd.pin)
    if (!release) conflict()
    if (cmd.type === 'pluginInstall') {
      if (row || (state.extensions?.length ?? 0) >= 100) conflict()
    } else if (cmd.type !== 'pluginUpgrade' || !row || row.locked ||
      semver.compare(release.offer.version, row.version) <= 0) conflict()
    return release
  }
  async function prepare(state: Snapshot, cmd: Command) {
    const release = targetRelease(state, cmd)
    try { await release.prepare?.() }
    catch { throw new AppError('INSTALL_FAILED') }
  }
  function change(state: Snapshot, cmd: Command) {
    const rows = state.extensions ??= []
    const row = rows.find(item => item.id === cmd.id)
    if (cmd.type === 'pluginRemove' || cmd.type === 'pluginLock') {
      if (!row || row.pin !== cmd.pin) conflict()
      if (cmd.type === 'pluginLock') {
        if (row.locked === cmd.locked) conflict()
        row.locked = cmd.locked
      } else {
        if (row.locked) conflict()
        state.extensions = rows.filter(item => item !== row)
      }
      return row.version
    }
    const { offer } = targetRelease(state, cmd)
    state.extensions = [...rows.filter(item => item.id !== cmd.id), { ...offer, locked: false }]
    return offer.version
  }
  return { ids: [...catalog.keys()], active, describe, prepare, change }
}

/** Two local, non-networked revisions to exercise the same lifecycle as reviewed packages. */
export function demoExtensions(): StudioExtension[] {
  return ['1.0.0', '1.1.0'].map(version => {
    const execute: StudioExtension['execute'] = ({ input }) => input.split(/\r?\n/)
      .map(line => line.trim()).filter(Boolean)
      .map((line, index) => (version === '1.0.0' ? '• ' : (index + 1) + '. ') + line).join('\n')
    return {
      id: 'format-notes', name: '纪要排版', version, tools: ['format_notes'],
      summary: version === '1.0.0' ? '本机演示 · 去除空行并添加项目符号。' : '本机演示 · 去除空行并为纪要逐条编号。',
      integrity: createHash('sha256').update(version + String(execute)).digest('hex'), execute,
    }
  })
}
