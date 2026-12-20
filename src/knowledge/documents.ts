import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { documentSchema, type MarkdownDocument } from '../contracts/knowledge.js'

export interface DocumentSource {
  /** Used only to identify the format. No file path or URL is opened. */
  filename: string
  data: Uint8Array
}

export type DocumentInput = DocumentSource & Omit<MarkdownDocument, 'markdown'>

const source = z.strictObject({
  filename: z.string().regex(/\.(pdf|docx|xlsx)$/i),
  data: z.instanceof(Uint8Array).refine((bytes) => bytes.length > 0 && bytes.length <= 10 * 1024 ** 2),
})
const input = documentSchema.omit({ markdown: true }).extend(source.shape)
const maxText = 200_000

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Unsupported, empty, malformed or oversized document')
}

async function pdfText(data: Uint8Array, append: (body: string, title: string) => void) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs').catch(() => {
    throw new AppError('NOT_CONFIGURED', 'Install pdfjs-dist and its platform dependencies')
  })
  const root = new URL('../../', import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs'))
  const task = getDocument({
    data,
    cMapUrl: fileURLToPath(new URL('cmaps/', root)),
    standardFontDataUrl: fileURLToPath(new URL('standard_fonts/', root)),
    useWorkerFetch: false,
    useWasm: false,
    disableFontFace: true,
    stopAtErrors: true,
    verbosity: 0,
  })
  try {
    const pdf = await task.promise
    if (pdf.numPages > 200) invalid()
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      let body = ''
      try {
        const reader = page.streamTextContent().getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          for (const item of value.items) {
            if (typeof item.str !== 'string') continue
            body += item.str + (item.hasEOL ? '\n' : '')
            if (body.length > maxText) {
              await reader.cancel()
              invalid()
            }
          }
        }
      } finally {
        page.cleanup()
      }
      append(body, 'Page ' + n)
    }
  } finally {
    await task.destroy()
  }
}

/** Extract text from a trusted document. This is neither a sandbox nor an HTML sanitizer. */
export async function documentToMarkdown(file: DocumentSource): Promise<string> {
  return extractDocumentText(file, false)
}

/** Internal variant for interface documents. Keep code fences and Word parameter rows intact. */
export async function extractDocumentText(file: DocumentSource, connector: boolean): Promise<string> {
  const parsed = source.safeParse(file)
  if (!parsed.success) invalid()
  const filename = parsed.data.filename.toLowerCase()
  // PDF.js may transfer the backing buffer. Snapshot all bytes before any async work.
  const data = new Uint8Array(parsed.data.data)
  const parts: string[] = []
  const separator = connector ? '\n' : '\n\n'
  let length = 0
  let heading = ''
  function append(text: string, section = '') {
    // A literal heading or fence in the source must stay part of the searchable body.
    if (text.length > maxText) invalid()
    const body = connector ? text.replace(/\r\n?/g, '\n').trimEnd() : text
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
      .replace(/^[#`~]/gm, '\\$&')
    if (!body) return
    const title = connector ? '' : section.replace(/\s+/g, ' ').trim()
    const prefix = title && title !== heading ? '# ' + title + '\n' : ''
    heading = title
    length += prefix.length + body.length + (parts.length ? separator.length : 0)
    if (length > maxText || parts.length >= 5_000 || body.includes('\0')) invalid()
    parts.push(prefix + body)
  }

  try {
    if (filename.endsWith('.pdf')) {
      if (String.fromCharCode(...data.subarray(0, 5)) !== '%PDF-') invalid()
      await pdfText(data, append)
    } else {
      if (data[0] !== 0x50 || data[1] !== 0x4b || data[2] !== 3 || data[3] !== 4) invalid()
      const { officeText } = await import('./document-office.js').catch(() => {
        throw new AppError('NOT_CONFIGURED', 'Install fflate and saxes')
      })
      officeText(data, filename.endsWith('.docx') ? 'docx' : 'xlsx', append, maxText, connector)
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid()
  }
  if (!parts.length) invalid()
  return parts.join(separator)
}

/** Write only after successful extraction. The store owns tenant, revision and ACL enforcement. */
export async function importDocument(
  knowledge: { upsert(doc: MarkdownDocument, expectedRevision?: string): void | Promise<void> },
  file: DocumentInput,
  expectedRevision?: string,
): Promise<void> {
  const parsed = input.safeParse(file)
  if (!parsed.success) invalid()
  const { filename, data, ...metadata } = parsed.data
  const markdown = await documentToMarkdown({ filename, data })
  await knowledge.upsert({ ...metadata, markdown }, expectedRevision)
}
