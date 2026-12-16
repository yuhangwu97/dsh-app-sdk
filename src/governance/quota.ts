import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { identity, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'

export interface TenantQuota {
  readonly tenant: string
  consume(principal: Principal): Promise<void>
}

const counter = z
  .strictObject({
    tenant: z.string().regex(/\S/),
    limit: z.int().positive(),
    windowMs: z.int().positive(),
    start: z.int().nonnegative(),
    used: z.int().positive(),
  })
  .refine((state) => state.used <= state.limit && state.start % state.windowMs === 0)

function decode(raw: string) {
  try {
    return counter.parse(JSON.parse(raw))
  } catch {
    // A damaged row must never become a fresh allowance.
    throw new AppError('RUNTIME_FAILED', 'Invalid tenant quota state')
  }
}

/** Fixed UTC epoch windows. Every admitted request consumes one unit, including failed runs. */
export function createTenantQuota(options: {
  tenant: string
  store: CheckpointStore
  limit: number
  windowMs: number
  now?: () => number
}): TenantQuota {
  const { tenant, store, limit, windowMs, now = Date.now } = options
  if (
    typeof tenant !== 'string' ||
    !tenant.trim() ||
    typeof store?.read !== 'function' ||
    typeof store?.compareAndSwap !== 'function' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(windowMs) ||
    windowMs < 1 ||
    typeof now !== 'function'
  )
    throw new AppError('INVALID_INPUT', 'Invalid tenant quota configuration')
  if (store.tenant !== undefined && store.tenant !== tenant) throw new AppError('DENIED')

  // The key excludes policy values so a differently configured worker cannot open a second bucket.
  const key = 'quota.v1.' + createHash('sha256').update(JSON.stringify(tenant)).digest('hex')
  return Object.freeze({
    tenant,
    async consume(principal: Principal) {
      if (identity(principal).tenant !== tenant) throw new AppError('DENIED')
      for (let attempt = 0; attempt < 32; attempt++) {
        const raw = await store.read(key)
        const current = raw === null ? null : decode(raw)
        if (current && current.tenant !== tenant) throw new AppError('DENIED')
        const time = now()
        if (!Number.isSafeInteger(time) || time < 0)
          throw new AppError('RUNTIME_FAILED', 'Invalid quota clock')
        const start = time - (time % windowMs)
        let used = 0
        if (current) {
          if (time < current.start) throw new AppError('QUOTA_EXCEEDED')
          // A new policy can only take effect in a window disjoint from the recorded one.
          if (start - current.start < current.windowMs) {
            if (current.limit !== limit || current.windowMs !== windowMs)
              throw new AppError('RUNTIME_FAILED', 'Conflicting tenant quota configuration')
            used = current.used
          }
        }
        if (used >= limit) throw new AppError('QUOTA_EXCEEDED')
        const next = JSON.stringify({ tenant, limit, windowMs, start, used: used + 1 })
        if ((await store.compareAndSwap(key, raw, next)) === true) return
      }
      throw new AppError('TENANT_BUSY')
    },
  })
}
