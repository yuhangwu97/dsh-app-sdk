import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const index = markdownKnowledge()
const source = { tenant: 'school', source: 'course-wiki' }
const manual = { op: 'upsert', id: 'manual', markdown: '实验报告每周五提交。', readers: ['alice'] }
const changes = [manual, { op: 'upsert', id: 'calendar', markdown: '开放日为周四。' }]

const preview = await syncKnowledge(index, { ...source, changes, dryRun: true })
console.log(preview.results)

const first = await syncKnowledge(index, { ...source, changes })
// Keep these revisions in the host's source manifest for future updates and deletions.
const [previous, calendar] = first.results
const second = await syncKnowledge(index, {
  ...source,
  changes: [
    { ...manual, markdown: '实验报告改为每周三提交。', expectedRevision: previous.revision },
    changes[1],
  ],
})
console.log(second.results.map(({ id, status }) => ({ id, status })))
console.log((await index.search('实验报告', { tenant: 'school', user: 'alice' }))[0].text)
console.log(await index.search('实验报告', { tenant: 'school', user: 'bob' })) // []

const removed = await syncKnowledge(index, {
  ...source,
  changes: [{ op: 'remove', id: 'calendar', expectedRevision: calendar.revision }],
})
console.log(removed.results)
