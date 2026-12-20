import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { requireDsh } from '../../runtime/dsh-dependencies.js'
import { parseDocumentInWorker } from './library.js'

const maxBytes = 1024 * 1024
const timeoutMs = 12_000
const fetching = new Set<string>()
const common = { method: z.literal('httpDocument'), version: z.int().positive() }
const request = z.union([
  z.strictObject({
    ...common,
    filename: z.string().max(255).regex(/^[^/\\\p{C}]+\.(pdf|docx)$/iu),
    data: z.string().min(4).max(4 * Math.ceil(10 * maxBytes / 3)),
  }),
  z.strictObject({
    ...common,
    url: z.string().max(2048).regex(/^https:\/\/[^/@\\?#\s\p{C}]+(?:\/[^\\?#\s\p{C}]*)?$/iu),
  }),
])

// DSH accepts text/yaml but not application/yaml. Select the transport before
// issuing a single GET, never replay a rejected or redirected request.
async function fetchYaml(url: URL, signal: AbortSignal) {
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'manual', signal,
    headers: { accept: 'application/yaml, application/x-yaml, text/yaml, text/plain' },
  })
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  const tooLarge = Number(response.headers.get('content-length')) > maxBytes
  if (!response.body || response.status !== 200 || tooLarge ||
    !/^(?:application\/(?:x-|[\w.-]+\+)?yaml|text\/(?:plain|x-yaml|yaml))$/.test(type)) {
    await response.body?.cancel().catch(() => {})
    throw new AppError(tooLarge ? 'QUOTA_EXCEEDED' : 'INVALID_INPUT')
  }
  let size = 0
  const chunks: Uint8Array[] = []
  for await (const bytes of response.body) {
    size += bytes.length
    if (size > maxBytes) throw new AppError('QUOTA_EXCEEDED')
    chunks.push(bytes)
  }
  return { kind: 'text', content: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
}

async function fetchDocument(url: URL, tenant: string, caller: AbortSignal) {
  if (fetching.has(tenant) || fetching.size >= 4) throw new AppError('TENANT_BUSY')
  const signal = AbortSignal.any([caller, AbortSignal.timeout(timeoutMs)])
  fetching.add(tenant)
  try {
    if (/\.ya?ml$/i.test(url.pathname)) return await fetchYaml(url, signal)
    const { HttpFetchProvider } = requireDsh<typeof import('@deepseek-ai/dsh-web-fetch-http')>(
      '@deepseek-ai/dsh-web-fetch-http',
    )
    const provider = new HttpFetchProvider({
      maxResponseBytes: maxBytes, maxBodyChars: maxBytes, maxRedirects: 0, timeoutMs, userAgent: 'dsh-app-sdk',
    })
    const result = await provider.fetch({ url: url.href }, signal)
    if (result.statusCode !== 200 || result.url !== url.href) throw new AppError('INVALID_INPUT')
    if (result.truncated) throw new AppError('QUOTA_EXCEEDED')
    return result.body
  } catch (error) {
    if (error instanceof AppError) throw error
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (signal.aborted || code === 'WEB_ABORTED' || code === 'WEB_FETCH_TIMEOUT') throw new AppError('ABORTED')
    if (code === 'WEB_FETCH_TOO_LARGE') throw new AppError('QUOTA_EXCEEDED')
    throw new AppError('INVALID_INPUT')
  } finally {
    fetching.delete(tenant)
  }
}

export async function readConnectorDocument(
  input: unknown, allowedOrigins: readonly string[], signal: AbortSignal, tenant: string,
): Promise<{ text: string; format: string; warnings: string[] }> {
  const parsed = request.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  if (signal.aborted) throw new AppError('ABORTED')
  const cmd = parsed.data
  let text: string
  let format: string
  if ('url' in cmd) {
    const url = URL.parse(cmd.url)
    if (!url || url.href.length > 2048 || url.protocol !== 'https:' || url.username || url.password ||
      url.search || url.hash || /\.(pdf|docx)$/i.test(url.pathname)) throw new AppError('INVALID_INPUT')
    if (!allowedOrigins.includes(url.origin)) throw new AppError('DENIED')
    const body = await fetchDocument(url, tenant, signal)
    format = body.kind === 'html' ? 'HTML' : 'URL'
    text = body.kind === 'html' ? await parseDocumentInWorker(tenant, { html: body.content }, signal) : body.content
  } else {
    format = /\.pdf$/i.test(cmd.filename) ? 'PDF' : 'DOCX'
    text = await parseDocumentInWorker(tenant, { filename: cmd.filename, base64: cmd.data, connector: true }, signal)
  }
  if (Buffer.byteLength(text) > maxBytes) throw new AppError('QUOTA_EXCEEDED')
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}]/u.test(text)) throw new AppError('INVALID_INPUT')
  const warnings = format === 'PDF' ? ['仅提取 PDF 文字，请核对跨页断行、表格和图片中的参数。']
    : format === 'HTML' ? ['只读取静态网页正文，请核对动态加载的接口和参数是否齐全。'] : []
  return { text, format, warnings }
}
