import { AppError } from '../contracts/errors.js'
import type { MarkdownDocument, Passage } from '../contracts/knowledge.js'

export interface Chunk extends Passage {
  terms: Set<string>
}

// Index overlapping Han pairs to find e.g. "退货期限" without requiring word separators.
// Also index individual characters for explicit one-character search terms.
export function keywords(text: string, indexing = false): Set<string> {
  const terms = new Set<string>()
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Script=Han}+/gu, ' $& ')
  for (const word of normalized.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(word)) {
      terms.add(word)
      continue
    }
    const chars = [...word]
    for (let i = 0; i < chars.length; i++) {
      if (indexing || chars.length === 1) terms.add(chars[i])
      if (i > 0) terms.add(chars[i - 1] + chars[i])
    }
  }
  return terms
}

// Preflight uses the same parser without allocating a second keyword index.
export function scanMarkdown(markdown: string, emit?: (text: string) => void) {
  let hasBody = false
  const headings: string[] = []
  let lines: string[] = []
  let fence = ''

  function flush() {
    const paragraph = lines.join('\n').trim()
    lines = []
    if (!paragraph) return
    hasBody = true
    if (!emit) return
    const title = headings.filter(Boolean).join(' / ')
    emit(title ? title + '\n' + paragraph : paragraph)
  }

  for (const line of markdown.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      lines.push(line)
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        fence = ''
        flush()
      }
      continue
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line)
    if (marker) {
      flush()
      fence = marker[1]
      lines.push(line)
    } else if (heading) {
      flush()
      headings.length = heading[1].length - 1
      headings.push(heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim())
    } else if (!line.trim()) flush()
    else lines.push(line)
  }
  flush()
  if (!hasBody) throw new AppError('INVALID_INPUT', 'Document has no body')
}

export function splitDocument({ markdown, id, revision }: MarkdownDocument): Chunk[] {
  const chunks: Chunk[] = []
  scanMarkdown(markdown, (text) => {
    chunks.push({
      id: id + '#p' + (chunks.length + 1),
      revision,
      text,
      terms: keywords(text, true),
    })
  })
  return chunks
}
