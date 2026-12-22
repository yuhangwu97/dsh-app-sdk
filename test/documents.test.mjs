import test from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { documentToMarkdown, importDocument } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { docx, xlsx } from './fixtures/office.mjs'

const invalid = { code: 'INVALID_INPUT' }
const record = { tenant: 'school', id: 'schedule', revision: 'r1' }
const alice = { tenant: 'school', user: 'alice' }

// ASCII-only PDF with a cross-reference table. Each string generates one page.
function pdf(...pages) {
  const kids = pages.map((_, i) => 4 + 2 * i + ' 0 R').join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const text of pages) {
    const stream = `BT /F1 12 Tf 30 50 Td (${text}) Tj ET\n`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800]
          /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    )
  }
  let contents = '%PDF-1.4\n'
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const [i, value] of objects.entries()) {
    xref += String(contents.length).padStart(10, '0') + ' 00000 n \n'
    contents += `${i + 1} 0 obj\n${value}\nendobj\n`
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${contents.length}\n%%EOF\n`
  return Buffer.from(contents + xref + trailer, 'ascii')
}

function edit(data, path, transform) {
  const entries = unzipSync(data)
  entries[path] = strToU8(transform(strFromU8(entries[path])))
  return zipSync(entries)
}

test('PDF pages become searchable passages, without consuming the caller’s bytes', async () => {
  const data = pdf('Enrollment', '', 'Friday report')
  const copy = Buffer.from(data)
  const source = { filename: 'handbook.PDF', data }
  assert.equal(await documentToMarkdown(source), '# Page 1\nEnrollment\n\n# Page 3\nFriday report')
  assert.deepEqual(data, copy)
  const kb = markdownKnowledge()
  await importDocument(kb, { ...record, ...source })
  assert.deepEqual(await kb.search('report', alice), [
    { id: 'schedule#p2', text: 'Page 3\nFriday report', revision: 'r1' },
  ])
})

test('DOCX keeps Unicode and literal text, including Markdown controls and XML escapes', async () => {
  const source = { filename: 'schedule.docx', data: docx('# 课程表\n\n周五交报告 <A&B>') }
  assert.equal(await documentToMarkdown(source), '\\# 课程表\n\n周五交报告 <A&B>')
  const kb = markdownKnowledge()
  const readers = ['alice']
  const pending = importDocument(kb, { ...record, ...source, readers })
  readers.push('bob')
  source.data.fill(0)
  await pending
  assert.equal((await kb.search('课程表', alice)).length, 1)
  assert.deepEqual(await kb.search('课程表', { ...alice, user: 'bob' }), [])
  assert.deepEqual(await kb.search('课程表', { ...alice, tenant: 'other' }), [])
})

test('XLSX uses workbook relationships, skips hidden rows and sheets, formulas and cached values', async () => {
  const source = { filename: 'schedule.xlsx', data: xlsx() }
  assert.equal(
    await documentToMarkdown(source),
    '# 课程表\nRow 1 · A1=实验报告 | C1=周五 | D1=7 | E1=TRUE\n\nRow 3 · A3=FALSE',
  )
  const kb = markdownKnowledge()
  kb.upsert({ ...record, readers: ['alice'], markdown: '旧通知' })
  const revision = { ...record, ...source, revision: 'r2' }
  await assert.rejects(importDocument(kb, revision, 'stale'), invalid)
  assert.equal((await kb.search('旧通知', alice))[0].revision, 'r1')
  await importDocument(kb, revision, 'r1')
  assert.deepEqual(await kb.search('旧通知', alice), [])
  assert.deepEqual(await kb.search('实验报告', { ...alice, user: 'bob' }), [])
  assert.equal((await kb.search('实验报告', alice))[0].revision, 'r2')
})

test('unreadable, unsupported and over-limit inputs never reach upsert', async () => {
  let calls = 0
  const kb = {
    upsert() {
      calls++
    },
  }
  for (const [filename, data] of [
    ['movie.pdf', new Uint8Array()],
    ['bad.pdf', Buffer.from('%PDF-1.7\nbroken')],
    ['empty.pdf', pdf('')],
    ['long.pdf', pdf(...Array(201).fill('long'))],
    ['a.xls', xlsx()],
    ['a.docx', xlsx()],
    ['a.xlsx', docx('wrong')],
    ['empty.docx', docx(' \n ')],
    ['zip.docx', Buffer.from('not a zip')],
    ['oversize.pdf', new Uint8Array(10 * 1024 ** 2 + 1)],
    ['oversize.docx', docx('a'.repeat(200_001))],
  ]) {
    await assert.rejects(importDocument(kb, { ...record, filename, data }), invalid, filename)
  }
  const source = { ...record, filename: 'a.docx', data: docx('body') }
  await assert.rejects(importDocument(kb, { ...source, reader: ['alice'] }), invalid)
  assert.equal(calls, 0)
})

test('rejects DTD, macro payloads and external worksheet references without fetching', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected fetch')
  })
  const dtd = edit(docx('safe'), 'word/document.xml', (xml) => '<!DOCTYPE doc>' + xml)
  const macro = zipSync({ ...unzipSync(docx('safe')), 'word/vbaProject.bin': strToU8('ignored') })
  const external = edit(xlsx(), 'xl/_rels/workbook.xml.rels', (xml) =>
    xml.replace(
      'Target="/xl/worksheets/sheet2.xml"',
      'TargetMode="External" Target="https://example.invalid/a.xml"',
    ),
  )
  for (const data of [dtd, macro]) {
    await assert.rejects(documentToMarkdown({ filename: 'a.docx', data }), invalid)
  }
  await assert.rejects(documentToMarkdown({ filename: 'a.xlsx', data: external }), invalid)
  assert.equal(fetch.mock.callCount(), 0)
})

test('awaits asynchronous stores and forwards write failures without retrying', async () => {
  const source = { ...record, filename: 'a.docx', data: docx('body'), readers: [] }
  const writes = []
  const kb = {
    async upsert(doc, expected) {
      await Promise.resolve()
      writes.push([doc, expected])
      throw new Error('write denied')
    },
  }
  await assert.rejects(importDocument(kb, source, 'r0'), /write denied/)
  assert.deepEqual(writes, [[{ ...record, markdown: 'body', readers: [] }, 'r0']])
})
