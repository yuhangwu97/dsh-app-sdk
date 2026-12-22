import { createRequire } from 'node:module'

export type {
  DeepSeekHarness as DshHarness,
  RunResult as DshRunResult,
  SdkUserQuestionRequest,
  SdkUserQuestionResult,
} from '@deepseek-ai/dsh-sdk-client'

export type DshSdkClient = typeof import('@deepseek-ai/dsh-sdk-client')

/** Load the DeepSeek Harness SDK client from the optional dependency. */
export async function loadDshSdkClient(): Promise<DshSdkClient> {
  return import('@deepseek-ai/dsh-sdk-client')
}

/**
 * Service entries that provide the native ask-user tool and question channel
 * to an interactive run. Resolved from this Harness distribution only.
 */
export function interactiveQuestionEntries(): { id: string; name: string }[] {
  const client = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-sdk-client/package.json')
  const harness = createRequire(createRequire(client).resolve('@deepseek-ai/dsh/package.json'))
  const tool = harness.resolve('@deepseek-ai/dsh-tool-ask-user')
  return [
    { id: 'user-questions', name: createRequire(tool).resolve('@deepseek-ai/dsh-user-questions') },
    { id: 'tool-ask-user', name: tool },
  ]
}

/** Resolve the installed DSH LLM provider plugin module for the loopback model proxy. */
export function resolvePiAiPluginEntry(): string {
  return createRequire(import.meta.url).resolve('@deepseek-ai/dsh-llm-pi-ai')
}
