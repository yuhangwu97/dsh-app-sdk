import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { retrieveRagRows } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/adapters/rag.js'
import { readResponse } from '@yuhangwu97/dsh-app-sdk/internal/runtime/response-json.js'
import { targetURL } from './production-reliability.js'

const id = z
  .string()
  .min(1)
  .max(1024)
  .refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(s))
const token = z
  .string()
  .max(8192)
  .regex(/^[A-Za-z0-9._~+/-]+=*$/)
const url = z
  .string()
  .max(4096)
  .regex(/^https?:\/\/[^\\\s?#]+$/)
  .refine((s) => {
    try {
      const u = new URL(s)
      return (
        !u.username &&
        !u.password &&
        (u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
      )
    } catch {
      return false
    }
  })
const root = (s: string) => new URL(s).href.replace(/\/+$/, '')
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const query = z
  .string()
  .min(1)
  .max(16384)
  .regex(/\S/)
  .refine((s) => !/[\0\p{Surrogate}]/u.test(s))
const timeoutMs = z.int().min(1).max(60000).default(10000)
const principal = { tenant: id, user: id, issuer: id, subject: id }
export const directorySchema = z
  .strictObject({
    gatewayURL: url,
    session: token,
    directoryURL: url,
    observerToken: token,
    ...principal,
    query,
    passageId: id,
    revision: id,
    timeoutMs,
    waitMs: z.int().min(100).max(600000).default(15000),
    pollMs: z.int().min(100).max(30000).default(500),
  })
  .refine((c) => c.session !== c.observerToken && c.pollMs < c.waitMs)

const member = z.strictObject({
  ...principal,
  sessionSha256: z.string().regex(/^[a-f0-9]{64}$/),
  active: z.boolean(),
  exp: z.int().positive(),
})
const hits = z.array(z.object({ id, revision: id, text: z.string().regex(/\S/) })).length(1)
const denied = z.strictObject({ error: z.strictObject({ code: z.literal('DENIED') }) })

type Result = { passed: boolean; metrics: Record<string, number> }
export type DirectoryCheck = z.input<typeof directorySchema>

async function post(
  url: string,
  bearer: string,
  body: unknown,
  signal: AbortSignal,
  timeout: number,
) {
  signal.throwIfAborted()
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    headers: {
      Authorization: 'Bearer ' + bearer,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  })
  const data = await readResponse(response, 256 * 1024)
  return { status: response.status, data }
}

/** Observe an externally managed departure. Never change an account or accept a transport error as denial. */
export async function checkDirectory(input: DirectoryCheck, signal: AbortSignal): Promise<Result> {
  const metrics = { activeReads: 0, directoryReads: 0, disabled: 0, deniedReads: 0 }
  const failed = { passed: false, metrics }
  try {
    const config = directorySchema.parse(input)
    const sessionSha256 = hash(config.session)
    const controller = AbortSignal.any([signal, AbortSignal.timeout(config.waitMs)])
    let expiry: number | undefined
    const valid = () => expiry !== undefined && Date.now() / 1000 < expiry
    async function lookup() {
      const reply = await post(
        config.directoryURL,
        config.observerToken,
        { sessionSha256 },
        controller,
        config.timeoutMs,
      )
      const row = member.parse(reply.data)
      if (
        reply.status !== 200 ||
        row.sessionSha256 !== sessionSha256 ||
        row.tenant !== config.tenant ||
        row.user !== config.user ||
        row.issuer !== config.issuer ||
        row.subject !== config.subject ||
        (expiry !== undefined && row.exp !== expiry)
      )
        throw Error()
      expiry = row.exp
      if (!valid()) throw Error()
      metrics.directoryReads++
      return row.active
    }
    const search = () =>
      post(
        root(config.gatewayURL) + '/v1/search',
        config.session,
        { query: config.query, limit: 1 },
        controller,
        config.timeoutMs,
      )

    if (!(await lookup())) return failed
    const before = await search()
    const [hit] = hits.parse(before.data)
    if (
      before.status !== 200 ||
      hit.id !== config.passageId ||
      hit.revision !== config.revision ||
      !valid()
    )
      return failed
    metrics.activeReads++
    // The operator disables the dedicated test account independently. Stop on the first
    // observed denial of membership and require that the original credential already fails.
    do {
      await wait(config.pollMs, undefined, { signal: controller })
    } while (await lookup())
    metrics.disabled++
    const after = await search()
    if (after.status !== 403 || !denied.safeParse(after.data).success || !valid()) return failed
    metrics.deniedReads++
    if ((await lookup()) || controller.aborted) return failed
    return { passed: true, metrics }
  } catch {
    return failed
  }
}

// Match the printable API key format accepted by both retrieval adapters.
const apiKey = z
  .string()
  .max(8192)
  .regex(/^[\x21-\x7e]+$/)
const target = z.strictObject({
  datasetId: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._~-]{0,255}$/),
  query,
  documentId: id,
  revision: z.string().regex(/^sha256:[a-f0-9]{64}$/),
})
const dataset = target
  .extend({
    baseURL: url,
    apiKey,
    restrictedApiKey: apiKey,
    control: target,
    timeoutMs,
  })
  .refine((c) => c.apiKey !== c.restrictedApiKey && c.datasetId !== c.control.datasetId)
export const externalKnowledgeSchema = z.strictObject({ dify: dataset, ragflow: dataset })
export type ExternalKnowledgeCheck = z.input<typeof externalKnowledgeSchema>

const providers = ['dify', 'ragflow'] as const
type Provider = (typeof providers)[number]
type ProviderCheck = { passed: boolean; metrics: { reads: number; denied: number } }

export const externalKnowledgeDiagnosticSchema = z.strictObject({
  provider: z.enum(providers),
  config: dataset.refine((c) => targetURL.safeParse(c.baseURL).success),
})
export type ExternalKnowledgeDiagnosticInput = z.input<typeof externalKnowledgeDiagnosticSchema>
export type ExternalKnowledgeDiagnosticResult = ProviderCheck & { scope: 'single-provider' } & (
  | { provider: 'dify'; unverifiedProvider: 'ragflow' }
  | { provider: 'ragflow'; unverifiedProvider: 'dify' }
)

// Do not turn an empty search, an expired key, or a backend error into an ACL pass.
// A trusted translation at the provider boundary can normalize product-specific denials.
const refused = z.union([
  denied,
  z.strictObject({
    code: z.enum(['forbidden', 'permission_denied', 'access_denied', 'DENIED', 'FORBIDDEN']),
    status: z.literal(403).optional(),
    message: z.string().optional(),
  }),
])

async function checkProvider(
  provider: Provider,
  config: z.output<typeof dataset>,
  signal: AbortSignal,
): Promise<ProviderCheck> {
  const metrics = { reads: 0, denied: 0 }
  const failed = { passed: false, metrics }
  const { baseURL, apiKey, restrictedApiKey, control, timeoutMs } = config

  async function request(doc: z.output<typeof target>, key: string) {
    signal.throwIfAborted()
    return retrieveRagRows(
      provider,
      {
        baseURL: root(baseURL),
        datasetId: doc.datasetId,
        apiKey: key,
        maxResponseBytes: 2 * 1024 * 1024,
      },
      doc.query,
      5,
      AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    )
  }

  async function positive(doc: z.output<typeof target>, key: string) {
    const response = await request(doc, key)
    if (!response.ok) {
      await response.response.body?.cancel()
      throw Error()
    }
    if (
      !response.rows
        .slice(0, 5)
        .some(
          (row) =>
            row.documentId === doc.documentId && 'sha256:' + hash(row.content) === doc.revision,
        )
    )
      throw Error()
    metrics.reads++
  }

  try {
    await positive(config, apiKey)
    await positive(control, restrictedApiKey)
    const negative = await request(config, restrictedApiKey)
    if (negative.ok) return failed
    const data = await readResponse(negative.response, 65536)
    if (negative.response.status !== 403 || !refused.safeParse(data).success) return failed
    metrics.denied++
    // A key revoked during the negative case must not count as dataset isolation.
    await positive(control, restrictedApiKey)
    return { passed: true, metrics }
  } catch {
    return failed
  }
}

/** Check one deployment-owned HTTPS target and report the scope of the evidence. */
export async function diagnoseExternalKnowledge(
  input: ExternalKnowledgeDiagnosticInput,
  signal: AbortSignal,
): Promise<ExternalKnowledgeDiagnosticResult> {
  const parsed = externalKnowledgeDiagnosticSchema.safeParse(input)
  if (!parsed.success)
    throw new AppError('INVALID_INPUT', 'Invalid external knowledge diagnostic configuration')
  const { provider, config } = parsed.data
  const { passed, metrics } = await checkProvider(provider, config, signal)
  const result = { scope: 'single-provider' as const, passed: passed && !signal.aborted, metrics }
  return provider === 'dify'
    ? { ...result, provider, unverifiedProvider: 'ragflow' }
    : { ...result, provider, unverifiedProvider: 'dify' }
}

/** Check actual upstream credentials against a protected dataset and a separate control dataset. */
export async function checkExternalKnowledge(
  input: ExternalKnowledgeCheck,
  signal: AbortSignal,
): Promise<Result> {
  const metrics = { difyReads: 0, difyDenied: 0, ragflowReads: 0, ragflowDenied: 0 }
  const failed = { passed: false, metrics }
  try {
    const config = externalKnowledgeSchema.parse(input)
    for (const provider of providers) {
      const result = await checkProvider(provider, config[provider], signal)
      metrics[`${provider}Reads`] = result.metrics.reads
      metrics[`${provider}Denied`] = result.metrics.denied
      if (!result.passed) return failed
    }
    signal.throwIfAborted()
    return { passed: true, metrics }
  } catch {
    return failed
  }
}
