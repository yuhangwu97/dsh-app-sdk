// Standalone contract demo with synthetic data. No API keys or external network calls.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createApp, createMemory, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const tenant = 'shop'
const session = 'local-session'
const question = '订单 A41 还能退货吗？'
const thread = 'after-sales'
const structured = process.argv.includes('--structured')
const browser = process.argv.includes('--browser')
if (structured && browser) throw Error('Choose --browser or --structured')
const getOrder = tool({
  name: 'getOrder',
  description: '查询本人订单已签收天数',
  input: z.object({ id: z.string() }),
  output: z.object({ elapsed: z.int().nonnegative() }),
  authorize: (who, { id }) => who.tenant === tenant && who.user === 'lin' && id === 'A41',
  execute: () => ({ elapsed: 3 }),
})

const app = createApp({
  tenant,
  instructions: '结合本人订单和政策回答，不能承诺实际退款。',
  authenticate: token => token === session ? { tenant, user: 'lin' } : null,
  knowledge: [{ id: 'returns', revision: '7', readers: ['lin'], markdown: '签收后七天内可申请退货。' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: input }), // Synthetic input only. Do not persist the order details.
  tools: [getOrder],
  requiredTools: ['getOrder'],
  model: { script: scripted(
    { tool: 'getOrder', args: { id: 'A41' } },
    JSON.stringify({
      answer: structured ? { eligible: true, daysLeft: 4 } : '可以申请退货，还剩 4 天。',
      citations: [1],
    }),
  ) },
})

if (structured) {
  const result = await app.generate({
    session, input: question, thread,
    output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
  })
  console.log(result.data, result.citations)
} else if (browser) {
  const server = createServer(app.handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback address')
    const baseURL = 'http://127.0.0.1:' + address.port
    const client = createClient({ mode: 'app', baseURL, token: () => session })
    for await (const event of client.stream(question, { thread })) {
      console.log(event)
      if (event.type === 'run.error') process.exitCode = 1
    }
  } finally {
    server.close()
  }
} else {
  console.log(await app.run(session, question, { thread }))
}
