/** Scripted local model for integration tests. Each step is one model request. */
export interface ModelRequest {
  tools?: { name: string; description?: string; input_schema?: Record<string, unknown> }[]
  messages: { role: string; content: unknown }[]
}
export type Step = string | { tool: string; args: Record<string, unknown> }
export type Script = (request: ModelRequest, index: number) => Step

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

export type HostStepResult = (
  { text: string } | { tool: string; args: Record<string, unknown> }
) & { usage?: ModelUsage | null }

export type Model =
  | HostModel
  | { script: Script }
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
