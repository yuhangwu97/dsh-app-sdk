import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { StudioProvider } from './cost.js'

type Execute = StudioProvider['execute']
type Context = Parameters<Execute>[0]
type Run = Parameters<Execute>[1]
type TrackedExecute = (ctx: Context, run: Run, markDispatched: () => void) => ReturnType<Execute>
export type StudioDispatchProvider = Omit<StudioProvider, 'execute'> & {
  execute(ctx: Context, run?: Run, markDispatched?: () => void): ReturnType<Execute>
}

// Preserve registration across metadata spreads, never across a replaced executable.
const tracked = new WeakSet<Execute>()

/**
 * Server-only opt-in for a reviewed adapter. Call markDispatched synchronously before
 * the first potentially billable operation, or pass it through to a tracked gateway.
 * Any throw before that boundary certifies that no dispatch was possible.
 */
export function withStudioDispatch<T extends Omit<StudioProvider, 'execute'> & { execute: TrackedExecute }>(
  provider: T,
) {
  if (typeof provider?.execute !== 'function') throw new AppError('INVALID_INPUT')
  const { execute: original, ...info } = provider
  const invoke = original.bind(provider)
  async function execute(ctx: Context, run?: Run, markDispatched?: () => void) {
    let open = true
    try {
      return await invoke(ctx, run, () => {
        if (!open) throw new AppError('REVISION_CONFLICT')
        ctx.signal.throwIfAborted()
        open = false
        markDispatched?.()
      })
    } finally {
      // A late callback cannot start work after a failed preflight released the hold.
      open = false
    }
  }
  tracked.add(execute)
  return Object.freeze({ ...info, execute })
}

export function bindStudioDispatch(provider: StudioProvider): TrackedExecute {
  const original = provider.execute
  const execute: StudioDispatchProvider['execute'] = original.bind(provider)
  if (tracked.has(original)) return execute
  // A legacy provider may have sent a request before throwing any error code.
  return (ctx, run, markDispatched) => {
    markDispatched()
    return execute(ctx, run)
  }
}
