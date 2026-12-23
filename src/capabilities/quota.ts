import { AppError } from '../contracts/errors.js'

export interface CapabilityQuotaOptions {
  /** Requests allowed per tenant in a fixed 60-second window. */
  requestsPerMinute?: number
  /** Concurrent in-flight capability calls allowed per tenant. */
  concurrency?: number
  /** Maximum tenant counters retained in this process. */
  maxTenants?: number
  /** Clock override for tests; defaults to `Date.now`. */
  now?: () => number
}

export interface CapabilityQuotas {
  /**
   * Reserve one request and one concurrency slot for a tenant. Returns an
   * idempotent release function; call it in a `finally` after the tool call.
   * In-memory limiters acquire synchronously; shared limiters may return a
   * Promise, so callers should `await` the result.
   */
  acquire(tenant: string, signal?: AbortSignal): (() => void) | Promise<() => void>
}

interface TenantState {
  windowStart: number
  count: number
  active: number
  lastUsed: number
}

const WINDOW_MS = 60_000
const MAX_LABEL = 128

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Invalid capability quota configuration')
}

/**
 * Per-tenant request-rate and concurrency limiter for one gateway process.
 *
 * Limits are intentionally in-memory and per node: with N gateway replicas each
 * node allows up to the configured limit independently. A globally shared limit
 * would need a shared counter store (for example PostgreSQL) and is out of scope
 * here. Tenants are bounded by `maxTenants`; when full, idle tenants with an
 * expired window are evicted oldest-first, then the oldest idle tenant. If every
 * retained tenant is active or still inside its window, a new tenant is refused
 * with TENANT_BUSY rather than growing the table.
 */
export function createCapabilityQuotas(options: CapabilityQuotaOptions = {}): CapabilityQuotas {
  const {
    requestsPerMinute = 60,
    concurrency = 8,
    maxTenants = 1024,
    now = Date.now,
  } = options
  if (
    !Number.isSafeInteger(requestsPerMinute) || requestsPerMinute < 1 || requestsPerMinute > 100_000 ||
    !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 10_000 ||
    !Number.isSafeInteger(maxTenants) || maxTenants < 1 || maxTenants > 100_000 ||
    typeof now !== 'function'
  ) invalid()

  const tenants = new Map<string, TenantState>()

  return Object.freeze({
    acquire(tenant: string, signal?: AbortSignal) {
      if (typeof tenant !== 'string' || !tenant.trim() || tenant.length > MAX_LABEL || /[\u0000-\u001f]/.test(tenant))
        invalid()
      if (signal !== undefined && (typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function'))
        invalid()
      if (signal?.aborted) throw new AppError('ABORTED')
      const at = now()
      if (!Number.isFinite(at)) throw new AppError('RUNTIME_FAILED')
      let state = tenants.get(tenant)
      if (state === undefined) {
        if (tenants.size >= maxTenants) {
          // Prefer a tenant with no window usage or an expired window, then the
          // oldest idle tenant. An active tenant is never evicted.
          let preferred: string | undefined
          let oldestIdle: string | undefined
          for (const [key, row] of tenants) {
            if (row.active !== 0) continue
            const expired = row.count === 0 || at - row.windowStart >= WINDOW_MS
            if (expired) {
              if (preferred === undefined || row.lastUsed < tenants.get(preferred)!.lastUsed)
                preferred = key
            } else if (oldestIdle === undefined || row.lastUsed < tenants.get(oldestIdle)!.lastUsed) {
              oldestIdle = key
            }
          }
          const victim = preferred ?? oldestIdle
          if (victim === undefined) throw new AppError('TENANT_BUSY', 'capability quota')
          tenants.delete(victim)
        }
        state = { windowStart: at, count: 0, active: 0, lastUsed: at }
        tenants.set(tenant, state)
      }
      if (at - state.windowStart >= WINDOW_MS) {
        state.windowStart = at
        state.count = 0
      }
      if (state.count >= requestsPerMinute || state.active >= concurrency)
        throw new AppError('TENANT_BUSY', 'capability quota')
      state.count++
      state.active++
      state.lastUsed = at
      let released = false
      return () => {
        if (released) return
        released = true
        state.active = Math.max(0, state.active - 1)
        state.lastUsed = now()
      }
    },
  })
}
