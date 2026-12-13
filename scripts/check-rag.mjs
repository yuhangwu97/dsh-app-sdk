// Explicit read against a host-configured service. Never print provider responses or inputs.
import { AppError, difyKnowledge, ragDocumentId, ragflowKnowledge } from '../dist/index.js'

const required = [
  'DSH_RAG_PROVIDER',
  'DSH_RAG_BASE_URL',
  'DSH_RAG_DATASET',
  'DSH_RAG_API_KEY',
  'DSH_RAG_QUERY',
  'DSH_RAG_EXPECTED_DOCUMENT',
]

async function check(env) {
  const missing = required.filter((name) => !env[name]?.trim())
  if (missing.length) return 'NOT_CONFIGURED · ' + missing.join(', ')
  const provider = env.DSH_RAG_PROVIDER
  const expected = env.DSH_RAG_EXPECTED_DOCUMENT
  if (
    !['dify', 'ragflow'].includes(provider) ||
    ![undefined, '0', '1'].includes(env.DSH_RAG_ALLOW_HTTP) ||
    expected.trim() !== expected ||
    expected.length > 512 ||
    /[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(expected)
  )
    return 'INVALID_INPUT'

  const who = { tenant: 'rag-check', user: 'reader' }
  const connect = provider === 'dify' ? difyKnowledge : ragflowKnowledge
  const knowledge = connect({
    baseURL: env.DSH_RAG_BASE_URL,
    datasetId: env.DSH_RAG_DATASET,
    apiKey: env.DSH_RAG_API_KEY,
    tenant: who.tenant,
    authorize: (p) => p.tenant === who.tenant && p.user === who.user,
    allowDocument: (_p, id) => id === expected,
    allowInsecureHttp: env.DSH_RAG_ALLOW_HTTP === '1',
  })
  const hits = await knowledge.search(env.DSH_RAG_QUERY, who, 5)
  if (!hits.length || hits.some((hit) => ragDocumentId(hit.id) !== expected))
    return 'INSUFFICIENT_EVIDENCE'
  console.log('PASS ' + provider + ' retrieval')
}

const failure = await check(process.env).catch((error) =>
  error instanceof AppError ? error.code : 'RUNTIME_FAILED',
)
if (failure) {
  console.error('FAIL ' + failure)
  process.exitCode = 1
}
