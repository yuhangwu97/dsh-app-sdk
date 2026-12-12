// Executed inside a disposable container by scripts/isolation.mjs.
import { readFile, readlink, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { strict as assert } from 'node:assert'
import { startWorker } from './deploy/tenant/server.mjs'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const job = JSON.parse(Buffer.concat(chunks).toString())
assert.equal(process.getuid(), 10001)
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
const status = await readFile('/proc/self/status', 'utf8')
assert.match(status, /^CapEff:\s*0+$/m)
assert.match(status, /^NoNewPrivs:\s*1$/m)
assert.match(await readFile('/proc/self/mountinfo', 'utf8'), /^[^\n]+ \/ ro[, ]/m)
await assert.rejects(writeFile('/opt/dsh/mutation', 'no'), { code: 'EROFS' })
const ids = {}
for (const ns of ['pid', 'net', 'mnt']) ids[ns] = await readlink('/proc/self/ns/' + ns)
const model = {
  script: (request) => {
    if (!JSON.stringify(request.messages).includes(job.marker)) throw Error('Missing evidence')
    return JSON.stringify({ answer: job.marker, citations: [1] })
  },
}
let reader = job.reader
const server = await startWorker({
  tenant: job.tenant,
  credentials: () => ({ reader, editor: job.editor }),
  host: '127.0.0.1',
  port: 0,
  knowledge: markdownKnowledge(),
  model,
})
const post = async (token, path, body, status = 200) => {
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/' + path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  assert.equal(response.status, status, path + ' ' + (data.error?.code ?? ''))
  return data
}
try {
  const update = { changes: [{ op: 'upsert', id: 'policy', markdown: 'classroom ' + job.marker }] }
  await post(job.reader, 'sync', update, 403)
  await post(job.foreign, 'sync', update, 403)
  const revision = (await post(job.editor, 'sync', update)).results[0].revision
  await post(job.foreign, 'search', { query: 'classroom' }, 403)
  await post(job.reader, 'search', { query: 'classroom', tenant: 'other' }, 400)
  const reply = await post(job.reader, 'ask', { query: 'classroom', question: 'Which classroom?' })
  assert.deepEqual(reply.citations, [{ id: 'policy#p1', revision }])
  reader = '0'.repeat(48)
  await post(job.reader, 'search', { query: 'classroom' }, 403)
  process.stdout.write(JSON.stringify({ ...ids, marker: reply.answer }))
} finally {
  server.close()
  server.closeAllConnections()
}
