import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  verifyProduction,
  parseEnterpriseReport,
  enterpriseReportHtml,
  checkLiveModel,
  productionSchema,
} from '@yuhangwu97/dsh-app-sdk/tooling'

const liveModel = {
  model: 'deepseek-example',
  apiKey: 'PRIVATE_KEY',
  maxMicrounits: 100000,
  rates: { inputPerMillion: 2, cachedInputPerMillion: 1, outputPerMillion: 3 },
}
const statement = {
  account: 'PRIVATE_ACCOUNT',
  period: '2026-12',
  currency: 'CNY',
  totalMicrounits: 35,
  entries: [
    {
      model: 'PRIVATE_MODEL',
      requestId: 'PRIVATE_REQUEST',
      inputTokens: 30,
      outputTokens: 5,
      amountMicrounits: 35,
    },
  ],
}
const billing = { ledger: statement, provider: structuredClone(statement) }
const signal = new AbortController().signal

function mockModel(t, change = () => {}) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, options, body })
    const prompt = body.messages[0].content
    const citation = prompt.match(/Policy ([0-9a-f]+):/)?.[1] ?? null
    const decision = !citation ? 'unknown' : prompt.includes('day 8.') ? 'late' : 'eligible'
    const amount = decision === 'eligible' ? Number(prompt.match(/bill: (\d+)/)[1]) : null
    const reply = {
      id: 'PRIVATE_' + calls.length,
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify({ decision, amount, citation }) },
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
        prompt_cache_hit_tokens: 20,
        prompt_cache_miss_tokens: 80,
      },
    }
    change(reply)
    return Response.json(reply)
  })
  return calls
}

test('strict production gate captures only numeric evidence and never treats partial success as complete', async (t) => {
  const calls = mockModel(t)
  const report = await verifyProduction({ liveModel, billing }, { allowPaid: true })
  assert.equal(report.requireTarget, true)
  assert.equal(report.complete, false)
  assert.equal(report.ok, false)
  assert.equal(report.checks.filter((c) => c.status === 'pending').length, 4)
  const model = report.checks.find((c) => c.id === 'liveModel')
  assert.equal(model.status, 'passed')
  assert.deepEqual(model.evidence, {
    calls: 3,
    correct: 3,
    inputTokens: 300,
    outputTokens: 30,
    estimatedMicrounits: 630,
  })
  assert.equal(report.checks.find((c) => c.id === 'billing').evidence.matched, 1)
  assert.equal(calls.length, 3)
  for (const { url, options, body } of calls) {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, 'Bearer PRIVATE_KEY')
    assert.equal(body.max_tokens, 256)
    assert.equal(body.response_format.type, 'json_object')
  }
  assert.match(enterpriseReportHtml(report), /inputTokens 300/)
  assert.doesNotMatch(JSON.stringify(report) + enterpriseReportHtml(report), /PRIVATE_|Hotel bill/)
  for (const [id, evidence] of [
    ['liveModel', { ...model.evidence, correct: 2 }],
    ['liveModel', { ...model.evidence, secret: 1 }],
    ['access', model.evidence],
    ['directory', model.evidence],
  ]) {
    const fake = structuredClone(report)
    fake.checks.find((c) => c.id === id).evidence = evidence
    assert.throws(() => parseEnterpriseReport(fake))
  }
})

test('operator opt-ins, invalid sections, cancellation and admission budget block all outbound calls', async (t) => {
  const requests = mockModel(t)
  const sustainedLoad = {
    baseURL: 'https://example.org',
    durationSeconds: 300,
    concurrency: 2,
    requestsPerSecond: 3,
    maxP95Ms: 10,
    requestTimeoutMs: 300,
    readers: ['a', 'b'].map((token) => ({
      id: 'marker',
      revision: '1',
      token,
      query: token,
      text: token,
    })),
  }
  assert.equal(productionSchema.safeParse({ sustainedLoad }).success, true)
  await assert.rejects(verifyProduction({ liveModel }), /paid/)
  await assert.rejects(verifyProduction({ liveModel, sustainedLoad }, { allowPaid: true }), /load/)
  await assert.rejects(
    verifyProduction({ liveModel, misspelt: true }, { allowPaid: true }),
    /configuration/,
  )
  const directory = {
    session: 'dedicated',
    observerToken: 'observer',
    tenant: 'a',
    issuer: 'issuer',
    subject: 'sub',
    user: 'u',
    gatewayURL: 'https://gw.example.org',
    directoryURL: 'https://id.example.org',
    query: 'query',
    revision: '1',
    passageId: 'doc',
  }
  assert.ok(productionSchema.safeParse({ directory }).success)
  for (const gatewayURL of ['http://127.0.0.1', 'https://localhost', 'https://127.0.0.1'])
    assert.equal(
      productionSchema.safeParse({ directory: { ...directory, gatewayURL } }).success,
      false,
    )
  assert.equal((await checkLiveModel(liveModel, signal)).passed, false)
  assert.equal(
    (await checkLiveModel({ ...liveModel, maxMicrounits: 1 }, signal, true)).passed,
    false,
  )
  assert.equal((await checkLiveModel(liveModel, AbortSignal.abort(), true)).passed, false)
  assert.equal(requests.length, 0)
})
for (const [label, change] of [
  ['truncated', (r) => (r.choices[0].finish_reason = 'length')],
  ['reused id', (r) => (r.id = 'same')],
  ['cache mismatch', (r) => r.usage.prompt_cache_miss_tokens++],
  ['usage mismatch', (r) => r.usage.total_tokens++],
  [
    'bad conclusion with correct citation',
    (r) => {
      const m = r.choices[0].message
      m.content = JSON.stringify({ ...JSON.parse(m.content), amount: 999 })
    },
  ],
  [
    'wrong source',
    (r) => {
      const m = r.choices[0].message
      m.content = JSON.stringify({ ...JSON.parse(m.content), citation: 'unknown' })
    },
  ],
])
  test('model rejects ' + label, async (t) => {
    const requests = mockModel(t, change)
    const result = await checkLiveModel(liveModel, signal, true)
    assert.equal(result.passed, false)
    assert.ok(requests.length >= 1 && requests.length <= 3)
  })
test('production CLI restricts private input, writes isolated reports, fails pending and never overwrites', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-private-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'input.json'),
    output = join(dir, 'reports')
  const run = (...args) =>
    spawnSync(process.execPath, ['dist/cli.js', 'verify', '--production', '--json', ...args], {
      encoding: 'utf8',
      timeout: 30000,
    })
  await writeFile(file, JSON.stringify({ billing }), { mode: 0o600 })
  const result = run('--config', file, '--output', output)
  assert.equal(result.status, 1)
  assert.equal(result.stderr, '')
  const report = parseEnterpriseReport(JSON.parse(result.stdout))
  assert.equal(report.checks.filter((c) => c.status === 'pending').length, 5)
  assert.equal(report.checks.filter((c) => c.status === 'passed').length, 9)
  assert.equal(await readFile(join(output, 'report.json'), 'utf8'), result.stdout)
  assert.doesNotMatch(
    result.stdout + (await readFile(join(output, 'report.html'), 'utf8')),
    /PRIVATE_/,
  )
  assert.match(run('--output', output).stderr, /EEXIST/)
  if (process.platform !== 'win32') {
    await symlink(file, file + '.link')
    assert.match(run('--config', file + '.link').stderr, /INVALID_INPUT/)
    await chmod(file, 0o644)
    assert.match(run('--config', file).stderr, /INVALID_INPUT/)
  }
})

test('report reader accepts the six evidence formats and rejects contradictory success claims', async () => {
  const sample = JSON.parse(await readFile('docs/validation/enterprise-demo.json', 'utf8'))
  const evidence = {
    directory: { activeReads: 1, directoryReads: 3, disabled: 1, deniedReads: 1 },
    externalKnowledge: { difyReads: 3, difyDenied: 1, ragflowReads: 3, ragflowDenied: 1 },
    liveModel: {
      calls: 3,
      correct: 3,
      inputTokens: 300,
      outputTokens: 60,
      estimatedMicrounits: 50,
    },
    billing: {
      ledgerRows: 2,
      providerRows: 2,
      matched: 2,
      duplicates: 0,
      missing: 0,
      unpriced: 0,
      mismatched: 0,
      amountMismatches: 0,
      totalMismatch: 0,
      scopeMismatch: 0,
    },
    restore: { instances: 2, verifiedReads: 4, foreignReadsDenied: 4, rtoMs: 500, rpoMs: 50 },
    sustainedLoad: {
      elapsedMs: 300001,
      requests: 3000,
      verifiedReads: 1500,
      foreignReadsDenied: 1500,
      errors: 0,
      p95Ms: 8,
      peak: 4,
      maxGapMs: 440,
      interrupted: 0,
    },
  }
  const complete = {
    ...sample,
    complete: true,
    requireTarget: true,
    checks: sample.checks.map((row) =>
      row.scope === 'local'
        ? row
        : {
            ...row,
            status: 'passed',
            durationMs: row.id === 'sustainedLoad' ? 300001 : 500,
            evidence: evidence[row.id],
          },
    ),
  }
  assert.equal(parseEnterpriseReport(complete).complete, true)
  for (const [id, key] of Object.entries({
    directory: 'disabled',
    externalKnowledge: 'ragflowDenied',
    liveModel: 'correct',
    billing: 'matched',
    restore: 'instances',
    sustainedLoad: 'requests',
  })) {
    const edited = structuredClone(complete)
    edited.checks.find((row) => row.id === id).evidence[key] = 0
    assert.throws(() => parseEnterpriseReport(edited))
  }
})
