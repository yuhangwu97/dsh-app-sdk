// Offline. Review the installed plugin and its dependencies before opting in.
import { createApp, loadExtensions, mcpTool, z } from '@yuhangwu97/dsh-app-sdk/app'

if (!process.argv.includes('--trust')) throw Error('Review examples/plugins.json and the calculator before --trust')
const extensions = await loadExtensions({
  skills: [new URL('./skills/returns/SKILL.md', import.meta.url)],
  manifests: [{
    file: new URL('./plugins.json', import.meta.url),
    trust: true,
    allow: { 'dsh-plugin-calculator@0.2.1': [
      'basic_arithmetic', 'scientific_calculation', 'unit_conversion', 'evaluate_expression',
    ] },
  }],
  tools: [mcpTool({
    name: 'lookup_order', remoteName: 'order.lookup', description: '查询签收天数',
    input: z.object({ id: z.string() }), output: z.object({ daysSinceDelivery: z.int() }),
    authorize: (who, args) => who.user === 'lin' && args.id === 'A41',
    client: { async callTool() { return { structuredContent: { daysSinceDelivery: 3 } } } },
  })],
})
const app = await createApp({
  tenant: 'shop', ...extensions, requiredTools: ['lookup_order'],
  authenticate: token => token === 'demo' ? { tenant: 'shop', user: 'lin' } : null,
  knowledge: [{ id: 'returns', revision: '7', readers: ['lin'], markdown: '签收后七天内可申请退货。' }],
  model: { script: (_, i) => [
    { tool: 'lookup_order', args: { id: 'A41' } },
    { tool: 'evaluate_expression', args: { expression: '7-3' } },
    JSON.stringify({ answer: '还剩 4 天。', citations: [1] }),
  ][i] },
})
console.log(await app.run('demo', '订单 A41 还能退货吗？', { query: '退货' }))
