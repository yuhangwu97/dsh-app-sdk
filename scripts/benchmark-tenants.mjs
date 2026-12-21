// Loopback-only synthetic load. No upstream provider, plugin or business credentials.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { markdownKnowledge } from '../dist/index.js'
import { createHttpHandler, createTenantGateway } from '../dist/gateway/index.js'
import { postgresKnowledge } from '../dist/knowledge/adapters/postgres.js'
import { withDatabase } from '../test/integration/database.mjs'

const seconds = Number(process.env.DSH_BENCH_SECONDS ?? 30)
const mode = process.argv[2] ?? 'search'
const clients = Number(process.env.DSH_BENCH_CLIENTS ?? (mode === 'search' ? 64 : 4))
assert(['search', 'ask'].includes(mode))
assert(Number.isInteger(seconds) && seconds >= 1 && seconds <= 86400)
assert(Number.isInteger(clients) && clients >= 1 && clients <= (mode === 'search' ? 256 : 8))

if (process.argv.includes('--postgres')) await withDatabase(({ pool }) => run(pool))
else await run()

async function run(pool) {
  const shared = markdownKnowledge()
  const schools = pool ? ['a', 'b'] : Array.from({ length: 8 }, (_, i) => 'school-' + i)
  const tenantLimit = Number(process.env.DSH_BENCH_TENANT_LIMIT ?? (Math.ceil(clients / schools.length) + 1))
  assert(Number.isInteger(tenantLimit) && tenantLimit >= 1 && tenantLimit <= 256)
  const sessions = new Map()
  const subjects = []
  const tenants = await Promise.all(schools.map(async (tenant) => {
    const index = pool ? postgresKnowledge({
      tenant, reader: pool(tenant, 'read'), writer: pool(tenant, 'ingest'),
    }) : shared
    const marker = randomUUID()
    const session = randomUUID()
    sessions.set(session, { tenant, user: 'reader' })
    subjects.push({ session, marker })
    const doc = { tenant, id: 'course', revision: '1', readers: ['reader'] }
    await index.upsert({ ...doc, markdown: 'delivery ' + marker })
    await index.upsert({ ...doc, id: 'restricted', readers: ['teacher'], markdown: 'delivery hidden' })
    return {
      tenant,
      maxConcurrent: tenantLimit,
      knowledge: index,
      agent: {
        model: {
          script(request) {
            // The expected answer alone is not proof of the correct evidence.
            const input = JSON.stringify(request.messages)
            assert(input.includes(marker) && !input.includes('delivery hidden'))
            for (const other of subjects)
              if (other.marker !== marker) assert(!input.includes(other.marker))
            return JSON.stringify({ answer: marker, citations: [1] })
          },
        },
      },
    }
  }))
  const gateway = createTenantGateway({ tenants, authenticate: (token) => sessions.get(token) })
  const server = createServer(createHttpHandler(gateway)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/' + mode
  const body = JSON.stringify(mode === 'search' ? { query: 'delivery' } : { query: 'delivery', question: 'Where?' })
  const histogram = new Uint32Array(60002)
  const successes = Array(tenants.length).fill(0)
  let throttled = 0, failures = 0, mismatches = 0
  let maxRss = 0
  const sampleRss = () => { maxRss = Math.max(maxRss, process.memoryUsage().rss) }
  function percentile(total, fraction) {
    if (!total) return null
    let remaining = Math.ceil(total * fraction)
    return histogram.findIndex(count => (remaining -= count) <= 0)
  }

  async function request(i) {
    const { session, marker } = subjects[i]
    const start = performance.now()
    try {
      const res = await fetch(endpoint, {
        method: 'POST', body, signal: AbortSignal.timeout(65000),
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
      })
      const data = await res.json()
      if (res.status === 429 && data.error?.code === 'TENANT_BUSY') return throttled++
      if (!res.ok) return failures++
      const hits = mode === 'search' ? data : data.citations
      if (!Array.isArray(hits) || hits.length !== 1 || hits[0]?.id !== 'course#p1' ||
          hits[0]?.revision !== '1' ||
          (mode === 'search' ? hits[0].text !== 'delivery ' + marker : data.answer !== marker)) {
        return mismatches++
      }
      successes[i]++
      histogram[Math.min(histogram.length - 1, Math.ceil(performance.now() - start))]++
    } catch {
      failures++
    }
  }
  const start = performance.now()
  const sample = setInterval(sampleRss, 1000)
  try {
    await Promise.all(Array.from({ length: clients }, async (_, n) => {
      let i = n
      while (performance.now() - start < seconds * 1000 && !mismatches && !failures) {
        await request(i++ % tenants.length)
      }
    }))
    sampleRss()
    const elapsedMs = Math.round(performance.now() - start)
    const ok = successes.reduce((a, b) => a + b, 0)
    const passed = !mismatches && !failures && !throttled && successes.every(n => n > 0)
    console.log(JSON.stringify({
      backend: pool ? 'postgres' : 'markdown', mode, clients, tenantLimit, seconds, elapsedMs, successes, ok, failures, mismatches, throttled,
      requestsPerSecond: Math.round(ok * 1000 / elapsedMs * 100) / 100,
      p50Ms: percentile(ok, .5), p95Ms: percentile(ok, .95), p99Ms: percentile(ok, .99),
      peakSampledHostRssMiB: Math.ceil(maxRss / 1048576), passed,
    }))
    if (!passed) process.exitCode = 1
  } finally {
    clearInterval(sample)
    server.close()
    server.closeAllConnections()
  }
}
