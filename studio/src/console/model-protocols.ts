import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { ModelUsage } from '@yuhangwu97/dsh-app-sdk/internal/contracts/model.js'
import type { StudioContext } from './extensions.js'

export interface ModelProtocol {
  endpoint: string
  request(key: string, instruction: string, input: string, responseFormat?: StudioContext['responseFormat']): {
    headers: Record<string, string>
    body: object
  }
  parse(input: unknown): { text: string; usage: ModelUsage }
}

type NativeRoute = {
  protocol: 'anthropic' | 'gemini'
  model: string
  responseModels?: readonly string[]
  maxOutputTokens: number
}

const count = z.int().nonnegative()
const anthropicReply = z.object({
  type: z.literal('message').optional(),
  role: z.literal('assistant').optional(),
  model: z.string(), stop_reason: z.string(), content: z.unknown().optional(), usage: z.unknown().optional(),
})
const anthropicContent = z.array(z.strictObject({
  type: z.literal('text'), text: z.string(), citations: z.array(z.unknown()).nullish(),
})).min(1)
const anthropicUsage = z.object({
  input_tokens: count, output_tokens: count,
  cache_creation_input_tokens: count.nullish(), cache_read_input_tokens: count.nullish(),
  server_tool_use: z.record(z.string(), z.literal(0)).nullish(),
})

const geminiReply = z.object({
  modelVersion: z.string(),
  promptFeedback: z.object({ blockReason: z.literal('BLOCK_REASON_UNSPECIFIED').optional() }).optional(),
  candidates: z.array(z.object({ finishReason: z.string(), content: z.unknown().optional() })).length(1),
  usageMetadata: z.unknown().optional(),
})
const geminiContent = z.object({
  role: z.literal('model').optional(),
  parts: z.array(z.strictObject({
    text: z.string(), thought: z.boolean().optional(), thoughtSignature: z.string().optional(),
    partMetadata: z.object({}).optional(),
  })).min(1),
})
const geminiUsage = z.object({
  promptTokenCount: count, candidatesTokenCount: count.positive(), totalTokenCount: count,
  thoughtsTokenCount: count.optional(), cachedContentTokenCount: count.optional(),
  toolUsePromptTokenCount: z.literal(0).optional(),
})

function reply(text: string, usage: ModelUsage, maxOutputTokens: number) {
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens } = usage
  if (!text.trim() || text.length > 16000 || inputTokens <= 0 || outputTokens <= 0 ||
      outputTokens > maxOutputTokens || (cacheReadTokens ?? 0) > inputTokens ||
      !Number.isSafeInteger(totalTokens) || inputTokens + outputTokens !== totalTokens)
    throw new AppError('INVALID_OUTPUT')
  return { text, usage }
}

export function nativeModelProtocol(config: NativeRoute): ModelProtocol {
  const { protocol, model, maxOutputTokens } = config
  const responseModels = config.responseModels ?? [model]
  if (protocol === 'anthropic') {
    return {
      endpoint: 'https://api.anthropic.com/v1/messages',
      request(key, instruction, input) {
        return {
          headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          body: {
            model, stream: false, max_tokens: maxOutputTokens, system: instruction,
            messages: [{ role: 'user', content: input }],
          },
        }
      },
      parse(input) {
        const result = anthropicReply.safeParse(input)
        if (!result.success || !responseModels.includes(result.data.model)) throw new AppError('INVALID_OUTPUT')
        const { stop_reason: stop, content, usage } = result.data
        if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') throw new AppError('MODEL_LIMIT')
        if (stop !== 'end_turn') throw new AppError('INVALID_OUTPUT')
        const blocks = anthropicContent.safeParse(content)
        if (!blocks.success) throw new AppError('INVALID_OUTPUT')
        if (usage == null) throw new AppError('MISSING_RECEIPT')
        const metered = anthropicUsage.safeParse(usage)
        if (!metered.success) throw new AppError('INVALID_OUTPUT')
        const { input_tokens, output_tokens: outputTokens, cache_creation_input_tokens, cache_read_input_tokens } = metered.data
        const cacheReadTokens = cache_read_input_tokens ?? null
        const inputTokens = input_tokens + (cache_creation_input_tokens ?? 0) + (cacheReadTokens ?? 0)
        return reply(blocks.data.map(block => block.text).join(''), {
          inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadTokens,
        }, maxOutputTokens)
      },
    }
  }

  return {
    endpoint: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    request(key, instruction, input) {
      return {
        headers: { 'x-goog-api-key': key },
        body: {
          ...(instruction && { systemInstruction: { parts: [{ text: instruction }] } }),
          contents: [{ role: 'user', parts: [{ text: input }] }],
          generationConfig: { maxOutputTokens, candidateCount: 1 },
        },
      }
    },
    parse(input) {
      const result = geminiReply.safeParse(input)
      if (!result.success || !responseModels.includes(result.data.modelVersion)) throw new AppError('INVALID_OUTPUT')
      const { candidates: [candidate], usageMetadata } = result.data
      if (candidate.finishReason === 'MAX_TOKENS') throw new AppError('MODEL_LIMIT')
      if (candidate.finishReason !== 'STOP') throw new AppError('INVALID_OUTPUT')
      const content = geminiContent.safeParse(candidate.content)
      if (!content.success) throw new AppError('INVALID_OUTPUT')
      if (usageMetadata == null) throw new AppError('MISSING_RECEIPT')
      const metered = geminiUsage.safeParse(usageMetadata)
      if (!metered.success) throw new AppError('INVALID_OUTPUT')
      const { promptTokenCount: inputTokens, candidatesTokenCount, totalTokenCount: totalTokens,
        thoughtsTokenCount, cachedContentTokenCount } = metered.data
      const text = content.data.parts.filter(part => !part.thought).map(part => part.text).join('')
      return reply(text, {
        inputTokens, outputTokens: candidatesTokenCount + (thoughtsTokenCount ?? 0),
        totalTokens, cacheReadTokens: cachedContentTokenCount ?? null,
      }, maxOutputTokens)
    },
  }
}
