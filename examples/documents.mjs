import { readFile } from 'node:fs/promises'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { importDocument } from '@yuhangwu97/dsh-app-sdk/knowledge'

// With no arguments, build a tiny Word file in memory for an offline demonstration.
async function sample() {
  const { strToU8, zipSync } = await import('fflate')
  const ns = 'http://schemas.openxmlformats.org'
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${ns}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${ns}/package/2006/relationships">
      <Relationship Id="main" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${ns}/wordprocessingml/2006/main">
      <w:body><w:p><w:r><w:t>每周五提交实验报告。</w:t></w:r></w:p></w:body>
    </w:document>`),
  })
}

const [path, query = '实验报告'] = process.argv.slice(2)
const knowledge = markdownKnowledge()
// Only the host chooses the trusted local path, tenant, document ID and readers.
await importDocument(knowledge, {
  tenant: 'school',
  id: 'handbook',
  readers: ['alice'],
  revision: 'r1',
  filename: path ?? 'handbook.docx',
  data: path ? await readFile(path) : await sample(),
})
console.log(await knowledge.search(query, { tenant: 'school', user: 'alice' }))
console.log(await knowledge.search(query, { tenant: 'school', user: 'bob' })) // []
