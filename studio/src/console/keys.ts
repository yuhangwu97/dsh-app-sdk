import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'

export const keyPrefix = 'dsh_app_'
export const apiKeyId = z.string().regex(/^[a-f0-9]{24}$/)
const scope = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const version = z.int().positive()
const days = z.int().min(1).max(365)
const name = z.string().trim().min(1).max(64).regex(/^[^\p{C}]+$/u)
const capacity = 200
export const apiKeyAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('keyCreate'), version, name, user: scope, app: scope, days }),
  z.strictObject({ type: z.literal('keyRotate'), version, id: apiKeyId, days }),
  z.strictObject({ type: z.literal('keyRevoke'), version, id: apiKeyId }),
])
export type ConsoleApiKeyAction = z.input<typeof apiKeyAction>

export const apiKeyStore = z.array(z.strictObject({
  id: apiKeyId, name, user: scope, app: scope, issuedAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(), revokedAt: z.iso.datetime().optional(),
}).refine(value => !!value.revokedAt !== !!value.digest)).max(capacity)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)
type Entry = z.infer<typeof apiKeyStore>[number]

export function apiKeyList(entries: Entry[]) {
  return entries.map(({ digest: _digest, ...summary }) => summary)
}
export function revokeKey(row: Entry) {
  delete row.digest
  row.revokedAt = new Date().toISOString()
}

export function changeKey(tenant: string, entries: Entry[], cmd: ConsoleApiKeyAction, validateScope: (
  target: Pick<Entry, 'user' | 'app'>,
) => void) {
  const now = Date.now()
  const row = cmd.type === 'keyCreate' ? undefined : entries.find(entry => entry.id === cmd.id)
  if (cmd.type !== 'keyCreate' && !row?.digest) throw new AppError('REVISION_CONFLICT')
  if (cmd.type === 'keyRevoke') {
    revokeKey(row!)
    return { row: row!, secret: undefined }
  }
  const target = cmd.type === 'keyCreate' ? cmd : row!
  if (row && Date.parse(row.expiresAt) <= now) throw new AppError('DENIED')
  validateScope(target)
  if (!row && entries.length >= capacity) {
    const index = entries.findLastIndex(k => k.revokedAt || Date.parse(k.expiresAt) <= now)
    if (index < 0) throw new AppError('QUOTA_EXCEEDED')
    entries.splice(index, 1)
  }
  const id = row?.id ?? randomBytes(12).toString('hex')
  const secret = keyPrefix + tenant + '.' + id + '.' + randomBytes(32).toString('hex')
  const next = {
    id, name: target.name, app: target.app, user: target.user,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + cmd.days * 86400000).toISOString(),
    digest: createHash('sha256').update(secret).digest('hex'),
  }
  if (row) Object.assign(row, next)
  else entries.unshift(next)
  return { row: next, secret }
}

export function readKey(tenant: string, entries: Entry[], token: string, app: string) {
  if (typeof token !== 'string' || !token.startsWith(keyPrefix + tenant + '.') ||
      !/^dsh_app_[a-zA-Z0-9_-]{1,64}\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(token)) throw new AppError('DENIED')
  const id = token.split('.')[1]
  const row = entries.find(k => k.id === id)
  if (!row?.digest || row.app !== app || Date.parse(row.expiresAt) <= Date.now() ||
      !timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(row.digest, 'hex')))
    throw new AppError('DENIED')
  return row
}
