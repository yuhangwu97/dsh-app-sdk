/** Scripted local model for integration tests (legacy DSH script shape). Each step is one model request. */
export interface ModelRequest {
  tools?: { name: string; description?: string; input_schema?: Record<string, unknown> }[]
  messages: { role: string; content: unknown }[]
}
export type Step = string | { tool: string; args: Record<string, unknown> }
export type Script = (request: ModelRequest, index: number) => Step

/**
 * A host model (`{ protocol: 'host', name, step }`) runs entirely in the host runtime and
 * needs no optional DSH dependency. `scripted(...)` in `@yuhangwu97/dsh-app-sdk/testing`
 * returns one. The legacy `{ script: Script }` wrapper keeps the DSH runtime path; wrapping
 * a HostModel as `{ script: HostModel }` is accepted for compatibility and runs on the host
 * path (except DSH plugin agents, which keep the legacy DSH script path).
 */

export interface HostModel {
  protocol: 'host'
  name: string
  step: HostStep
}

export type HostStep = (request: HostStepRequest) => HostStepResult | Promise<HostStepResult>

export interface HostStepRequest {
  input: string
  tools: readonly { name: string; description: string; parameters: Record<string, unknown> }[]
  results: readonly { tool: string; args: Record<string, unknown>; result: string }[]
  signal: AbortSignal
  maxTokens?: number
}

export interface HostToolCall {
  /** Optional stable call id (1..128 chars) for correlation. */
  id?: string
  tool: string
  args: Record<string, unknown>
  /** Optional per-call timeout override (1..300000 ms). */
  timeoutMs?: number
}

export type HostStepResult = (
  | { text: string }
  | { tool: string; args: Record<string, unknown> }
  | { toolCalls: readonly HostToolCall[] }
) & { usage?: ModelUsage | null }

export type Model =
  | HostModel
  /** Legacy script model: a `Script` callback runs on the DSH runtime; a `HostModel` (e.g. `scripted(...)`) runs on the host path. */
  | { script: Script | HostModel }
  | { apiKey: string; name?: string; protocol?: 'deepseek' }
  | {
      protocol: 'openai'
      baseURL: string
      name: string
      apiKey?: string
      /** Context window size in tokens (positive safe integer, default 32768). */
      contextWindow?: number
      /** Max output tokens for the OpenAI-compatible model entry (positive safe integer, default 4096). */
      maxTokens?: number
    }

/** Token counts for one completed run across all model calls. */
export interface ModelUsage {
  /** Includes cache reads and writes. */
  inputTokens: number
  outputTokens: number
  totalTokens: number
  /** Subset of inputTokens. Null if any call omitted the cache read count. */
  cacheReadTokens: number | null
}
