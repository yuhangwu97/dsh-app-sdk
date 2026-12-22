// Bounded traffic sampler for a dedicated, read-only composed application.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'
import { ClientError, createClient } from '@yuhangwu97/dsh-app-sdk/client'

const usage = `node examples/app-load.mjs [--seconds 30] [--rps 4] [--concurrency 3]
  [--timeout-ms 10000] [--transport mixed|json|sse]
  [--local-model | --remote --allow-load --allow-paid --max-requests N]
Local model mode requires DSH_APP_BASE_URL=http://127.0.0.1:PORT/v1 and DSH_APP_MODEL.
It allows at most 2 requests/second, concurrency 2 and 30 requests in total.
Remote mode requires DSH_LOAD_URL and DSH_LOAD_SESSION for a dedicated HTTPS
application without memory or write tools. Use only with an approved budget.`

function options() {
  const flag = Object.freeze({ type: 'boolean' })
  const value = Object.freeze({ type: 'string' })
  const { values: v } = parseArgs({ options: {
    seconds: value, rps: value, concurrency: value, 'timeout-ms': value, transport: value,
    remote: flag, 'local-model': flag, 'allow-load': flag, 'allow-paid': flag, 'max-requests': value, help: flag,
  } })
  if (v.help) return
  function integer(name, fallback, max, min = 1) {
    const raw = v[name] ?? String(fallback)
    const n = Number(raw)
    if (!/^[0-9]+$/.test(raw) || n < min || n > max) throw Error()
    return n
  }
  const local = v['local-model']
  const seconds = integer('seconds', local ? 12 : 30, 3600)
  const rps = integer('rps', local ? 1 : 4, local ? 2 : 128)
  const concurrency = integer('concurrency', local ? 2 : 3, local ? 2 : 64)
  const timeoutMs = integer('timeout-ms', 10_000, 90_000, 100)
  const transport = v.transport ?? 'mixed'
  if (!['json', 'sse', 'mixed'].includes(transport)) throw Error()
  if (v.remote) {
    if (local || !v['allow-load'] || !v['allow-paid'] || seconds * rps > integer('max-requests', 0, 460800))
      throw Error()
    const baseURL = process.env.DSH_LOAD_URL
    const token = process.env.DSH_LOAD_SESSION
    const url = new URL(baseURL)
    if (!/^https:\/\//.test(baseURL) || /[\s\\?#]/.test(baseURL) ||
        url.protocol !== 'https:' || url.username || url.password || url.hash || url.search ||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname) || url.hostname.endsWith('.localhost') ||
        /^[\d.]+$/.test(url.hostname) || !token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token) ||
        process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error()
    return { seconds, rps, concurrency, timeoutMs, transport, remote: { baseURL, token }, localModel: undefined }
  }
  if (v['allow-load'] || v['allow-paid'] || v['max-requests'] !== undefined) throw Error()
  let localModel
  if (local) {
    const baseURL = process.env.DSH_APP_BASE_URL
    const name = process.env.DSH_APP_MODEL?.trim()
    if (seconds * rps > 30 || !name || !baseURL || process.env.DSH_APP_API_KEY ||
        !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1\/?$/.test(baseURL) ||
        new URL(baseURL).hostname !== '127.0.0.1') throw Error()
    localModel = { protocol: 'openai', baseURL, name, maxTokens: 64 }
  }
  return { seconds, rps, concurrency, timeoutMs, transport, remote: undefined, localModel }
}

async function localGateway(concurrency, localModel) {
  const token = randomUUID()
  const app = await createApp({
    tenant: 'load', maxConcurrent: concurrency,
    authenticate: credential => credential === token ? { tenant: 'load', user: 'sampler' } : null,
    publicText: true,
    model: localModel ?? { script: () => '七天。' },
    ...(localModel ? { maxTokens: 64, maxModelCalls: 1 } : {}),
  })
  const server = createServer(app.handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw Error()
  }
  return { token, baseURL: 'http://127.0.0.1:' + address.port, close: () => server.close() }
}

const prompt = '退货期为七天。请只回答退货期有多长。'
async function request(client, transport, signal, first) {
  if (transport === 'json') return client.run(prompt, { signal })
  let received = false
  for await (const event of client.stream(prompt, { signal })) {
    if (event.type === 'run.error') throw new ClientError(event.code, event.status)
    if (event.type === 'text.delta' && !received) {
      received = true
      first()
    }
    if (event.type === 'run.finish' || event.type === 'approval.required') return event.result
  }
  throw new ClientError('INCOMPLETE_STREAM')
}

const round = n => Math.round(n * 100) / 100
function distribution(ms) {
  if (!ms.length) return null
  ms.sort((a, b) => a - b)
  const percentile = p => round(ms[Math.ceil(ms.length * p) - 1])
  return { count: ms.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: percentile(1) }
}

async function sample({ remote, localModel, ...plan }) {
  const target = remote ?? await localGateway(plan.concurrency, localModel)
  const client = createClient({ mode: 'app', baseURL: target.baseURL, token: () => target.token })
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const inflight = new Set()
  const elapsed = { json: [], sse: [] }
  const firstDelta = []
  const errors = new Map()
  const planned = plan.seconds * plan.rps
  let started = 0, busy = 0, late = 0, peak = 0, failures = 0, consecutive = 0
  let reason = 'duration'
  async function measure(kind) {
    const start = performance.now()
    const timeout = AbortSignal.timeout(plan.timeoutMs)
    const signal = AbortSignal.any([controller.signal, timeout])
    let first
    try {
      const outcome = await request(client, kind, signal, () => { first = performance.now() - start })
      if (outcome.status !== 'completed') throw new ClientError('PENDING_APPROVAL')
      elapsed[kind].push(performance.now() - start)
      if (first !== undefined) firstDelta.push(first)
      consecutive = 0
    } catch (error) {
      const code = timeout.aborted ? 'TIMEOUT' : error instanceof ClientError ? error.code : 'CLIENT_ERROR'
      errors.set(code, (errors.get(code) ?? 0) + 1)
      failures++
      consecutive++
      if (['PENDING_APPROVAL', 'DENIED', 'QUOTA_EXCEEDED', 'UNAUTHORIZED'].includes(code) ||
          [401, 403, 429].includes(error?.status) || consecutive >= 5) {
        if (!controller.signal.aborted) reason = 'safety-stop'
        stop()
      }
    }
  }
  const startedAt = new Date().toISOString()
  const origin = performance.now()
  const step = 1000 / plan.rps
  // A delayed launch in one slot can otherwise shift two windows into the same second.
  const launches = new Float64Array(plan.rps)
  try {
    for (let i = 0; i < planned && !controller.signal.aborted; i++) {
      const due = origin + i * step
      const slot = started % plan.rps
      const earliest = (remote || localModel) && started >= plan.rps ? Math.max(due, launches[slot] + 1000) : due
      while (performance.now() < earliest && !controller.signal.aborted)
        await sleep(Math.ceil(earliest - performance.now()))
      if (controller.signal.aborted) break
      // Late or saturated slots are shed, never queued up for a later burst.
      if (performance.now() >= due + step) { late++; continue }
      if (inflight.size >= plan.concurrency) { busy++; continue }
      const kind = plan.transport === 'mixed' ? (started % 2 ? 'sse' : 'json') : plan.transport
      launches[slot] = performance.now()
      started++
      const pending = measure(kind).finally(() => inflight.delete(pending))
      inflight.add(pending)
      peak = Math.max(peak, inflight.size)
    }
    const remaining = origin + plan.seconds * 1000 - performance.now()
    if (remaining > 0 && !controller.signal.aborted) await sleep(Math.ceil(remaining))
    await Promise.all(inflight)
    if (controller.signal.aborted && reason === 'duration') reason = 'interrupted'
    const wallSeconds = (performance.now() - origin) / 1000
    const completed = elapsed.json.length + elapsed.sse.length
    return {
      target: remote ? 'external-https' : localModel ? 'local-loopback-model' : 'local-loopback-scripted',
      ...(localModel ? { limits: { maxModelCalls: 1, maxTokens: 64 } } : {}),
      node: process.version,
      startedAt, wallSeconds: round(wallSeconds), reason, plan,
      planned, started, completed, failures, peakConcurrency: peak,
      skippedBusy: busy, skippedLate: late, unscheduled: planned - busy - late - started,
      completedPerSecond: round(completed / wallSeconds), errors: Object.fromEntries(errors),
      latencyMs: { all: distribution([...elapsed.json, ...elapsed.sse]),
        json: distribution(elapsed.json), sse: distribution(elapsed.sse), firstText: distribution(firstDelta) },
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    target.close?.()
  }
}

try {
  const plan = options()
  if (!plan) console.log(usage)
  else {
    const result = await sample(plan)
    console.log(JSON.stringify(result, null, 2))
    if (result.reason !== 'duration' || result.failures || !result.completed) process.exitCode = 1
    else if (result.started < result.planned) process.exitCode = 3
  }
} catch {
  console.error('Unable to start or finish load sampling. Check configuration and build.\n' + usage)
  process.exitCode = 2
}
