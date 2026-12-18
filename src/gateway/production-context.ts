import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { memoryPrompt, type MemorySnapshot } from '../governance/memory.js'

export interface AppContextUsage {
  readonly keptTurns: number
  readonly droppedTurns: number
  readonly historyBytes: number
  readonly promptBytes: number
  readonly includedPreferences: boolean
}

type Observer = (usage: AppContextUsage) => void | Promise<void>

export const appContextSchema = z.strictObject({
  maxInputBytes: z.int().positive().optional(),
  maxQueryBytes: z.int().positive().optional(),
  maxHistoryBytes: z.int().nonnegative().optional(),
  maxTurns: z.int().nonnegative().optional(),
  includePreferences: z.boolean().optional(),
  onUsage: z.custom<Observer>(v => typeof v === 'function').optional(),
})
export type AppContextOptions = z.infer<typeof appContextSchema>

/** Limit only what is sent this turn. Never truncate the request or rewrite stored memory. */
export function createAppContext(options: AppContextOptions = {}) {
  const { maxInputBytes, maxQueryBytes, maxHistoryBytes, maxTurns, includePreferences, onUsage } = options
  return {
    check(input: string, query?: string) {
      if (maxInputBytes !== undefined && Buffer.byteLength(input) > maxInputBytes)
        throw new AppError('INVALID_INPUT', 'input exceeds context limit')
      if (maxQueryBytes !== undefined && query !== undefined && Buffer.byteLength(query) > maxQueryBytes)
        throw new AppError('INVALID_INPUT', 'query exceeds context limit')
    },
    prompt(snapshot: MemorySnapshot, input: string) {
      const budget = maxHistoryBytes ?? Infinity
      const history = snapshot.turns
      const limit = Math.min(history.length, maxTurns ?? Infinity)
      // Count the escaped JSON envelope once, then visit only the newest turns that fit.
      let preferences = includePreferences === false ? {} : snapshot.preferences
      if (!onUsage && maxHistoryBytes === undefined) {
        if (limit === history.length && preferences === snapshot.preferences) return memoryPrompt(snapshot, input)
        return memoryPrompt({ ...snapshot, preferences, turns: history.slice(history.length - limit) }, input)
      }
      let bytes = Buffer.byteLength(JSON.stringify({ preferences, turns: [] }))
      if (bytes > budget) {
        preferences = {}
        bytes = Buffer.byteLength('{"preferences":{},"turns":[]}')
      }
      let kept = 0
      while (kept < limit && bytes < budget) {
        const cost = Buffer.byteLength(JSON.stringify(history[history.length - kept - 1])) + (kept ? 1 : 0)
        if (bytes + cost > budget) break
        bytes += cost
        kept++
      }
      const turns = history.slice(history.length - kept)
      const prompt = memoryPrompt({ ...snapshot, preferences, turns }, input)
      if (onUsage) {
        const includedPreferences = Object.keys(preferences).length > 0
        const usage = Object.freeze({
          keptTurns: kept, droppedTurns: history.length - kept, includedPreferences,
          historyBytes: kept || includedPreferences ? bytes : 0,
          promptBytes: Buffer.byteLength(prompt),
        })
        try {
          void Promise.resolve(onUsage(usage)).catch(() => {})
        } catch {
          // A metrics sink cannot affect an answer.
        }
      }
      return prompt
    },
  }
}
