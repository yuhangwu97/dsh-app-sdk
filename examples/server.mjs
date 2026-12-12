import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  createHttpHandler,
  createTenantGateway,
  loadPlugins,
  markdownKnowledge,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'

// Public demo credentials and synthetic data. Never reuse them in a deployed service.
export async function startDemoServer({ port = 0, plugins = false } = {}) {
  const principal = { tenant: 'shop', user: 'lin' }
  const order = { id: 'A41', daysSinceDelivery: 3 }
  const knowledge = markdownKnowledge()
  knowledge.upsert({
    tenant: 'shop',
    id: 'returns',
    revision: '1',
    readers: ['lin'],
    markdown: '# Returns 退货\nReturns are accepted within 7 days of delivery. 签收后 7 天内可以退货。',
  })
  const lookup = tool({
    name: 'lookup_order',
    description: 'Read delivery information for the authenticated customer.',
    input: z.object({ id: z.string() }),
    output: z.object({ daysSinceDelivery: z.int().nonnegative() }),
    authorize: (who, { id }) =>
      who.tenant === principal.tenant && who.user === principal.user && id === order.id,
    execute: () => order,
  })
  const installed = plugins ? await loadPlugins(new URL('./plugins.json', import.meta.url)) : []
  // Simulate only the model. DSH executes the actual host tool and optional calculator.
  function script(request, step) {
    const messages = JSON.stringify(request.messages)
    if (messages.includes('Answer only from the supplied passages.'))
      return JSON.stringify({
        answer: 'Returns are accepted within 7 days of delivery.',
        citations: [1],
      })
    if (!messages.includes(order.id)) return 'Try asking about order A41.'
    if (step === 0) return { tool: lookup.name, args: { id: order.id } }
    if (!messages.includes('daysSinceDelivery')) throw Error('Missing order result')
    if (!plugins) return 'Order A41 was delivered 3 days ago.'
    if (step === 1) return { tool: 'evaluate_expression', args: { expression: '7-3' } }
    if (!messages.includes('7-3 = 4')) throw Error('Missing calculator result')
    return 'Order A41 has 4 days left in its return window.'
  }
  const gateway = createTenantGateway({
    authenticate: (token) => (token === 'demo-session' ? principal : null),
    tenants: [
      {
        tenant: principal.tenant,
        knowledge,
        agent: { tools: [lookup], plugins: installed, model: { script } },
      },
    ],
  })
  const server = createServer(createHttpHandler(gateway))
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}

if (import.meta.main) {
  const server = await startDemoServer({
    port: Number(process.env.PORT ?? 8787),
    plugins: process.argv.includes('--plugins'),
  })
  console.log('Offline demo at http://127.0.0.1:' + server.address().port)
}
