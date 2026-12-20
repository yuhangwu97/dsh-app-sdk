import { AppError } from '../../contracts/errors.js'
import { requireDsh } from '../../runtime/dsh-dependencies.js'

// Only called in the document worker. The DSH renderer handles hidden elements,
// code blocks, tables and HTML nesting limits without executing page scripts.
export function htmlToMarkdown(html: string): string {
  const { formatFetchOutput, fetchMetaFromValue, fetchMetaFromResult } =
    requireDsh<typeof import('@deepseek-ai/dsh-tool-web')>('@deepseek-ai/dsh-tool-web')
  const limit = 1024 * 1024 + 2048
  const result = {
    url: 'https://example.invalid/', statusCode: 200, truncated: false,
    body: { kind: 'html' as const, content: html },
  }
  // Use the same renderer for the envelope, so no URL or tool notice enters the source document.
  const header = formatFetchOutput({ ...result, body: { kind: 'text', content: '' } }, limit)
  const rendered = formatFetchOutput(result, limit)
  if (fetchMetaFromResult(fetchMetaFromValue(result, limit))?.truncated !== false)
    throw new AppError('QUOTA_EXCEEDED')
  const text = rendered.slice(header.length)
  if (!rendered.startsWith(header) || text === '[HTML content omitted: unable to convert safely.]')
    throw new AppError('INVALID_INPUT')
  return text
}
