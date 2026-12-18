import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import type { EmbeddingModel } from '../../knowledge/adapters/postgres.js'
import { keywords, type Chunk } from '../../knowledge/chunking.js'
import { readResponse } from '../../runtime/response-json.js'

export const retrievalMode = z.enum(['keyword', 'vector', 'hybrid'])
type Mode = z.infer<typeof retrievalMode>
const mode = retrievalMode.default('keyword')
const similarity = z.number().min(-1).max(1)
const options = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('local'), mode, minSimilarity: similarity.default(0.2) }),
  z.strictObject({
    provider: z.literal('openai'), mode, minSimilarity: similarity.default(0.35),
    baseURL: z.string().max(2048).refine(value => {
      const url = URL.parse(value)
      return url?.protocol === 'https:' && !url.username && !url.password &&
        value.startsWith('https://') && !/[?#\\\s]/.test(value)
    }),
    apiKey: z.string().regex(/^[!-~]{1,4096}$/),
    model: z.string().regex(/^[!-~]{1,128}$/),
    dimensions: z.int().min(1).max(4096),
    timeoutMs: z.int().min(100).max(60000).default(10000),
  }),
])
export type LibraryVectorOptions = z.input<typeof options>
type Remote = Extract<z.output<typeof options>, { provider: 'openai' }>
type Guard = () => Promise<unknown>
type Vector = Float32Array
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function unit(values: number[]) {
  const norm = Math.hypot(...values)
  if (!norm || !Number.isFinite(norm)) throw new AppError('INVALID_OUTPUT')
  return Float32Array.from(values, n => n / norm)
}

// Signed feature hashing over normalized terms, not a neural embedding model.
function localVector(text: string) {
  const values = Array<number>(1024).fill(0)
  const terms = keywords(text, true)
  if (!terms.size) return new Float32Array(values.length)
  for (const term of terms) {
    let hash = 2166136261
    for (let i = 0; i < term.length; i++) hash = Math.imul(hash ^ term.charCodeAt(i), 16777619)
    const weight = /^\p{Script=Han}$/u.test(term) ? 0.4 : 1
    values[hash & 1023] += hash < 0 ? -weight : weight
  }
  return values.some(Boolean) ? unit(values) : new Float32Array(values.length)
}

async function remoteVectors(config: Remote, input: string[], signal: AbortSignal): Promise<Vector[]> {
  try {
    const res = await fetch(config.baseURL.replace(/\/+$/, '') + '/embeddings', {
      method: 'POST', signal, redirect: 'error',
      headers: { authorization: 'Bearer ' + config.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ input, model: config.model, encoding_format: 'float' }),
    })
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {})
      throw new AppError(res.status === 429 ? 'MODEL_LIMIT' : 'MODEL_UNAVAILABLE')
    }
    const payload = await readResponse(res, 4 * 1024 * 1024)
    const rows = z.object({ model: z.literal(config.model), data: z.array(z.unknown()).length(input.length) })
      .safeParse(payload)
    if (!rows.success) throw new AppError('INVALID_OUTPUT')
    const out: Vector[] = []
    for (const value of rows.data.data) {
      const row = z.object({ index: z.int().min(0).max(input.length - 1), embedding: z.unknown() }).safeParse(value)
      if (!row.success) throw new AppError('INVALID_OUTPUT')
      const { index, embedding } = row.data
      if (out[index] || !Array.isArray(embedding) || embedding.length !== config.dimensions ||
          !embedding.every(Number.isFinite)) throw new AppError('INVALID_OUTPUT')
      out[index] = unit(embedding)
    }
    return out
  } catch (error) {
    if (signal.aborted) throw new AppError('ABORTED')
    throw new AppError(error instanceof AppError ? error.code : 'MODEL_UNAVAILABLE')
  }
}

function cosine(left: Vector, right: Vector) {
  let dot = 0
  for (let i = 0; i < left.length; i++) dot += left[i] * right[i]
  return Math.max(-1, Math.min(dot, 1))
}

/** Create one instance per tenant. Only pass already authorized chunks to rank(). */
export function createLibraryVectors(input: LibraryVectorOptions = { provider: 'local' }) {
  const result = options.safeParse(input)
  if (!result.success) throw new AppError('INVALID_INPUT')
  const config = result.data
  const model = config.provider === 'openai' ? config.model : 'term-hash-v1'
  const dimensions = config.provider === 'openai' ? config.dimensions : 1024
  const { minSimilarity } = config
  const info = Object.freeze({ provider: config.provider, model, dimensions, minSimilarity, mode: config.mode })
  const timeoutMs = config.provider === 'openai' ? config.timeoutMs : 10000
  const space = config.provider === 'openai' ? digest(config.baseURL + '\n' + model + '\n' + dimensions) : model
  const embed = (texts: string[], signal: AbortSignal) => config.provider === 'openai'
    ? remoteVectors(config, texts, signal) : texts.map(localVector)
  const embedding: EmbeddingModel = {
    id: 'studio-v1:' + space, dimensions, minSimilarity,
    async embed(text) {
      if (typeof text !== 'string' || !text.trim()) throw new AppError('INVALID_INPUT')
      const [vector] = await embed([text], AbortSignal.timeout(timeoutMs))
      if (!vector.some(Boolean)) throw new AppError('INVALID_INPUT')
      return Array.from(vector)
    },
  }

  // At most one library's worth of vectors. No document text, user queries or ACLs are cached.
  const cache = new Map<string, Vector>()
  async function rank(tenant: string, chunks: Chunk[], query: string, limit: number,
    mode: Mode, check: Guard, caller?: AbortSignal) {
    if (caller?.aborted) throw new AppError('ABORTED')
    if (!retrievalMode.safeParse(mode).success || typeof query !== 'string' ||
        !Number.isInteger(limit) || limit < 1 || limit > 50 || chunks.length > 4096)
      throw new AppError('INVALID_INPUT')
    const terms = keywords(query)
    if (!terms.size) throw new AppError('INVALID_INPUT')
    if (!chunks.length) return []
    const signal = caller ? AbortSignal.any([caller, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    const verify = async () => {
      if (signal.aborted) throw new AppError('ABORTED')
      await check()
      if (signal.aborted) throw new AppError('ABORTED')
    }
    const scores = chunks.map(({ id, revision, text, terms: indexed }) => {
      let matches = 0
      for (const term of terms) if (indexed.has(term)) matches++
      return { id, revision, text, matches, similarity: null as number | null, score: 0 }
    })
    if (mode !== 'keyword') {
      const ids = scores.map(p => digest([tenant, p.id, p.revision, p.text].join('\0')))
      const vectors = ids.map(id => cache.get(id))
      const missing = ids.flatMap((_, i) => vectors[i] ? [] : [i])
      // Keep a bounded batch size and recheck the live grant before each external request.
      for (let offset = 0; offset < missing.length; offset += 32) {
        if (config.provider === 'openai') await verify()
        const indices = missing.slice(offset, offset + 32)
        const batch = await embed(indices.map(i => scores[i].text), signal)
        if (config.provider === 'openai') await verify()
        indices.forEach((i, k) => {
          vectors[i] = batch[k]
          cache.set(ids[i], batch[k])
          if (cache.size > 4096) cache.delete(cache.keys().next().value!)
        })
      }
      await verify()
      const [target] = await embed([query], signal)
      // A punctuation-only passage can have a zero local vector. Its cosine is undefined.
      if (target.some(Boolean)) scores.forEach((p, i) => {
        const vector = vectors[i]!
        if (vector.some(Boolean)) p.similarity = cosine(target, vector)
      })
    }
    await verify()
    // Use the same reciprocal rank constant as postgresKnowledge.
    const merge = (by: 'matches' | 'similarity', threshold: number) =>
      scores.filter(p => p[by] !== null && p[by] >= threshold).sort((a, b) => b[by]! - a[by]!)
        .forEach((p, i) => { p.score += 1 / (61 + i) })
    if (mode !== 'vector') merge('matches', 1)
    if (mode !== 'keyword') merge('similarity', minSimilarity)
    return scores.filter(p => p.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)
  }
  return Object.freeze({ info, embedding: Object.freeze(embedding), rank })
}
