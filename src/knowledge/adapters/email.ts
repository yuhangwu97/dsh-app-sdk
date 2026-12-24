/**
 * Dependency-free RFC822-ish email -> text ingestion. Plain text is preferred,
 * a single HTML alternative is converted with htmlToText, attachments are skipped
 * with a short note. Bounded; no network, MIME library or execution.
 */
import { AppError } from '../../contracts/errors.js'
import type { MarkdownDocument, MarkdownKnowledge } from '../../contracts/knowledge.js'
import { htmlToText } from './html.js'
import { markdownKnowledge } from './memory.js'

const DEFAULT_MAX_INPUT = 2_000_000
const DEFAULT_MAX_OUTPUT = 200_000
const TRUNCATION = '\n...[truncated]...\n'

export interface EmailTextOptions {
  maxChars?: number
  maxInputChars?: number
  includeHeaders?: boolean
}

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 0) return ''
  if (maxChars <= TRUNCATION.length) return TRUNCATION.slice(0, maxChars)
  const room = maxChars - TRUNCATION.length
  const head = Math.ceil(room / 2)
  return text.slice(0, head) + TRUNCATION + text.slice(text.length - (room - head))
}

function parseHeaders(block: string): Map<string, string> {
  const headers = new Map<string, string>()
  for (const rawLine of block.split(/\r\n?|\n/)) {
    if (!rawLine.trim()) continue
    if (/^[ \t]/.test(rawLine)) {
      const previous = [...headers.keys()].pop()
      if (previous) headers.set(previous, headers.get(previous) + ' ' + rawLine.trim())
      continue
    }
    const index = rawLine.indexOf(':')
    if (index <= 0) continue
    const name = rawLine.slice(0, index).trim().toLowerCase()
    if (name) headers.set(name, rawLine.slice(index + 1).trim())
  }
  return headers
}

function decodeTransfer(body: string, encoding: string): string {
  const value = encoding.toLowerCase().trim()
  if (value === 'base64') {
    try {
      return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
    } catch {
      return body
    }
  }
  if (value === 'quoted-printable') {
    return body.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
  }
  return body
}

function contentType(header: string | undefined): { type: string; params: Record<string, string> } {
  const [type, ...rest] = (header ?? 'text/plain').split(';')
  const params: Record<string, string> = {}
  for (const part of rest) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    params[part.slice(0, index).trim().toLowerCase()] = part.slice(index + 1).trim().replace(/^"|"$/g, '')
  }
  return { type: type.trim().toLowerCase() || 'text/plain', params }
}

interface ParsedPart {
  headers: Map<string, string>
  body: string
  attachment: boolean
  contentType: string
  text: string
}

function parsePart(block: string): ParsedPart {
  const separator = /\r\n\r\n|\n\n/.exec(block)
  const headerBlock = separator ? block.slice(0, separator.index) : ''
  const body = separator ? block.slice(separator.index + separator[0].length) : block
  const headers = parseHeaders(headerBlock)
  const content = contentType(headers.get('content-type'))
  const disposition = (headers.get('content-disposition') ?? '').toLowerCase()
  const attachment = disposition.startsWith('attachment') || headers.has('content-id') || headers.has('content-location')
    ? disposition.startsWith('attachment') || !content.type.startsWith('text/')
    : false
  const decoded = decodeTransfer(body, headers.get('content-transfer-encoding') ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
  const text = content.type === 'text/html' ? htmlToText(decoded, { keepLinks: true }) : decoded
  return { headers, body: decoded, attachment, contentType: content.type, text }
}

function extractBody(rawBody: string, mainHeaders: Map<string, string>): { text: string; attachments: string[] } {
  const content = contentType(mainHeaders.get('content-type'))
  if (content.type.startsWith('multipart/') && content.params.boundary) {
    const boundary = content.params.boundary
    const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const parts = rawBody.split(new RegExp('--' + escaped + '(?:--)?[ \\t]*(?:\\r?\\n|$)'))
    const parsed: ParsedPart[] = []
    for (const part of parts.slice(1)) {
      if (!part.trim() || part.trim() === '--') continue
      parsed.push(parsePart(part.replace(/\r?\n$/, '')))
    }
    const attachments = parsed.filter((part) => part.attachment).map((part) => {
      const name = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(part.headers.get('content-disposition') ?? '')
      return (name?.[1] ?? name?.[2] ?? 'attachment').trim()
    }).filter(Boolean)
    const plain = parsed.find((part) => !part.attachment && part.contentType === 'text/plain' && part.text.trim())
    if (plain) return { text: plain.text, attachments }
    const html = parsed.find((part) => !part.attachment && part.contentType === 'text/html' && part.text.trim())
    if (html) return { text: html.text, attachments }
    const other = parsed.find((part) => !part.attachment && part.text.trim())
    return { text: other?.text ?? '', attachments }
  }
  const decoded = decodeTransfer(rawBody, mainHeaders.get('content-transfer-encoding') ?? '').replace(/\r\n?/g, '\n').trim()
  if (content.type === 'text/html') return { text: htmlToText(decoded, { keepLinks: true }), attachments: [] }
  return { text: decoded, attachments: [] }
}

/** Convert an RFC822-ish raw email to bounded text with subject/from/date headers. */
export function emailToText(raw: string, options: EmailTextOptions = {}): string {
  if (typeof raw !== 'string' || raw.length > DEFAULT_MAX_INPUT || /\u0000/.test(raw)) invalid('Invalid email')
  if (options === null || typeof options !== 'object' || Array.isArray(options)) invalid('Invalid email options')
  for (const key of Object.keys(options)) if (!['maxChars', 'maxInputChars', 'includeHeaders'].includes(key)) invalid('Invalid email options')
  const maxChars = options.maxChars ?? DEFAULT_MAX_OUTPUT
  if (!Number.isSafeInteger(maxChars) || maxChars < 32 || maxChars > DEFAULT_MAX_OUTPUT) invalid('Invalid email limit')
  if (raw.length > (options.maxInputChars ?? DEFAULT_MAX_INPUT)) invalid('Email input is too large')
  const separator = /\r\n\r\n|\n\n/.exec(raw)
  const headerBlock = separator ? raw.slice(0, separator.index) : raw
  const rawBody = separator ? raw.slice(separator.index + separator[0].length) : ''
  const headers = parseHeaders(headerBlock)
  const { text, attachments } = extractBody(rawBody, headers)
  const lines: string[] = []
  if (options.includeHeaders !== false) {
    const subject = headers.get('subject')
    const from = headers.get('from')
    const date = headers.get('date')
    if (subject !== undefined) lines.push('Subject: ' + subject)
    if (from !== undefined) lines.push('From: ' + from)
    if (date !== undefined) lines.push('Date: ' + date)
    if (lines.length) lines.push('')
  }
  if (text.trim()) lines.push(text.trim())
  for (const attachment of attachments) lines.push('[attachment omitted: ' + attachment + ']')
  return truncate(lines.join('\n').trim(), maxChars)
}

function emailTextOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    for (const key of ['raw', 'email', 'text']) if (typeof record[key] === 'string') return record[key] as string
  }
  invalid('Invalid email input')
}

export interface EmailDocumentMeta {
  tenant?: string
  id?: string
  revision?: string
  readers?: readonly string[]
  [key: string]: unknown
}

/** Build a MarkdownDocument (or `{markdown}` fragment) from a raw email. */
export function emailDocument<T extends EmailDocumentMeta = EmailDocumentMeta>(
  input: string | ({ raw?: string; email?: string } & T),
  meta?: T & EmailTextOptions,
): { markdown: string } & T {
  const raw = emailTextOf(input)
  const merged = (typeof input === 'object' && input !== null ? { ...(input as T), ...(meta ?? {}) } : { ...(meta ?? {}) }) as T & EmailTextOptions
  const { maxChars, maxInputChars, includeHeaders, raw: _raw, email: _email, ...rest } = merged as T & EmailTextOptions & { raw?: unknown; email?: unknown }
  return { ...(rest as T), markdown: emailToText(raw, {
    ...(maxChars !== undefined && { maxChars }),
    ...(maxInputChars !== undefined && { maxInputChars }),
    ...(includeHeaders !== undefined && { includeHeaders }),
  }) }
}

export const emailToMarkdown = emailToText

/** Markdown storage whose upsert accepts `raw`/`email` and stores extracted text. */
export function emailKnowledge(docs: readonly (EmailDocumentMeta & { raw?: string; email?: string; markdown?: string })[] = []): MarkdownKnowledge {
  if (!Array.isArray(docs)) invalid('Invalid email knowledge documents')
  const base = markdownKnowledge()
  const upsert = (doc: unknown, expectedRevision?: string) => {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) invalid('Invalid email document')
    const record = { ...(doc as Record<string, unknown>) }
    const source = typeof record.raw === 'string' ? record.raw : typeof record.email === 'string' ? record.email : undefined
    if (source === undefined) {
      base.upsert(doc as MarkdownDocument, expectedRevision)
      return
    }
    if (record.markdown !== undefined) invalid('Provide raw/email or markdown, not both')
    delete record.raw
    delete record.email
    const text = emailToText(source)
    if (!text.trim()) invalid('Email document has no text')
    base.upsert({ ...record, markdown: text } as MarkdownDocument, expectedRevision)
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
