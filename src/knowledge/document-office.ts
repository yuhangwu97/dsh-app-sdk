import { unzipSync, type Unzipped } from 'fflate'
import { SaxesParser, type SaxesTagNS } from 'saxes'

type Append = (body: string, title?: string) => void
type Attributes = Record<string, string>

function malformed(): never {
  throw new Error('Unsupported Open XML structure')
}

// Only selected in-memory parts are decoded. A relationship never becomes a file or network request.
function xml(
  bytes: Uint8Array,
  root: string,
  open: (name: string, attrs: Attributes) => void,
  close?: (name: string) => void,
  text?: (value: string) => void,
) {
  if (!bytes) malformed()
  const parser = new SaxesParser({ xmlns: true })
  let depth = 0
  let namespace: string
  parser.on('doctype', malformed)
  parser.on('opentag', (tag: SaxesTagNS) => {
    if (++depth > 128) malformed()
    if (depth === 1) {
      if (tag.local !== root) malformed()
      namespace = tag.uri
    }
    if (tag.uri !== namespace) return
    const attributes: Attributes = Object.create(null)
    for (const attr of Object.values(tag.attributes)) attributes[attr.local] = attr.value
    open(tag.local, attributes)
  })
  parser.on('closetag', (tag) => {
    if (tag.uri === namespace) close?.(tag.local)
    depth--
  })
  if (text) {
    parser.on('text', text)
    parser.on('cdata', text)
  }
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
}

function word(bytes: Uint8Array, append: Append, tables: boolean) {
  const rows: string[][] = []
  function write(text: string) {
    const row = rows.at(-1)
    if (!row?.length) return append(text)
    row[row.length - 1] += ' ' + text
  }
  let body = false
  let reading = false
  let paragraph = ''
  xml(
    bytes,
    'document',
    (name) => {
      if (name === 'body') body = true
      if (!body) return
      if (tables && name === 'tr') rows.push([])
      if (tables && name === 'tc') {
        const row = rows.at(-1)
        if (!row || row.length >= 512) malformed()
        row.push('')
      }
      if (name === 't') reading = true
      if (name === 'tab') paragraph += '\t'
      if (name === 'br' || name === 'cr') paragraph += '\n'
    },
    (name) => {
      if (name === 't') reading = false
      if (name === 'body') body = false
      if (name === 'p' && body) {
        write(paragraph)
        paragraph = ''
      }
      if (tables && body && name === 'tr') {
        const row = rows.pop()
        if (row?.some((cell) => cell.trim())) {
          const cells = row.map((cell) => cell.trim().replace(/\s+/g, ' ').replaceAll('|', '\\|'))
          write('| ' + cells.join(' | ') + ' |')
        }
      }
    },
    (text) => {
      if (reading) paragraph += text
    },
  )
}

function sharedStrings(bytes: Uint8Array | undefined) {
  const strings: string[] = []
  if (!bytes) return strings
  let reading = false
  let value = ''
  xml(
    bytes,
    'sst',
    (name) => {
      if (name === 't') reading = true
      if (name === 'si') value = ''
    },
    (name) => {
      if (name === 't') reading = false
      if (name === 'si') strings.push(value.replace(/\s+/g, ' ').trim())
    },
    (text) => {
      if (reading) value += text
    },
  )
  return strings
}

function cellText(type: string, value: string, strings: string[]): string {
  switch (type) {
    case 's':
      if (!/^\d+$/.test(value)) malformed()
      return strings[Number(value)] ?? malformed()
    case 'b':
      if (value !== '0' && value !== '1') malformed()
      return value === '1' ? 'TRUE' : 'FALSE'
    case 'inlineStr':
    case 'd':
    case 'n':
      return value
    default:
      return ''
  }
}

function spreadsheet(files: Unzipped, append: Append, maxText: number) {
  const paths = new Map<string, string>()
  xml(files['xl/_rels/workbook.xml.rels'], 'Relationships', (name, a) => {
    if (name !== 'Relationship' || !a.Type?.endsWith('/worksheet')) return
    if (a.TargetMode && a.TargetMode !== 'Internal') return
    const path = a.Target?.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target
    if (!worksheet.test(path) || paths.has(a.Id)) malformed()
    paths.set(a.Id, path)
  })
  const strings = sharedStrings(files['xl/sharedStrings.xml'])
  let count = 0
  let cells = 0
  xml(files['xl/workbook.xml'], 'workbook', (tag, sheet) => {
    if (tag !== 'sheet' || (sheet.state && sheet.state !== 'visible')) return
    if (++count > 32 || !sheet.name?.trim()) malformed()
    const path = paths.get(sheet.id)
    if (!path) malformed()
    let columns: string[] = []
    let rowSize = 0
    let rowNumber = 0
    let row = ''
    let cell = ''
    let value = ''
    let type = ''
    let reading = false
    let formula = false
    xml(
      files[path],
      'worksheet',
      (name, a) => {
        if (name === 'row') {
          columns = []
          rowSize = 0
          rowNumber++
          row = /^(1|true)$/.test(a.hidden) ? '' : a.r || String(rowNumber)
        }
        if (!row) return
        if (name === 'c') {
          if (++cells > 100_000) malformed()
          cell = a.r || ''
          value = ''
          type = a.t || 'n'
          formula = false
        }
        if (name === 'f') formula = true
        if (name === 'v' || (name === 't' && type === 'inlineStr')) reading = true
      },
      (name) => {
        if (!row) return
        if (name === 'v' || name === 't') reading = false
        if (name === 'c' && !formula && value.trim()) {
          // Many references to one shared string can expand far beyond the ZIP size.
          const raw = cellText(type, value, strings)
          rowSize += raw.length + cell.length
          if (rowSize > maxText) malformed()
          const text = type === 's' ? raw : raw.replace(/\s+/g, ' ').trim()
          if (text) columns.push(cell ? cell + '=' + text : text)
        }
        if (name === 'row') {
          if (columns.length) append('Row ' + row + ' · ' + columns.join(' | '), sheet.name)
          row = ''
        }
      },
      (text) => {
        if (reading) value += text
      },
    )
  })
}

const worksheet = /^xl\/worksheets\/[A-Za-z0-9_-]+\.xml$/

export function officeText(
  data: Uint8Array, format: 'docx' | 'xlsx', append: Append, maxText: number, tables = false,
) {
  const main = format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml'
  const selected = new Set(['[Content_Types].xml', main])
  if (format === 'xlsx') {
    selected.add('xl/sharedStrings.xml')
    selected.add('xl/_rels/workbook.xml.rels')
  }
  const seen = new Set<string>()
  let expanded = 0
  const files = unzipSync(data, {
    filter({ name, size, originalSize, compression }) {
      if (seen.has(name) || seen.size >= 2_048 || /(^|\/)vbaProject\.bin$/i.test(name)) malformed()
      seen.add(name)
      if (!selected.has(name) && !(format === 'xlsx' && worksheet.test(name))) return false
      if (!compression && size !== originalSize) malformed()
      expanded += originalSize
      if (expanded > 24 * 1024 ** 2) malformed()
      return true
    },
  })
  let found = false
  xml(files['[Content_Types].xml'], 'Types', (name, attrs) => {
    if (name === 'Override' && attrs.PartName === '/' + main) {
      const kind = format === 'docx' ? 'wordprocessingml.document' : 'spreadsheetml.sheet'
      if (attrs.ContentType !== 'application/vnd.openxmlformats-officedocument.' + kind + '.main+xml')
        malformed()
      found = true
    }
  })
  if (!found) malformed()
  if (format === 'docx') word(files[main], append, tables)
  else spreadsheet(files, append, maxText)
}
