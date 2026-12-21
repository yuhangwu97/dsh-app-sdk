import assert from 'node:assert/strict'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

// Only the trusted host owns the session table and tenant configuration.
const sessions = new Map([['session1', { tenant: 'school', user: 'lin' }]])
const knowledge = markdownKnowledge()
knowledge.upsert({
  tenant: 'school',
  id: 'room',
  revision: '1',
  readers: ['lin'],
  markdown: 'Lab room A41',
})
knowledge.upsert({
  tenant: 'other',
  id: 'room',
  revision: '1',
  readers: ['lin'],
  markdown: 'Lab room B12',
})
const gateway = createTenantGateway({
  authenticate: (session) => sessions.get(session) ?? null,
  tenants: [
    {
      tenant: 'school',
      knowledge,
      maxConcurrent: 2,
      agent: { model: { script: scripted(JSON.stringify({ answer: 'A41', citations: [1] })) } },
    },
  ],
})
const rows = await gateway.search('session1', 'lab room')
assert.deepEqual(
  rows.map((row) => row.text),
  ['Lab room A41'],
)
console.log(await gateway.ask('session1', 'lab room', 'Which room?'))
sessions.delete('session1')
await assert.rejects(gateway.search('session1', 'room'), { code: 'DENIED' })
