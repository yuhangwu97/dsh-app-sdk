import { readFile } from 'node:fs/promises'
import { createTenantGateway, markdownKnowledge, syncKnowledge } from '@yuhangwu97/dsh-app-sdk'

// Replace this sample with a session from the host application.
const principal = { tenant: 'demo', user: 'staff' }
const session = Symbol()
const source = process.env.HANDBOOK
const markdown = source
  ? await readFile(source, 'utf8')
  : '# Employee handbook 员工手册\n差旅报销请在返程后 30 天内提交发票。\n\n休假申请请先与主管确认。'
const query = process.argv[2] || '差旅报销'
const knowledge = markdownKnowledge()
await syncKnowledge(knowledge, {
  tenant: principal.tenant,
  source: 'intranet',
  changes: [{ op: 'upsert', id: 'handbook', readers: [principal.user], markdown }],
})
const [hit] = await knowledge.search(query, principal, 1)
if (!hit) throw Error('No visible matching passage')
const live = process.env.USE_DEEPSEEK === '1'
if (live && !process.env.DEEPSEEK_API_KEY)
  throw Error('Set DEEPSEEK_API_KEY to enable online answers')
// Offline mode quotes the first matching passage. Only explicit online mode forwards data.
const model = live
  ? { apiKey: process.env.DEEPSEEK_API_KEY }
  : { script: () => JSON.stringify({ answer: hit.text, citations: [1] }) }
const gateway = createTenantGateway({
  authenticate: (key) => (key === session ? principal : null),
  tenants: [
    { tenant: principal.tenant, knowledge, agent: { model, maxTokens: 512, maxModelCalls: 2 } },
  ],
})
const result = await gateway.ask(session, query, process.argv[3] || query)
console.log(JSON.stringify({ mode: live ? 'deepseek' : 'extract', ...result }))
