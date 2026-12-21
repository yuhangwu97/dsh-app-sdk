import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomInt, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const { DSH_APP_BASE_URL: baseURL, DSH_APP_MODEL: name } = process.env
if (!baseURL || !name || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname))
  throw Error('Set a loopback DSH_APP_BASE_URL and DSH_APP_MODEL')
const knowledge = markdownKnowledge()
const tenants = [],
  sessions = new Map()
const codes = { go: 'A' + randomInt(1000, 9999), python: 'B' + randomInt(1000, 9999) }
for (const tenant of ['go', 'python']) {
  knowledge.upsert({
    tenant,
    id: 'course',
    revision: tenant + '-1',
    readers: ['lin'],
    markdown: '实验报告的提交地点是 ' + codes[tenant] + ' 教室。',
  })
  knowledge.upsert({
    tenant,
    id: 'teacher',
    revision: '1',
    readers: ['teacher'],
    markdown: '实验报告的提交地点是 C0000 教室。',
  })
  sessions.set(randomUUID(), { tenant, user: 'lin' })
  tenants.push({
    tenant,
    knowledge,
    agent: { model: { protocol: 'openai', baseURL, name }, maxTokens: 512, maxModelCalls: 2 },
  })
}
const gateway = createTenantGateway({
  tenants,
  authenticate: (token) => sessions.get(token) ?? null,
})
const server = createServer(createHttpHandler(gateway)).listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  for (const [session, { tenant }] of sessions) {
    const go = tenant === 'go'
    const env = {
      ...process.env,
      DSH_APP_URL: 'http://127.0.0.1:' + server.address().port,
      DSH_APP_SESSION: session,
      PYTHONPATH: resolve('clients/python'),
      PYTHONDONTWRITEBYTECODE: '1',
      GOWORK: 'off',
    }
    const { stdout } = await promisify(execFile)(
      go ? 'go' : 'python3',
      go
        ? ['run', resolve('test/integration/clients/ask.go')]
        : [resolve('test/integration/clients/ask.py')],
      { cwd: go ? 'clients/go' : '.', env, timeout: 120000 },
    )
    const result = JSON.parse(stdout)
    assert.ok(result.answer.includes(codes[tenant]))
    assert.ok(
      !result.answer.includes(codes[go ? 'python' : 'go']) && !result.answer.includes('C0000'),
    )
    assert.deepEqual(result.citations, [{ id: 'course#p1', revision: tenant + '-1' }])
    console.log('PASS', go ? 'Go JSON' : 'Python SSE', 'live answer and tenant-specific citation')
  }
} finally {
  server.close()
  server.closeAllConnections()
}
