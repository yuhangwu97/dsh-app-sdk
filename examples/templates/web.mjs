// Local-only demo. The fixture cannot access production credentials, data or tools.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createApp, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk/app'

const tenant = 'school'
const policy = '退课申请须在开课前两个工作日提交。'
const knowledge = markdownKnowledge()
knowledge.upsert({ tenant, id: 'courses', revision: '1', readers: ['student'], markdown: policy })
const app = await createApp({
  mode: 'ask', tenant, knowledge,
  authenticate: session => session === 'local-demo' ? { tenant, user: 'student' } : null,
  model: { script: () => JSON.stringify({ answer: policy, citations: [1] }) },
})

// Serve only the browser client and its explicit, browser-safe module graph.
const html = await readFile(new URL('web.html', import.meta.url))
const entry = new URL(import.meta.resolve('@yuhangwu97/dsh-app-sdk/client'))
const client = await readFile(entry, 'utf8')
const modules = new Map([['/client.js', client]])
// Published single-file clients have no sibling imports.
const siblings = ['app-events', 'chat-client', 'react', 'vue', 'chat', 'chat-view', 'task-client']
for (const name of siblings) {
  const file = name + '.js'
  if ([...modules.values()].some(source => source.includes('./' + file)))
    modules.set('/' + file, await readFile(new URL(file, entry), 'utf8'))
}
const server = createServer((req, res) => {
  const host = '127.0.0.1:' + server.address().port
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
    return res.writeHead(403).end()
  if (req.method === 'GET' && req.url === '/')
    return res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }).end(html)
  if (req.method === 'GET' && modules.has(req.url))
    return res.writeHead(200, { 'Content-Type': 'text/javascript;charset=utf-8' }).end(modules.get(req.url))
  return app.handler(req, res)
})
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
