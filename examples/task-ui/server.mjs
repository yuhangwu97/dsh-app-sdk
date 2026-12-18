// Offline fixture. Only the page reloads. Use durable storage and fresh sessions in production.
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { createAppTasks, memoryCheckpointStore, resolvePreset } from '@yuhangwu97/dsh-app-sdk/app'

const receipts = new Map()
const policy = { id: 'policy', revision: '1', text: '订单 A41 适用七天退货政策。' }
const visible = who => who.tenant === 'shop' && who.user === 'lin'
const config = await resolvePreset({
  preset: 'knowledge', tenant: 'shop',
  authenticate: token => token === 'demo' ? { tenant: 'shop', user: 'lin' } : null,
  knowledge: {
    async search(_query, who) {
      await delay(8000)
      return visible(who) ? [policy] : []
    },
    async reload(ids, who) {
      return visible(who) && ids.includes(policy.id) ? [policy] : []
    },
  },
  model: { script: () => JSON.stringify({ answer: '订单 A41 可在签收后七天内申请退货。', citations: [1] }) },
})
const tasks = createAppTasks(config, {
  name: 'orders', version: '1', store: memoryCheckpointStore(),
  scheduler: {
    session: ({ owner }) => owner.user === 'lin' ? 'demo' : '',
    deliver({ deliveryId }, outcome) {
      if (outcome.status === 'completed' && !receipts.has(deliveryId))
        receipts.set(deliveryId, { text: outcome.text })
    },
    reconcile: ({ deliveryId }) => receipts.has(deliveryId) ? { status: 'completed' } : null,
  },
  readResult: ({ owner, deliveryId }) => owner.user === 'lin' ? receipts.get(deliveryId) ?? null : null,
})
const html = await readFile(new URL('index.html', import.meta.url))
const bundle = await build({
  absWorkingDir: import.meta.dirname, entryPoints: ['page.mjs'], bundle: true, write: false,
  format: 'esm', target: 'es2022', minify: true, define: { 'process.env.NODE_ENV': '"production"' },
})
const server = createServer((req, res) => {
  const host = '127.0.0.1:' + server.address().port
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
    return res.writeHead(403).end()
  if (req.method === 'GET' && req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }).end(html)
  if (req.method === 'GET' && req.url === '/page.js')
    return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
  return tasks.handler(req, res)
})
server.listen(Number(process.env.PORT ?? 4320), '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port)
})
