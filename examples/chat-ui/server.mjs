// Offline example only. No model credentials, external requests or real orders.
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import { createApp, createMemory, memoryCheckpointStore, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const order = {
  input: z.object({ id: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && who.user === 'lin' && id === 'A41',
}
const getOrder = tool({
  ...order, name: 'getOrder', description: '查询订单签收天数',
  output: z.object({ id: z.string(), elapsed: z.int(), period: z.int() }),
  async execute({ id }, { signal }) {
    await delay(1600, undefined, { signal }) // Make the stop control easy to try.
    return { id, elapsed: 3, period: 7 }
  },
})
const refund = tool({
  ...order, name: 'refund', description: '发起订单退款审批',
  output: z.object({ reference: z.string() }),
  approval: {
    required: true, message: '订单 A41 的退款申请需要主管审核。',
    reviewer: () => false, // This demo has neither a reviewer nor a payment endpoint.
  },
  execute() { throw Error('Demo only') },
  readReceipt: () => null,
})

const app = await createApp({
  tenant: 'shop',
  authenticate: token => token === 'offline-demo' ? { tenant: 'shop', user: 'lin' } : null,
  knowledge: [{ id: 'returns', revision: '7', markdown: '退货期限为签收后七天。' }],
  memory: createMemory(),
  retain: () => ({ user: '咨询过订单 A41 的退货期限' }),
  tools: [getOrder, refund],
  cards: {
    getOrder: { fields: ['id', 'elapsed', 'period'], authorize: order.authorize },
  },
  approvals: { name: 'orders', version: '1', store: memoryCheckpointStore() },
  model: {
    script({ messages }, index) {
      const prompt = JSON.stringify(messages)
      if (!index) return { tool: prompt.includes('申请退款') ? 'refund' : 'getOrder', args: { id: 'A41' } }
      const intro = prompt.includes('咨询过订单 A41') ? '接着上次的咨询，' : ''
      return JSON.stringify({ answer: intro + '订单 A41 已签收 3 天，距离 7 天退货期限还有 4 天。', citations: [1] })
    },
  },
})

const { outputFiles } = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['react.mjs', 'vue.mjs'], outdir: '.', write: false,
  bundle: true, format: 'esm', minify: true, target: 'es2022',
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
})
const assets = new Map(outputFiles.map(file => [file.path.slice(import.meta.dirname.length), file.contents]))

function page(name) {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH · ${name} 订单助手</title>
<style>
  body{margin:0;padding:0 12px;background:#f3f6f5;color:#254440;font:14px/1.55 system-ui,sans-serif}
  main{max-width:660px;margin:clamp(12px,5vh,48px) auto}
  nav,span{display:flex;align-items:center;gap:6px}
  nav{justify-content:space-between;margin:0 4px 14px}
  a{color:inherit;padding:5px 12px;border-radius:8px;text-decoration:none}
  a[aria-current]{background:#d7ece4;color:#005a4d;font-weight:600}
  #app{--dsh-chat-height:min(680px,calc(100dvh - 176px));box-shadow:0 15px 50px #2544400a;border-radius:20px}
  p{font-size:13px;color:#516865;text-align:center}
  [data-order]{width:min(100%,360px);margin:6px 0;padding:16px 18px;background:#f8fbfa;border:1px solid #cddeda;border-radius:14px}
  [data-order] header{display:flex;align-items:center;justify-content:space-between;gap:8px}
  [data-order] header small{color:#006958;background:#ddf3e9;padding:3px 10px;border-radius:20px}
  [data-order] b{color:#006958;font-size:28px;font-variant-numeric:tabular-nums}
  [data-days]{display:flex;gap:4px;margin:4px 0 12px}
  [data-days] i{height:6px;background:#118068;border-radius:3px;flex:1}
  [data-days] i[data-past]{background:#cddeda}
  [data-order] details{font-size:13px;color:#516865}
  [data-order] summary{cursor:pointer;color:#006958;padding:3px 0}
</style>
<main>
  <nav><strong>DSH · 离线示例</strong><span>
    <a href="/react" ${name === 'React' ? 'aria-current="page"' : ''}>React</a>
    <a href="/vue" ${name === 'Vue' ? 'aria-current="page"' : ''}>Vue</a>
  </span></nav>
  <div id="app"></div>
  <p>仅使用模拟订单和本地脚本。请勿输入个人信息。</p>
</main>
<script type="module" src="/${name.toLowerCase()}.js"></script></html>`
}

const server = createServer((req, res) => {
  if (req.url === '/v1/app') return app.handler(req, res)
  if (req.url === '/' || req.url === '/react' || req.url === '/vue') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(page(req.url === '/vue' ? 'Vue' : 'React'))
  } else if (req.url && assets.has(req.url)) {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
    res.end(assets.get(req.url))
  } else {
    res.writeHead(404).end()
  }
})
server.listen(Number(process.env.PORT ?? 4318), '127.0.0.1', () => {
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing loopback address')
  const base = 'http://127.0.0.1:' + address.port
  console.log('React ' + base + '/react\nVue   ' + base + '/vue')
})
