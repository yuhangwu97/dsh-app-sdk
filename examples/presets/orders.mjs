import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'knowledge',
  tenant: 'shop',
  authenticate: token => token === 'demo' ? { tenant: 'shop', user: 'lin' } : null,
  knowledge: { directory: new URL('./knowledge/', import.meta.url), readers: ['lin'] },
  model: { script: () => JSON.stringify({ answer: '签收后七天内可申请退货。', citations: [1] }) },
})

console.log(await app.run('demo', '签收后几天可以申请退货？'))
