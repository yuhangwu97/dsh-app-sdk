import { createAgent, tool, z, textKnowledge, workflow, AppError } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
import { calculator, clock } from './plugins.mjs'

const who = { tenant: 'shop', user: 'lin' }
const order = { id: 'A41', owner: 'lin', daysSinceDelivery: 3 }
const policy = { id: 'returns', revision: 'v1', windowDays: 7 }
const kb = textKnowledge([
  { tenant: 'shop', id: policy.id, revision: policy.revision, text: '普通商品退货期限为签收后 7 天。' },
  { tenant: 'other', id: 'private', revision: 'v2', text: '另一商家的退货规则。' },
])

const lookup = tool({
  name: 'lookup_order',
  description: '查询当前客户的订单，返回签收后经过的天数。',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ daysSinceDelivery: z.number().int().nonnegative() }),
  authorize: (p, args) => p.tenant === 'shop' && p.user === order.owner && args.id === order.id,
  execute: () => order, // Zod strips the private fields before returning data to DSH.
})
const agent = createAgent({
  plugins: [calculator, clock],
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: {
    script: scripted(
      { tool: 'lookup_order', args: { id: order.id } },
      { tool: 'evaluate_expression', args: { expression: '7-3' } },
      '该订单仍在退货期内。',
    ),
  },
})
console.log('本地模拟模型 · DSH 自检', await agent.ready())

const check = workflow()
  .step(async (id, { principal }) => {
    const [doc] = await kb.search('退货', principal)
    if (doc?.id !== policy.id || doc.revision !== policy.revision)
      throw new AppError('INSUFFICIENT_EVIDENCE')
    if (id !== order.id) throw new AppError('DENIED')
    return { id, doc }
  })
  .step(async ({ id, doc }, { principal, signal }) => {
    const result = await agent.run(
      '查询订单 ' + id + ' 并计算剩余天数。依据 ' + doc.text,
      principal,
      signal,
    )
    // This fixture has a single immutable order. The host decides, the model drafts.
    return {
      eligible: order.daysSinceDelivery <= policy.windowDays,
      draft: result.text,
      source: doc.id + '@' + doc.revision,
      receipts: result.receipts,
    }
  })
console.log('售后资格查询', await check.run(order.id, who))
