// Send only synthetic records to an explicitly configured local model.
import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  markdownKnowledge,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createHttpHandler,
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  importDocument,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { docx } from '../fixtures/office.mjs'

const { DSH_APP_BASE_URL: baseURL, DSH_APP_MODEL: name } = process.env
if (!baseURL || !name || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname))
  throw Error('Set a loopback DSH_APP_BASE_URL and DSH_APP_MODEL')

async function run(pool) {
  const sessions = new Map()
  const tenants = []
  const rooms = { a: 'A' + randomInt(1000, 9999), b: 'B' + randomInt(1000, 9999) }
  const shared = markdownKnowledge()
  for (const tenant of ['a', 'b']) {
    const knowledge = pool
      ? postgresKnowledge({ tenant, reader: pool(tenant, 'read'), writer: pool(tenant, 'ingest') })
      : shared
    for (const [id, user, room] of [
      ['course', 'lin', rooms[tenant]],
      ['restricted', 'faculty', 'F0000'],
    ]) {
      await importDocument(knowledge, {
        tenant,
        id,
        revision: '1',
        readers: [user],
        filename: id + '.docx',
        data: docx('实验报告的提交地点是 ' + room + ' 教室。'),
      })
    }
    sessions.set(randomUUID(), { tenant, user: 'lin' })
    tenants.push({
      tenant,
      knowledge,
      agent: {
        model: { protocol: 'openai', baseURL, name },
        maxTokens: 512,
        maxModelCalls: 2,
        timeoutMs: 90000,
      },
    })
  }
  const gateway = createTenantGateway({ tenants, authenticate: (token) => sessions.get(token) ?? null })
  const server = createServer(createHttpHandler(gateway, { timeoutMs: 100000 }))
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port + '/v1/'
    const post = (token, path, body, stream = false) =>
      fetch(url + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + token,
          accept: stream ? 'text/event-stream' : 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(105000),
      })
    for (const [token, { tenant }] of sessions) {
      const query = '实验报告 提交地点'
      const read = await post(token, 'search', { query })
      assert.equal(read.status, 200)
      const rows = await read.json()
      assert.deepEqual(
        rows.map((r) => r.id),
        ['course#p1'],
      )
      assert.ok(rows[0].text.includes(rooms[tenant]))
      const stream = tenant === 'b'
      const response = await post(
        token,
        'ask',
        { query, question: '实验报告的提交地点是哪个教室？请回答完整编号。' },
        stream,
      )
      assert.equal(response.status, 200)
      let result
      if (stream) {
        assert.match(response.headers.get('content-type'), /text\/event-stream/)
        const events = (await response.text()).trim().split('\n\n')
        assert.match(events[0], /^event: status/)
        assert.ok(events.slice(1, -1).every((e) => e === 'event: heartbeat\ndata: {}'))
        assert.match(events.at(-1), /^event: response\n/)
        result = JSON.parse(events.at(-1).split('\ndata: ')[1])
      } else result = await response.json()
      assert.ok(result.answer.includes(rooms[tenant]))
      assert.ok(!result.answer.includes(tenant === 'a' ? rooms.b : rooms.a))
      assert.ok(!result.answer.includes('F0000'))
      assert.deepEqual(result.citations, [{ id: 'course#p1', revision: '1' }])
      sessions.delete(token)
      const denied = await post(token, 'search', { query })
      assert.equal(denied.status, 403)
      assert.deepEqual(await denied.json(), { error: { code: 'DENIED' } })
      console.log(
        'PASS',
        pool ? 'PostgreSQL' : 'memory',
        stream ? 'SSE' : 'JSON',
        'DOCX lookup, live answer, citation and revocation',
      )
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

if (process.argv.includes('--postgres')) {
  const { withDatabase } = await import('./database.mjs')
  await withDatabase(({ pool }) => run(pool))
} else await run()
