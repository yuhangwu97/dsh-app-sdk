import { randomInt, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { estimateMicrounits } from '@yuhangwu97/dsh-app-sdk/internal/governance/budget.js'
import { readResponse } from '@yuhangwu97/dsh-app-sdk/internal/runtime/response-json.js'

const rate = z
  .number()
  .positive()
  .max(1000000)
  .refine((r) => Number(r.toFixed(6)) === r)
export const liveModelSchema = z.strictObject({
  apiKey: z.string().regex(/^[A-Za-z0-9._-]{1,1024}$/),
  model: z.string().regex(/^deepseek-[a-z0-9.-]{1,80}$/),
  maxMicrounits: z.int().positive(),
  rates: z.strictObject({
    inputPerMillion: rate,
    outputPerMillion: rate,
    cachedInputPerMillion: rate.optional(),
  }),
  timeoutMs: z.int().min(1000).max(120000).default(45000),
})
export type LiveModelCheck = z.input<typeof liveModelSchema>
const count = z.int().nonnegative()
const completion = z.object({
  id: z.string().trim().min(1).max(512),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ role: z.literal('assistant'), content: z.string().max(4096) }),
      }),
    )
    .length(1),
  usage: z.object({
    prompt_tokens: count.positive(),
    completion_tokens: count.positive().max(256),
    total_tokens: count.positive(),
    prompt_cache_hit_tokens: count.optional(),
    prompt_cache_miss_tokens: count.optional(),
  }),
})
const answer = z.strictObject({
  decision: z.enum(['eligible', 'late', 'unknown']),
  amount: count.nullable(),
  citation: z.string().nullable(),
})

/** Three synthetic, independent business checks. No retries or configurable destination. */
export async function checkLiveModel(
  input: LiveModelCheck,
  signal: AbortSignal,
  allowPaid = false,
) {
  const metrics = { calls: 0, correct: 0, inputTokens: 0, outputTokens: 0, estimatedMicrounits: 0 }
  const failed = { passed: false, metrics }
  if (allowPaid !== true) return failed
  try {
    const config = liveModelSchema.parse(input)
    const rates = config.rates
    const conservative = {
      inputPerMillion: Math.max(rates.inputPerMillion, rates.cachedInputPerMillion ?? 0),
      outputPerMillion: rates.outputPerMillion,
    }
    // Admission estimate for the short fixed prompt, not a provider-side billing guarantee.
    const allowance = estimateMicrounits(
      { inputTokens: 2048, outputTokens: 256, totalTokens: 2304, cacheReadTokens: null },
      conservative,
    )!
    if (3 * allowance > config.maxMicrounits) return failed
    const seen = new Set<string>()
    for (const scenario of ['eligible', 'late', 'unknown'] as const) {
      signal.throwIfAborted()
      if (metrics.estimatedMicrounits + allowance > config.maxMicrounits) return failed
      const amount = randomInt(201, 395)
      const ref = randomBytes(6).toString('hex')
      const policy =
        scenario === 'unknown'
          ? 'No applicable policy is available.'
          : 'Policy ' +
            ref +
            ': reimburse the actual hotel bill up to 400 yuan if filed by day 7 inclusive. Later claims are late.'
      const prompt =
        policy +
        ' Hotel bill: ' +
        amount +
        ' yuan. Filed on day ' +
        (scenario === 'late' ? 8 : 7) +
        '. Use only the supplied policy. Return a JSON object with exactly three fields: decision (eligible, late, or unknown if there is no policy), amount (integer yuan for eligible, otherwise null), citation (policy ID, or null if missing).'
      metrics.calls++
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + config.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: config.model,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          reasoning_effort: 'none',
          max_tokens: 256,
          stream: false,
        }),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]),
      })
      if (response.status !== 200) {
        await response.body?.cancel()
        return failed
      }
      const result = completion.parse(await readResponse(response, 65536))
      if (seen.has(result.id)) return failed
      seen.add(result.id)
      const u = result.usage
      if (
        u.prompt_cache_miss_tokens !== undefined &&
        (u.prompt_cache_hit_tokens === undefined ||
          u.prompt_cache_miss_tokens + u.prompt_cache_hit_tokens !== u.prompt_tokens)
      )
        return failed
      const units = estimateMicrounits(
        {
          inputTokens: u.prompt_tokens,
          outputTokens: u.completion_tokens,
          cacheReadTokens: u.prompt_cache_hit_tokens ?? null,
          totalTokens: u.total_tokens,
        },
        rates,
      )
      if (units === null || u.prompt_tokens > 2048) return failed
      metrics.inputTokens += u.prompt_tokens
      metrics.outputTokens += u.completion_tokens
      metrics.estimatedMicrounits += units
      if (metrics.estimatedMicrounits > config.maxMicrounits) return failed
      const a = answer.parse(JSON.parse(result.choices[0].message.content))
      if (
        a.decision === scenario &&
        a.amount === (scenario === 'eligible' ? amount : null) &&
        a.citation === (scenario === 'unknown' ? null : ref)
      )
        metrics.correct++
    }
    return { passed: !signal.aborted && metrics.correct === 3, metrics }
  } catch {
    return failed
  }
}
