import { AppError } from '../contracts/errors.js'
import type { ModelUsage } from '../contracts/model.js'
import type { TokenRates } from '../contracts/trace.js'

export type { TokenRates } from '../contracts/trace.js'

/** In the caller's chosen currency. Unknown counts never become a zero estimate. */
export function estimateTokenCost(usage: ModelUsage | null, rates: TokenRates): number | null {
  const { inputPerMillion: input, outputPerMillion: output, cachedInputPerMillion: cached } = rates
  if (
    ![input, output, ...(cached === undefined ? [] : [cached])].every(
      (v) => Number.isFinite(v) && v >= 0,
    )
  )
    throw new AppError('INVALID_INPUT', 'Expected nonnegative token rates')
  if (!usage) return null
  const { inputTokens: i, outputTokens: o, cacheReadTokens: r, totalTokens: total } = usage
  if (
    ![i, o, r ?? 0, total].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    i + o !== total ||
    (r ?? 0) > i
  )
    throw new AppError('INVALID_INPUT', 'Inconsistent token counts')
  if (cached !== undefined && cached !== input && r == null) return null
  const amount = ((i - (r ?? 0)) * input + (r ?? 0) * (cached ?? input) + o * output) / 1_000_000
  if (!Number.isFinite(amount)) throw new AppError('INVALID_INPUT')
  return amount
}
