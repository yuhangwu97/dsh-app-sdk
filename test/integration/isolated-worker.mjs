// Executed inside a disposable container by scripts/isolation.mjs.
import { readFile, readlink, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { createInterface } from 'node:readline'
import { strict as assert } from 'node:assert'
import { startWorker } from './deploy/tenant/server.mjs'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'
const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const job = JSON.parse((await input.next()).value)
assert.equal(process.getuid(), 10001)
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
const status = await readFile('/proc/self/status', 'utf8')
assert.match(status, /^CapEff:\s*0+$/m)
assert.match(status, /^NoNewPrivs:\s*1$/m)
const mounts = await readFile('/proc/self/mountinfo', 'utf8')
assert.match(mounts, /^[^\n]+ \/ ro[, ]/m)
await assert.rejects(writeFile('/opt/dsh/mutation', 'no'), { code: 'EROFS' })
const ids = {}
for (const ns of ['pid', 'net', 'mnt']) ids[ns] = await readlink('/proc/self/ns/' + ns)
// Same absolute path and same product ID, different prices. Neither container may reuse the file.
const tmp = mounts.split('\n').find((line) => line.split(' ')[4] === '/tmp')
assert.match(tmp, / - tmpfs /)
const flags = tmp.split(' ')[5].split(',')
for (const flag of ['rw', 'nosuid', 'nodev', 'noexec']) assert.ok(flags.includes(flag))
await writeFile('/tmp/product.json', JSON.stringify({ price: job.price }), { flag: 'wx' })
process.stdout.write('ready\n')
assert.equal((await input.next()).value, 'check')

// A reviewed local DSH plugin reads its own tenant's synthetic price and issues a real tool result.
// No secrets, request-controlled code, third-party downloads or external requests are involved.
await writeFile('/tmp/quote.mjs', `
  import { defineTool } from ${JSON.stringify(import.meta.resolve('@deepseek-ai/dsh-tools'))}
  import { readFile, readlink } from 'node:fs/promises'
  import { networkInterfaces } from 'node:os'
  export const name = 'quote'
  export const inject = ['tools']
  export function apply(ctx) {
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'quote_order',
      description: 'Calculate order total in cents',
      parameters: { quantity: { type: 'integer', required: true } },
      output: {
        schema: { type: 'string' },
        render: (_, value) => [{ type: 'text', text: value }],
      },
      async execute({ quantity }) {
        const { price } = JSON.parse(await readFile('/tmp/product.json', 'utf8'))
        return JSON.stringify({
          total: price * quantity, uid: process.getuid(), processId: process.pid,
          pid: await readlink('/proc/self/ns/pid'),
          net: await readlink('/proc/self/ns/net'),
          mnt: await readlink('/proc/self/ns/mnt'),
          interfaces: Object.keys(networkInterfaces()),
        })
      },
    })))
  }
`, { flag: 'wx' })
const quote = await callPluginTool(
  [{ id: 'quote', entry: 'file:///tmp/quote.mjs', tools: ['quote_order'] }],
  'quote_order',
  { quantity: 3 },
)
const { processId, total, ...scope } = JSON.parse(quote.text)
assert.ok(Number.isInteger(processId) && processId > 1 && processId !== process.pid)
assert.deepEqual(scope, { ...ids, uid: 10001, interfaces: ['lo'] })
assert.equal(total, job.price * 3)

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
  reader = job.replacement
  await post(job.reader, 'search', { query: 'classroom' }, 403)
  const hits = await post(reader, 'search', { query: 'classroom' })
  assert.deepEqual(hits, [{ id: 'policy#p1', revision, text: update.changes[0].markdown }])
  const sdk = JSON.parse(await readFile('./package.json', 'utf8')).version
  process.stdout.write(
    JSON.stringify({ ...ids, total, sdk, node: process.version, marker: reply.answer }),
  )
} finally {
  server.close()
  server.closeAllConnections()
}
