import { createApp, z } from '@yuhangwu97/dsh-app-sdk/app'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

// Replace the fixtures with your session and order service. Keep the decision in host code.
const customer = { tenant: 'shop', user: 'lin' }
const orders = [
  { id: 'A41', owner: 'lin', elapsed: 3 },
  { id: 'B12', owner: 'lin', elapsed: 9 },
]
const order = orders.find((row) => row.id === (process.argv[2] || 'A41'))
if (!order || order.owner !== customer.user) throw Error('Order unavailable')
const remaining = Math.max(0, 7 - order.elapsed)
const lookup = {
  name: 'return_window',
  description: 'Find the remaining return window for an order.',
  output: z.object({ days: z.int().nonnegative() }),
  authorize: (who, id) => who.tenant === 'shop' && who.user === order.owner && id === order.id,
  read: () => ({ days: remaining }),
}
const live = process.env.USE_DEEPSEEK === '1'
const model = live
  ? { apiKey: process.env.DEEPSEEK_API_KEY }
  : {
      script: scripted(
        { tool: lookup.name, args: { id: order.id } },
        remaining
          ? '还可在 ' + remaining + ' 天内申请退货。'
          : '退货期已过，请联系客服核对特殊情况。',
      ),
    }
const app = await createApp({
  mode: 'lookup',
  tenant: customer.tenant,
  authenticate: (session) => session === 'shop-demo' ? customer : null,
  model,
  lookup,
  maxModelCalls: 3,
  maxTokens: 512,
})
const result = await app.run(
  'shop-demo',
  '请用工具查询订单 ' + order.id + ' 的退货剩余天数，起草客服回复。',
)
console.log(
  JSON.stringify({
    order: order.id,
    eligible: remaining > 0,
    remaining,
    draft: result.text,
    receipts: result.receipts,
  }),
)
