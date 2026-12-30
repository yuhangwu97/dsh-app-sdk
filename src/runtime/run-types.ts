import type { RunResult } from '../contracts/app.js'
import type { Model } from '../contracts/model.js'
import type { Plugin } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { RuntimeEventSink } from './events.js'

export interface RuntimeOptions {
  tools: readonly BusinessTool[]
  plugins: readonly Plugin[]
  timeoutMs: number
  model: Model
  maxModelCalls: number
  checkAccess?: () => Promise<void>
  /** Trusted observer. Keep request-specific consumers on a request-scoped agent. */
  onEvent?: RuntimeEventSink
  /** Opt into unverified text on public, tool-free prompts only. */
  publicText?: boolean
  maxTokens?: number
  /** Opt into multi-tool-call turns on HostModel (default false; sequential single-tool behavior preserved). */
  parallelToolCalls?: boolean
  /** Bounded tool concurrency for HostModel multi-tool-call turns (1..8; >1 opts into multi-tool-call turns). */
  toolConcurrency?: number
  /** Optional default per-tool timeout (1..300000 ms) for HostModel multi-tool-call turns. */
  toolTimeoutMs?: number
}

export type RuntimeResult = RunResult & {
  executedTools: string[]
  runtimeStatus: 'completed'
}
