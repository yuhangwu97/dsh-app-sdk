import type { ModelUsage } from './model.js'

/** Shared surface of one-operation apps and their browser clients. No host imports. */
export type AppMode = 'run' | 'ask' | 'lookup' | 'chat'
export type AskResult = { text: string; citations: { id: string; revision: string }[] }
export type RunResult = {
  text: string
  receipts: string[]
  modelCalls: number
  usage: ModelUsage | null
}
export type AppResult<M extends AppMode> = M extends 'ask' ? AskResult : RunResult

type SignalOptions = { signal?: AbortSignal }
export type AppArgs<M extends AppMode> = M extends 'chat'
  ? [options: SignalOptions & { thread: string }]
  : M extends 'ask'
    ? [options?: SignalOptions & { query?: string }]
    : [options?: SignalOptions]
