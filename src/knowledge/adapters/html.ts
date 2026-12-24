/**
 * Dependency-free HTML -> text ingestion. Regex/token based, bounded, no HTML
 * execution or network. This is a text extractor, not an HTML sanitizer.
 */
import { AppError } from '../../contracts/errors.js'
import type { MarkdownDocument, MarkdownKnowledge } from '../../contracts/knowledge.js'
import { markdownKnowledge } from './memory.js'

const DEFAULT_MAX_INPUT = 2_000_000
const DEFAULT_MAX_OUTPUT = 200_000
const TRUNCATION = '\n...[truncated]...\n'

export interface HtmlTextOptions {
  maxChars?: number
  maxInputChars?: number
  keepLinks?: boolean
  stripLandmarks?: boolean
}

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®',
    mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»', middot: '·', bull: '•',
  }
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const value = code[1]?.toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)
      if (!Number.isFinite(value) || value < 0 || value > 0x10ffff || value === 0 || (value >= 0xd800 && value <= 0xdfff)) return ''
      return String.fromCodePoint(value)
    }
    return Object.hasOwn(named, code.toLowerCase()) ? named[code.toLowerCase()] : match
  })
}

function safeHref(raw: string): string | undefined {
  const value = decodeEntities(raw).trim().replace(/^['"]|['"]$/g, '')
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return undefined
  if (/^(?:javascript|data|vbscript|file):/i.test(value)) return undefined
  return value
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 0) return ''
  if (maxChars <= TRUNCATION.length) return TRUNCATION.slice(0, maxChars)
  const room = maxChars - TRUNCATION.length
  const head = Math.ceil(room / 2)
  return text.slice(0, head) + TRUNCATION + text.slice(text.length - (room - head))
}

function normalize(text: string): string {
  const lines = text.split(/\r\n?|\n/).map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
  const output: string[] = []
  for (const line of lines) {
    if (!line) {
      if (output.length && output[output.length - 1] !== '') output.push('')
      continue
    }
    output.push(line)
  }
  while (output.length && output[output.length - 1] === '') output.pop()
  return output.join('\n')
}

/** Convert HTML to bounded plain text with headings, links, lists and table text. */
export function htmlToText(html: string, options: HtmlTextOptions = {}): string {
  if (typeof html !== 'string' || html.length > DEFAULT_MAX_INPUT || /[\u0000]/.test(html))
    invalid('Invalid HTML')
  if (options === null || typeof options !== 'object' || Array.isArray(options)) invalid('Invalid HTML options')
  for (const key of Object.keys(options)) {
    if (!['maxChars', 'maxInputChars', 'keepLinks', 'stripLandmarks'].includes(key)) invalid('Invalid HTML options')
  }
  const maxChars = options.maxChars ?? DEFAULT_MAX_OUTPUT
  if (!Number.isSafeInteger(maxChars) || maxChars < 32 || maxChars > DEFAULT_MAX_OUTPUT) invalid('Invalid HTML limit')
  if (options.maxInputChars !== undefined && (!Number.isSafeInteger(options.maxInputChars) || options.maxInputChars < 1 || options.maxInputChars > DEFAULT_MAX_INPUT))
    invalid('Invalid HTML input limit')
  if (html.length > (options.maxInputChars ?? DEFAULT_MAX_INPUT)) invalid('HTML input is too large')
  const keepLinks = options.keepLinks !== false
  const stripLandmarks = options.stripLandmarks !== false
  let text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<!doctype[^>]*>/gi, ' ')
    .replace(/<\?[\s\S]*?\?>/g, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' ')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, ' ')
  if (stripLandmarks)
    text = text.replace(/<(script|style|noscript|template|svg|canvas|nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  else
    text = text.replace(/<(script|style|noscript|template|svg|canvas)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  // Remove unclosed script/style/template-like blocks rather than leaking code.
  text = text.replace(/<(script|style|noscript|template|svg|canvas)\b[^>]*>[\s\S]*$/gi, ' ')
  text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (match, attrs: string, inner: string) => {
    if (!keepLinks) return inner
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    const href = hrefMatch ? safeHref(hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : undefined
    const label = inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    if (!href) return label
    return (label ? label + ' ' : '') + '(' + href + ')'
  })
  text = text
    .replace(/<h([1-6])\b[^>]*>/gi, (_match, level: string) => '\n\n' + '#'.repeat(Number(level)) + ' ')
    .replace(/<\/h[1-6]\s*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:p|div|section|article|blockquote|pre|table|thead|tbody|tfoot|ul|ol|main|dl|dt|dd)\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, ' | ')
    .replace(/<\/?tr\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
  text = normalize(decodeEntities(text))
  // Tighten table cells: collapse empty cells and keep `a | b` per row.
  text = text.split('\n').map((line) => {
    if (!line.includes('|')) return line
    const cells = line.split('|').map((cell) => cell.trim()).filter(Boolean)
    return cells.length > 1 ? cells.join(' | ') : cells[0] ?? ''
  }).join('\n')
  // Keep literal markdown-sensitive lines as plain text when they came from HTML.
  return truncate(text, maxChars)
}

function htmlTextOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input && typeof input === 'object' && !Array.isArray(input) && typeof (input as { html?: unknown }).html === 'string')
    return (input as { html: string }).html
  invalid('Invalid HTML input')
}

export interface HtmlDocumentMeta {
  tenant?: string
  id?: string
  revision?: string
  readers?: readonly string[]
  [key: string]: unknown
}

/** Build a MarkdownDocument (or `{markdown}` fragment) from HTML. */
export function htmlDocument<T extends HtmlDocumentMeta = HtmlDocumentMeta>(
  input: string | ({ html: string } & T),
  meta?: T & HtmlTextOptions,
): { markdown: string } & T {
  const html = htmlTextOf(input)
  const merged = (typeof input === 'object' && input !== null ? { ...(input as T), ...(meta ?? {}) } : { ...(meta ?? {}) }) as T & HtmlTextOptions
  const { maxChars, maxInputChars, keepLinks, stripLandmarks, html: _html, ...rest } = merged as T & HtmlTextOptions & { html?: unknown }
  return { ...(rest as T), markdown: htmlToText(html, {
    ...(maxChars !== undefined && { maxChars }),
    ...(maxInputChars !== undefined && { maxInputChars }),
    ...(keepLinks !== undefined && { keepLinks }),
    ...(stripLandmarks !== undefined && { stripLandmarks }),
  }) }
}

export const markdownFromHtml = htmlToText

/** Markdown storage whose upsert accepts `html` and stores the extracted text. */
export function htmlKnowledge(docs: readonly (HtmlDocumentMeta & { html?: string; markdown?: string })[] = []): MarkdownKnowledge {
  if (!Array.isArray(docs)) invalid('Invalid HTML knowledge documents')
  const base = markdownKnowledge()
  const upsert = (doc: unknown, expectedRevision?: string) => {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) invalid('Invalid HTML document')
    const record = doc as Record<string, unknown>
    if (record.html === undefined) {
      base.upsert(doc as MarkdownDocument, expectedRevision)
      return
    }
    if (typeof record.html !== 'string') invalid('Invalid HTML document')
    if (record.markdown !== undefined) invalid('Provide html or markdown, not both')
    const { html, ...rest } = record
    const text = htmlToText(html)
    if (!text.trim()) invalid('HTML document has no text')
    base.upsert({ ...rest, markdown: text } as MarkdownDocument, expectedRevision)
  }
  const store = {
    upsert,
    remove: base.remove.bind(base),
    search: base.search.bind(base),
  } as MarkdownKnowledge
  Object.defineProperty(store, 'reload', { configurable: true, get() { return base.reload } })
  for (const doc of docs) upsert(doc)
  return store
}
