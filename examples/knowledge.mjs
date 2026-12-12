import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'

// Trusted ingestion code owns writes. Derive the tenant and readers from the host.
const knowledge = markdownKnowledge()
const doc = {
  tenant: 'school',
  id: 'handbook',
  revision: '2026-01',
  readers: ['student'],
  markdown: '# 课程手册\n## 实验报告\n本学期每周四交实验报告。\n\n迟交需申请延期。',
}
knowledge.upsert(doc)
const who = { tenant: 'school', user: 'student' }
console.log(await knowledge.search('实验报告每周四', who, 1))

// Replace just this document. Omitting readers on update preserves the original restriction.
knowledge.upsert(
  {
    tenant: doc.tenant,
    id: doc.id,
    revision: '2026-02',
    markdown: '# 课程手册\n## 实验报告\n改为每周五提交。',
  },
  doc.revision,
)
console.log(await knowledge.search('实验报告', who))
knowledge.remove(doc.tenant, doc.id, '2026-02')
