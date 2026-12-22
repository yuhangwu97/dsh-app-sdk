// Local, synthetic gateway for the TypeScript, Python and Go clients.
import { createServer } from 'node:http'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  tenant: 'shop',
  authenticate: token => token === 'demo' ? { tenant: 'shop', user: 'lin' } : null,
  publicText: true,
  model: { script: () => '签收后七天内可申请退货。' },
})
createServer(app.handler).listen(4319, '127.0.0.1', () => console.log('http://127.0.0.1:4319/v1/app'))
