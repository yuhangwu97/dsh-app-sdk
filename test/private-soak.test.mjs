// No Docker, network, credentials or real timers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { verify } from '../deploy/private/manage.mjs'

const config = { alpha: 18787, beta: 18788, project: 'fixture' }
async function probe(fault, mode = '--soak') {
  const controller = new AbortController()
  const docs = new Map()
  const records = []
  let time = 0
  const deps = {
    seconds: 61, signal: controller.signal, now: () => time,
    sleep: async () => {
      time += fault === 'gap' ? 61000 : 1100
      if (fault === 'interrupt') controller.abort()
    },
    emit: record => records.push(record),
    credential: key => 'private-' + key,
    run(args) {
      const [command, id] = args
      if (command === 'ps') {
        const service = args.find(a => a.startsWith('label=com.docker.compose.service=')).split('=')[2]
        if (service === 'alpha' && fault === 'replace' && time >= 60000) return 'f'.repeat(64)
        return { alpha: 'a', beta: 'b', db: 'd' }[service].repeat(64)
      }
      if (command === 'port') return '127.0.0.1:' + (id.startsWith('b') ? config.beta : config.alpha)
      assert.equal(command, 'inspect')
      return fault === 'restart' && time >= 60000 && args.at(-1).startsWith('d') ? 'later 1' : 'before 0'
    },
    async send(url, { headers, body }) {
      const tenant = new URL(url).port === String(config.alpha) ? 'alpha' : 'beta'
      const response = (status, data = {}) => ({ status, json: async () => data })
      const auth = headers.authorization
      const payload = JSON.parse(body)
      if (!auth.startsWith('Bearer private-' + tenant) || url.endsWith('/run')) return response(403)
      if (payload.tenant) return response(400)
      if (payload.changes) {
        if (auth.endsWith('_reader')) return response(403)
        const [change] = payload.changes
        const revision = tenant + '-private-revision'
        if (change.op === 'remove') {
          assert.equal(change.expectedRevision, revision)
          if (fault === 'cleanup') return response(500)
          docs.delete(tenant)
          return response(200, { removed: 1 })
        }
        docs.set(tenant, { id: change.id + '#p1', revision, text: change.markdown })
        if (fault === 'lost') throw Error('private-response')
        return response(200, { created: 1, results: [{ id: change.id, revision }] })
      }
      if (fault === 'content' && time > 0) return response(200, [docs.get('beta')])
      return response(200, [docs.get(tenant)])
    },
  }
  const passed = await verify(config, null, mode, deps)
  assert.doesNotMatch(JSON.stringify(records), /private-|verify-|a{64}|before 0|127\.0\.0\.1/)
  const summary = records.pop()
  if (mode) {
    assert.equal(summary.type, 'summary')
    assert.equal(summary.passed, passed)
  }
  return { summary, records, remaining: docs.size, passed }
}

test('private verify still removes both documents without soak output', async () => {
  const result = await probe(null, null)
  assert.equal(result.passed, true)
  assert.equal(result.summary, undefined)
  assert.equal(result.remaining, 0)
})

test('soak preserves denial cadence and totals in a final partial window', async () => {
  const { records, summary, remaining } = await probe()
  assert.equal(summary.passed, true)
  assert.equal(summary.complete, true)
  assert.equal(summary.windows, 2)
  assert.deepEqual(records.map(w => w.windowMs), [60500, 1100])
  assert.deepEqual(records.map(w => w.verifiedSearches), [110, 2])
  assert.equal(summary.verifiedSearches, 112)
  assert.equal(summary.foreignReadsDenied, 6)
  assert.equal(summary.cleanup, 'removed')
  assert.equal(remaining, 0)
})

test('a database restart fails continuity even after health recovers', async () => {
  const { summary, remaining } = await probe('restart')
  assert.equal(summary.passed, false)
  assert.equal(summary.change, 'restart')
  assert.equal(summary.service, 'db')
  assert.equal(remaining, 0)
})

test('a stopped observation still attempts revision-guarded cleanup', async () => {
  for (const fault of ['interrupt', 'content', 'gap']) {
    const { summary, remaining } = await probe(fault)
    assert.equal(summary.interrupted, fault === 'interrupt')
    if (fault === 'gap') assert.equal(summary.gapMs, 61000)
    assert.equal(summary.complete, false)
    assert.equal(summary.passed, false)
    assert.equal(summary.cleanup, 'removed')
    assert.equal(remaining, 0)
  }
})

test('lost acknowledgements, replacement and failed cleanup never produce a pass', async t => {
  const warning = t.mock.method(console, 'error', () => {})
  for (const fault of ['lost', 'replace', 'cleanup']) {
    const { summary, remaining } = await probe(fault)
    assert.equal(summary.passed, false)
    assert.equal(summary.complete, fault === 'cleanup')
    assert.equal(summary.cleanup, 'unconfirmed')
    assert.equal(remaining, fault === 'lost' ? 1 : 2)
    if (fault === 'replace') assert.equal(summary.change, 'replacement')
  }
  assert.equal(warning.mock.callCount(), 3)
})
