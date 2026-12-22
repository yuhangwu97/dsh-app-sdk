import { readFile } from 'node:fs/promises'
import { createApp, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk/app'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

// Replace this sample with a session from the host application.
const principal = { tenant: 'demo', user: 'staff' }
const session = 'handbook-demo'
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
const live = process.env.USE_DEEPSEEK === '1'
if (live && !process.env.DEEPSEEK_API_KEY)
  throw Error('Set DEEPSEEK_API_KEY to enable online answers')
// Offline mode quotes the first matching passage. Only explicit online mode forwards data.
async function offlineQuote() {
  const [hit] = await knowledge.search(query, principal, 1)
  if (!hit) throw Error('No visible matching passage')
  return { script: () => JSON.stringify({ answer: hit.text, citations: [1] }) }
}
const app = await createApp({
  mode: 'ask',
  tenant: principal.tenant,
  authenticate: (key) => (key === session ? principal : null),
  knowledge,
  model: live ? { apiKey: process.env.DEEPSEEK_API_KEY } : await offlineQuote(),
  maxTokens: 512,
  maxModelCalls: 2,
})
const { text, citations } = await app.run(session, process.argv[3] || query, { query })
console.log(JSON.stringify({ mode: live ? 'deepseek' : 'extract', answer: text, citations }))
