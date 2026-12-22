import type { ModelUsage } from '../contracts/model.js'
import type { DshRunResult } from './dsh-adapter/runtime.js'

export type { ModelUsage } from '../contracts/model.js'

export function summarizeUsage(events: DshRunResult['events'], modelCalls: number): ModelUsage | null {
  let calls = 0
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens: number | null = 0
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    const { usage, interrupted } = event.data
    if (!usage || interrupted) return null
    const {
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: read = 0,
      cacheWriteTokens: write = 0,
    } = usage
    // DSH reports uncached input separately. Reasoning is already part of output.
    if ([input, output, read, write].some((n) => !Number.isSafeInteger(n) || n < 0)) return null
    const prompt = input + read + write
    // Adapters may initialize missing usage to zero even for a non-empty response.
    if (!prompt || !output) return null
    if (usage.totalTokens !== undefined && usage.totalTokens !== prompt + output) return null
    inputTokens += prompt
    outputTokens += output
    if (usage.cacheReadTokens === undefined) cacheReadTokens = null
    else if (cacheReadTokens !== null) cacheReadTokens += read
    calls++
  }
  const totalTokens = inputTokens + outputTokens
  if (!calls || calls !== modelCalls || !Number.isSafeInteger(totalTokens)) return null
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens }
}
