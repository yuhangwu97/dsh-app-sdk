import { Pool } from 'pg'
import {
  postgresKnowledge,
  postgresCheckpointStore,
  approvalCheckpoint,
  type ModelUsage,
  searchPlugins,
  loadProfilePlugins,
  documentToMarkdown,
  importDocument,
  createHttpHandler,
  loadPlugins,
  createTenantGateway,
  markdownKnowledge,
  createAgent,
  workflow,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
const toolSpec = tool({
  name: 'read_course',
  description: 'Return lesson count',
  input: z.object({ id: z.string() }),
  output: z.number(),
  authorize: (p, args) => p.user === args.id,
  execute: ({ id }) => id.length,
})
const bot = createAgent({ tools: [toolSpec], model: { script: scripted('ok') } })
const flow = workflow<string>()
  .step((s) => s.length)
  .step((n) => n.toFixed(0))
const p: Promise<string> = flow.run('123', { tenant: 'one', user: 'user' })
void bot
void p
// @ts-expect-error A numeric input must not be accepted.
flow.run(13, { tenant: 'one', user: 'user' })

const delivery = workflow<string>()
  .parallel({ stock: async (s) => s.length, price: (s) => s.toUpperCase() }, { concurrency: 2 })
  .branch(
    (v) => v.stock > 0,
    (v) => v.price,
    () => false as const,
  )
const estimate: Promise<string | false> = delivery.run('x', { tenant: 'store', user: 'l' })
void estimate
// @ts-expect-error The prior step has a string or false, not a stock property.
delivery.step((v) => v.stock)
const knowledge = markdownKnowledge()
knowledge.upsert({ tenant: 'store', id: 'x', revision: '1', markdown: 'available' })
const gateway = createTenantGateway<string>({
  authenticate: (s) => (s ? { tenant: 'store', user: 'l' } : null),
  tenants: [
    {
      tenant: 'store',
      knowledge,
      agent: { model: { protocol: 'openai', baseURL: 'http://127.0.0.1:8080/v1', name: 'local' } },
    },
  ],
})
gateway.search('session', 'available')
// @ts-expect-error Only host session IDs accepted here.
gateway.search({ tenant: 'store', user: 'l' }, 'available')
const installed = await loadPlugins(new URL('./plugins.json', import.meta.url))
createAgent({ plugins: installed })

const pool = new Pool()
const persistent = postgresKnowledge({ tenant: 'school', reader: pool })
const review = approvalCheckpoint<{ id: string }, string>({
  name: 'review',
  version: '1',
  store: postgresCheckpointStore({ tenant: 'school', pool: new Pool() }),
  authorize: ({ reviewer }) => reviewer.user === 'admin',
  execute: async (state) => state.id,
})
review.pause('run', { id: '1' }, { tenant: 'school', user: 'owner' })
// @ts-expect-error Wrong snapshot shape
review.pause('run', { id: 3 }, { tenant: 'school', user: 'owner' })
const usage: ModelUsage | null = (await bot.run('ping', { tenant: 'school', user: 'owner' })).usage
void usage
void persistent

const handler = createHttpHandler(gateway, { heartbeatMs: 1000 })
void handler
void searchPlugins('calculator')[0].version
void loadProfilePlugins
const file = { filename: 'lab.docx', data: new Uint8Array(10) }
const text: Promise<string> = documentToMarkdown(file)
void text
const input = { ...file, tenant: 'school', id: 'manual', revision: '1' }
void importDocument(knowledge, input)
void importDocument(persistent, input)
// @ts-expect-error Reader permissions must be an array of IDs.
void importDocument(knowledge, { ...input, readers: true })
