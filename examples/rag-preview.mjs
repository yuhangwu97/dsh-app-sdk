// Run after installing the Pages snapshot in a new Node.js project.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { customRagKnowledge, difyKnowledge, ragflowKnowledge, unifiedKnowledge }
  from '@yuhangwu97/dsh-app-sdk/knowledge'

const providers = { dify: difyKnowledge, ragflow: ragflowKnowledge, custom: customRagKnowledge }
const who = { tenant: 'preview', user: 'reader' }
const authorize = principal => principal.tenant === who.tenant && principal.user === who.user

async function localDemo() {
  const hit = (id) => ({
    id: 'chunk-1', document_id: 'returns', dataset_id: id, content: 'Returns policy from ' + id,
  })
  const server = createServer((req, res) => {
    const payload = {
      '/v1/datasets/dify/retrieve': { records: [{ segment: hit('dify') }] },
      '/api/v1/retrieval': { code: 0, data: { chunks: [hit('ragflow')] } },
      '/company/retrieve': { dataset_id: 'custom', hits: [hit('custom')] },
    }[req.url]
    req.resume()
    res.writeHead(payload ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(payload ?? {}))
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  try {
    const root = 'http://127.0.0.1:' + server.address().port
    const sources = Object.entries(providers).map(([name, connect]) => connect({
      baseURL: root + (name === 'custom' ? '/company/retrieve' : ''),
      apiKey: 'demo-key', datasetId: name, tenant: who.tenant, authorize,
    }))
    const knowledge = unifiedKnowledge({ tenant: who.tenant, sources })
    const hits = await knowledge.search('returns', who)
    assert.deepEqual(hits.map(hit => hit.id.split(':')[0]), ['dify', 'ragflow', 'custom'])
    await assert.rejects(knowledge.search('returns', { ...who, tenant: 'other' }), { code: 'DENIED' })
    console.log(JSON.stringify({ mode: 'fixture', providers: hits.length, crossTenant: 'DENIED' }))
  } finally {
    server.close()
  }
}

async function live(provider) {
  const connect = Object.hasOwn(providers, provider) && providers[provider]
  const { RAG_BASE_URL: baseURL, RAG_API_KEY: apiKey, RAG_DATASET: datasetId,
    RAG_QUERY: query, RAG_DOCUMENT_ID: documentId } = process.env
  if (!connect || ![baseURL, apiKey, datasetId, query, documentId].every(value => value?.trim()))
    throw new Error('NOT_CONFIGURED')
  const knowledge = connect({
    baseURL, apiKey, datasetId, tenant: who.tenant, authorize,
    allowDocument: (_principal, id) => id === documentId,
  })
  const hits = await knowledge.search(query, who)
  if (!hits.length) throw new Error('NO_MATCH')
  console.log(JSON.stringify({ mode: 'live', provider, matches: hits.length }))
}

try {
  const args = process.argv.slice(2)
  if (!args.length) await localDemo()
  else if (args.length === 2 && args[0] === '--live') await live(args[1])
  else throw new Error('INVALID_ARGS')
} catch (error) {
  const allowed = ['NOT_CONFIGURED', 'NO_MATCH', 'INVALID_ARGS', 'INVALID_INPUT',
    'INVALID_OUTPUT', 'DENIED', 'ABORTED', 'RUNTIME_FAILED']
  const code = error?.code ?? error?.message
  console.error(allowed.includes(code) ? code : 'PREVIEW_FAILED')
  process.exitCode = 1
}
