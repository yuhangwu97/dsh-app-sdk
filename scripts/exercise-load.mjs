// Rehearsal only. Never contacts a configured gateway or uses enterprise credentials.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { exerciseLocalLoad } from '../dist/tooling/enterprise/production-reliability.js'

const seconds = Number(process.argv[2] ?? 300)
if (process.argv.length > 3 || !Number.isInteger(seconds) || seconds < 2 || seconds > 86400)
  throw Error('Usage: node scripts/exercise-load.mjs [2..86400]')
const readers = ['alpha', 'beta'].map((tenant) => ({
  token: 'reader-' + tenant,
  query: 'marker-' + tenant,
  id: 'marker',
  revision: '1',
  text: 'marker-' + tenant,
}))
const tenants = ['alpha', 'beta']
const knowledge = textKnowledge(
  readers.map(({ id, revision, text }, i) => ({
    id,
    revision,
    text,
    tenant: tenants[i],
    readers: ['viewer'],
  })),
)
const gateway = createTenantGateway({
  authenticate: (token) => {
    const tenant = tenants[readers.findIndex((row) => row.token === token)]
    return tenant ? { tenant, user: 'viewer' } : null
  },
  tenants: tenants.map((tenant) => ({ tenant, agent: {}, knowledge, maxConcurrent: 4 })),
})
const server = createServer(createHttpHandler(gateway))
const controller = new AbortController()
const cancel = () => controller.abort()
process.once('SIGINT', cancel)
process.once('SIGTERM', cancel)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const result = await exerciseLocalLoad(
    {
      baseURL: 'http://127.0.0.1:' + server.address().port,
      readers,
      durationSeconds: seconds,
      concurrency: 4,
      requestsPerSecond: 10,
      requestTimeoutMs: 2000,
      maxP95Ms: 500,
    },
    controller.signal,
  )
  console.log(JSON.stringify(result))
  if (!result.passed) process.exitCode = 1
} finally {
  server.close()
  server.closeAllConnections()
  process.off('SIGINT', cancel)
  process.off('SIGTERM', cancel)
}
