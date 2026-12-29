// One tenant per worker. No caller can choose the destination, model, ACL or source.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway, createHttpHandler } from '@yuhangwu97/dsh-app-sdk/gateway'

function matches(token, expected) {
  const actual = Buffer.from(token)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export async function startWorker({
  tenant,
  credentials,
  model,
  knowledge,
  host,
  port,
  authorizeOperation,
}) {
  async function keys() {
    const { reader, editor } = await credentials()
    if (
      !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant ?? '') ||
      ![reader, editor].every(
        (token) => typeof token === 'string' && /^[a-zA-Z0-9_-]{32,256}$/.test(token),
      ) ||
      reader === editor
    )
      throw Error('Invalid tenant credentials')
    return { read: Buffer.from(reader), edit: Buffer.from(editor) }
  }
  await keys()
  const gateway = createTenantGateway({
    async authenticate(token) {
      const { read, edit } = await keys()
      if (matches(token, read)) return { tenant, user: 'reader' }
      if (matches(token, edit)) return { tenant, user: 'editor' }
      return null
    },
    tenants: [
      {
        tenant,
        knowledge,
        authorizeOperation,
        agent: { model, maxTokens: 512, maxModelCalls: 2 },
        ingestion: {
          source: 'handbook',
          readers: ['reader', 'editor'],
          authorize: (who) => who.user === 'editor',
        },
      },
    ],
  })
  const server = createServer(createHttpHandler(gateway))
  server.listen(port, host)
  await once(server, 'listening')
  return server
}

if (import.meta.main) {
  const secret = async (name) => (await readFile('/run/secrets/' + name, 'utf8')).trim()
  await startWorker({
    tenant: process.env.TENANT,
    credentials: async () => ({ reader: await secret('reader'), editor: await secret('editor') }),
    model: process.env.OFFICIAL_MODEL === '1' ? { apiKey: await secret('deepseek') } : undefined,
    knowledge: markdownKnowledge(),
    host: '0.0.0.0',
    port: 8787,
  })
}
