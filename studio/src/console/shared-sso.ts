import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { CheckpointStore } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'

export type SharedSsoOptions = { store: CheckpointStore; key: string }
export type Login = { state: string; nonce: string; verifier: string; expires: number; destination: string }
export type Session = { subject: string; user: string; csrf: string; expires: number }
export const loginLifetime = 300_000

type Purpose = 'console' | 'app'
type Entry = { id: string } & (
  | ({ kind: 'login' } & Login)
  | ({ kind: Purpose } & Session)
  | { kind: 'revoked'; user: string; expires: number }
)
const browserId = /^[A-Za-z0-9_-]{43}$/
const sessionId = /^[a-f0-9]{2}[A-Za-z0-9_-]{43}$/

// Fixed buckets bound the number of checkpoint keys even when abandoned sign-ins never return.
export function sharedSessions(tenant: string, binding: readonly unknown[], options: SharedSsoOptions) {
  const store = options?.store
  if (!store || typeof store.read !== 'function' || typeof store.compareAndSwap !== 'function' ||
      (store.tenant !== undefined && store.tenant !== tenant) ||
      typeof options.key !== 'string' || !/^[a-f0-9]{64}$/.test(options.key))
    throw new AppError('INVALID_INPUT', 'Invalid shared SSO configuration')
  const root = Buffer.from(options.key, 'hex')
  const derive = (purpose: string) => createHmac('sha256', root)
    .update(JSON.stringify(['studio-sso.v1', tenant, binding, purpose])).digest()
  const key = derive('encryption')
  const index = derive('index')
  const digest = (value: string) => createHmac('sha256', index).update(value).digest('hex')
  const prefix = 'studio-sso.v1.' + digest('namespace') + '.'
  const shard = (user: string) => digest('member.' + user).slice(0, 2)
  const sessionName = (handle: string) => prefix + 'sessions.' + handle.slice(0, 2)

  async function load(name: string) {
    try {
      const raw = await store.read(name)
      if (raw === null) return { raw, rows: [] as Entry[] }
      const blob = Buffer.from(JSON.parse(raw), 'base64')
      const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12), { authTagLength: 16 })
      decipher.setAAD(Buffer.from(name))
      decipher.setAuthTag(blob.subarray(12, 28))
      const records: Entry[] = JSON.parse(Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString())
      const now = Date.now()
      return { raw, rows: records.filter(row => row.expires > now) }
    } catch {
      throw new AppError('RUNTIME_FAILED', 'Shared SSO read failed')
    }
  }

  async function edit<T>(name: string, change: (rows: Entry[]) => T): Promise<T> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const { raw, rows } = await load(name)
      const result = change(rows)
      if (result === undefined) return result // A missing handle must not create or rewrite a checkpoint.
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(name))
      const data = Buffer.concat([cipher.update(JSON.stringify(rows)), cipher.final()])
      const next = JSON.stringify(Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64'))
      try {
        if (await store.compareAndSwap(name, raw, next)) return result
      } catch {
        throw new AppError('RUNTIME_FAILED', 'Shared SSO write failed')
      }
    }
    throw new AppError('TENANT_BUSY')
  }

  function service(purpose: Purpose) {
    const loginName = (handle: string) => prefix + 'login.' + purpose + '.' + digest(handle)[0]
    async function consume(handle: string, state?: string) {
      if (!browserId.test(handle)) return
      const id = digest(handle)
      return edit(loginName(handle), rows => {
        const row = rows.find(entry => entry.id === id)
        if (row?.kind !== 'login' || (state !== undefined && state !== row.state)) return
        rows.splice(rows.indexOf(row), 1)
        return row
      })
    }
    async function discard(handle: string) {
      if (!sessionId.test(handle)) return
      const id = digest(handle)
      await edit(sessionName(handle), rows => {
        const index = rows.findIndex(row => row.kind === purpose && row.id === id)
        if (index < 0) return
        rows.splice(index, 1)
        return true
      })
    }
    return {
      async begin(previous: string, handle: string, tx: Login) {
        await consume(previous)
        await edit(loginName(handle), rows => {
          if (rows.length >= 64) throw new AppError('TENANT_BUSY')
          rows.push({ ...tx, kind: 'login', id: digest(handle) })
          return true
        })
      },
      consume,
      async issue(previous: string, opaque: string, session: Session, tx: Login) {
        await discard(previous)
        const handle = shard(session.user) + opaque
        return edit(sessionName(handle), rows => {
          const now = Date.now()
          if (tx.expires <= now || session.expires <= now || rows.some(row =>
            row.kind === 'revoked' && row.user === session.user && row.expires >= tx.expires))
            throw new AppError('DENIED')
          if (rows.filter(row => row.kind !== 'revoked').length >= 64) throw new AppError('TENANT_BUSY')
          rows.push({ ...session, id: digest(handle), kind: purpose })
          return handle
        })
      },
      async get(handle: string): Promise<Session | undefined> {
        if (!sessionId.test(handle)) return
        const id = digest(handle)
        const { rows } = await load(sessionName(handle))
        const session = rows.find(row => row.kind === purpose && row.id === id)
        return session?.kind === purpose ? session : undefined
      },
      discard,
    }
  }

  // Both origins use the same member shard. One CAS revokes both and fences callbacks begun earlier.
  function revokeUser(user: string) {
    const id = digest('member.' + user)
    return edit(sessionName(shard(user)), rows => {
      let removed = 0
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]
        if (row.kind !== 'login' && row.user === user) {
          if (row.kind !== 'revoked') removed++
          rows.splice(i, 1)
        }
      }
      if (rows.filter(row => row.kind === 'revoked').length >= 128) throw new AppError('TENANT_BUSY')
      rows.push({ kind: 'revoked', user, id, expires: Date.now() + loginLifetime })
      return removed
    })
  }
  return { service, revokeUser }
}
