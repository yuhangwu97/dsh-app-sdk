// Explicit read against a host-configured service. Never print provider responses or inputs.
import { AppError } from '../dist/index.js'
import { customRagKnowledge, difyKnowledge, ragDocumentId, ragflowKnowledge } from '../dist/knowledge/index.js'

const required = [
  'DSH_RAG_PROVIDER',
  'DSH_RAG_BASE_URL',
  'DSH_RAG_DATASET',
  'DSH_RAG_API_KEY',
  'DSH_RAG_QUERY',
  'DSH_RAG_EXPECTED_DOCUMENT',
]
const env = process.env
const json = process.argv.includes('--json')
const missing = required.filter((name) => !env[name]?.trim())
const provider = ['dify', 'ragflow', 'custom'].includes(env.DSH_RAG_PROVIDER) ? env.DSH_RAG_PROVIDER : null
const checks = []
const checkedAt = new Date().toISOString()
const start = performance.now()

function record(scope, scenario, passed, code) {
  checks.push({ scope, scenario, passed })
  if (!passed) throw new AppError(code)
}

async function check() {
  if (missing.length) return 'NOT_CONFIGURED'
  const expected = env.DSH_RAG_EXPECTED_DOCUMENT
  const revision = env.DSH_RAG_EXPECTED_REVISION
  if (
    !provider ||
    ![undefined, '0', '1'].includes(env.DSH_RAG_ALLOW_HTTP) ||
    expected.trim() !== expected ||
    expected.length > 512 ||
    /[\p{Cc}\p{Cf}\p{Surrogate}]/u.test(expected) ||
    (revision !== undefined && !/^sha256:[a-f0-9]{64}$/.test(revision))
  )
    return 'INVALID_INPUT'

  const who = { tenant: 'rag-check', user: 'reader' }
  let active = true
  let matched = false
  let rechecked = false
  const connect = { dify: difyKnowledge, ragflow: ragflowKnowledge, custom: customRagKnowledge }[provider]
  const knowledge = connect({
    baseURL: env.DSH_RAG_BASE_URL,
    datasetId: env.DSH_RAG_DATASET,
    apiKey: env.DSH_RAG_API_KEY,
    tenant: who.tenant,
    authorize(p) {
      const allowed = active && p.tenant === who.tenant && p.user === who.user
      if (matched && allowed) rechecked = true
      return allowed
    },
    allowDocument(_p, id) {
      if (id !== expected) return false
      matched = true
      return true
    },
    allowInsecureHttp: env.DSH_RAG_ALLOW_HTTP === '1',
  })
  const search = (principal) => knowledge.search(env.DSH_RAG_QUERY, principal, 5)
  async function expectDenied(scenario, principal) {
    let denied = false
    try {
      await search(principal)
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'DENIED') throw error
      denied = true
    }
    record('host', scenario, denied, 'INVALID_OUTPUT')
  }

  // Only the authorized search reaches the provider. No retries or page expansion.
  await expectDenied('unlisted-user', { ...who, user: 'guest' })
  const hits = await search(who).catch((error) => {
    checks.push({ scope: 'retrieval', scenario: 'expected-document', passed: false })
    throw error
  })
  record(
    'retrieval',
    'expected-document',
    hits.length > 0 && hits.every((hit) => ragDocumentId(hit.id) === expected),
    'INSUFFICIENT_EVIDENCE',
  )
  if (revision !== undefined)
    record(
      'retrieval',
      'expected-revision',
      hits.some((hit) => hit.revision === revision),
      'INSUFFICIENT_EVIDENCE',
    )
  record('host', 'authorize-after-filter', rechecked, 'INVALID_OUTPUT')
  active = false
  await expectDenied('revoked-reader', who)
}

const failure = await check().catch((error) =>
  error instanceof AppError ? error.code : 'RUNTIME_FAILED',
)
if (json) {
  console.log(
    JSON.stringify({
      provider,
      checkedAt,
      durationMs: Math.round(performance.now() - start),
      checks,
      passed: !failure,
      code: failure,
      missing: missing.length ? missing : undefined,
    }),
  )
} else if (failure) {
  console.error('FAIL ' + failure + (missing.length ? ' · ' + missing.join(', ') : ''))
} else console.log('PASS ' + provider + ' retrieval')
if (failure) process.exitCode = 1
