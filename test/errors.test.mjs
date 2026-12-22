import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { AppError, DshError } from '@yuhangwu97/dsh-app-sdk'
import {
  ClientError,
  createClient,
} from '@yuhangwu97/dsh-app-sdk/client'
import {
  DSH_ERROR_CODES,
  DSH_ERROR_DEFAULTS,
  isDshErrorCode,
} from '@yuhangwu97/dsh-app-sdk/contracts'
import { createHttpHandler } from '@yuhangwu97/dsh-app-sdk/gateway'

const DOCS = readFileSync(new URL('../docs/errors.md', import.meta.url), 'utf8')
const DOC_BASE = 'https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md'

test('every unified code has complete, safe defaults and a matching docs section', () => {
  assert.equal(DSH_ERROR_CODES.length, 26)
  assert.deepEqual([...DSH_ERROR_CODES].sort(), DSH_ERROR_CODES, 'codes must stay sorted')
  assert.equal(Object.keys(DSH_ERROR_DEFAULTS).length, 26)
  for (const code of DSH_ERROR_CODES) {
    assert.equal(isDshErrorCode(code), true, code)
    const defaults = DSH_ERROR_DEFAULTS[code]
    assert.equal(typeof defaults.hint, 'string', code)
    assert.ok(defaults.hint.length >= 20 && defaults.hint.trim() === defaults.hint, code)
    assert.ok(/^[A-Z].*\.$/.test(defaults.hint), `${code} hint must be one English sentence`)
    assert.equal(defaults.docUrl, `${DOC_BASE}#${code.toLowerCase()}`, code)
    assert.equal(typeof defaults.retryable, 'boolean', code)
    assert.ok(Number.isInteger(defaults.status) && defaults.status >= 400 && defaults.status <= 599, code)
    // The docs table/section must exist for each anchor target and keep the hint text.
    assert.match(DOCS, new RegExp(`^### ${code}$`, 'm'), `docs/errors.md is missing ### ${code}`)
    assert.ok(DOCS.includes(defaults.hint), `docs/errors.md is missing the ${code} hint`)
    assert.ok(DOCS.includes('`' + code + '`'), `docs/errors.md is missing the ${code} table row`)
  }
  assert.equal(isDshErrorCode('private'), false)
  assert.equal(isDshErrorCode('UPLOAD_FAILED'), false)
  assert.equal(isDshErrorCode(undefined), false)
  assert.equal(isDshErrorCode(''), false)
})

test('AppError is the same class as DshError and keeps construction, instanceof, subclassing and messages', () => {
  assert.equal(AppError, DshError)
  const bare = new AppError('DENIED')
  assert.equal(bare.message, 'DENIED')
  assert.equal(bare.code, 'DENIED')
  assert.equal(bare.name, 'DshError')
  assert.ok(bare instanceof AppError)
  assert.ok(bare instanceof DshError)
  assert.ok(bare instanceof Error)
  assert.equal(bare.hint, DSH_ERROR_DEFAULTS.DENIED.hint)
  assert.equal(bare.docUrl, DSH_ERROR_DEFAULTS.DENIED.docUrl)
  assert.equal(bare.status, 403)
  assert.equal(bare.retryable, false)

  const detailed = new DshError('INVALID_INPUT', 'field limit')
  assert.equal(detailed.message, 'INVALID_INPUT · field limit')
  assert.equal(detailed.detail, 'field limit')
  assert.equal(detailed.hint, DSH_ERROR_DEFAULTS.INVALID_INPUT.hint)
  assert.equal(bare.detail, undefined)

  class Special extends AppError {
    constructor() {
      super('REVISION_CONFLICT', 'stale')
    }
  }
  const special = new Special()
  assert.ok(special instanceof Special)
  assert.ok(special instanceof AppError)
  assert.ok(special instanceof DshError)
  assert.equal(special.code, 'REVISION_CONFLICT')
  assert.equal(special.status, 409)
  assert.equal(new DshError('TENANT_BUSY').retryable, true)
  assert.equal(new DshError('TIMEOUT').retryable, true)
  assert.equal(new DshError('MODEL_UNAVAILABLE').retryable, true)
  assert.equal(new DshError('RUNTIME_FAILED').retryable, true)
  for (const code of ['INVALID_INPUT', 'DENIED', 'ABORTED', 'QUOTA_EXCEEDED', 'UNAUTHORIZED']) {
    assert.equal(new DshError(code).retryable, false, code)
  }
})

test('constructor options override defaults, invalid overrides fall back, and cause stays out of message', () => {
  const cause = new Error('private upstream body')
  const error = new DshError('DENIED', 'grant missing', {
    hint: 'Ask an administrator for the billing role.',
    docUrl: 'https://example.invalid/errors#denied',
    retryable: true,
    requestId: 'req-9',
    status: 401,
    cause,
  })
  assert.equal(error.hint, 'Ask an administrator for the billing role.')
  assert.equal(error.docUrl, 'https://example.invalid/errors#denied')
  assert.equal(error.retryable, true)
  assert.equal(error.requestId, 'req-9')
  assert.equal(error.status, 401)
  assert.equal(error.cause, cause)
  assert.equal(error.message, 'DENIED · grant missing')
  assert.equal(error.message.includes('private upstream body'), false)
  assert.equal(DSH_ERROR_DEFAULTS.DENIED.hint.startsWith('The authenticated'), true, 'defaults are not mutated')

  const fallback = new DshError('INVALID_INPUT', undefined, {
    hint: '   ',
    docUrl: '',
    retryable: 'yes',
    requestId: '',
    status: 200,
  })
  assert.equal(fallback.hint, DSH_ERROR_DEFAULTS.INVALID_INPUT.hint)
  assert.equal(fallback.docUrl, DSH_ERROR_DEFAULTS.INVALID_INPUT.docUrl)
  assert.equal(fallback.retryable, false)
  assert.equal(fallback.status, 400)
  assert.equal(fallback.requestId, undefined)

  const overriddenStatusIsKept = new DshError('TENANT_BUSY', undefined, { status: 503 })
  assert.equal(overriddenStatusIsKept.status, 503)

  // Unknown codes still construct for compatibility and never gain a docs anchor.
  const unknown = new AppError('LEGACY_CODE', 'from 0.12')
  assert.equal(unknown.code, 'LEGACY_CODE')
  assert.equal(unknown.message, 'LEGACY_CODE · from 0.12')
  assert.equal(isDshErrorCode(unknown.code), false)
  assert.equal(unknown.status, 500)
  assert.equal(unknown.docUrl, DOC_BASE)
  assert.equal(unknown.retryable, false)
})

test('gateway maps every unified code to its default HTTP status without leaking details', async () => {
  const gateway = {
    async search(_session, query) {
      if (query === 'plain-error') throw new Error('private body')
      if (query === 'unknown-code') throw new AppError('LEGACY_CODE', 'private detail')
      throw new AppError(query, 'private detail')
    },
  }
  const server = createServer(createHttpHandler(gateway, { timeoutMs: 10_000 })).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const base = 'http://127.0.0.1:' + server.address().port
    const post = (query) =>
      fetch(base + '/v1/search', {
        method: 'POST',
        headers: {
          authorization: 'Bearer test-session',
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ query }),
      })

    for (const code of DSH_ERROR_CODES) {
      const response = await post(code)
      assert.equal(response.status, DSH_ERROR_DEFAULTS[code].status, code)
      assert.deepEqual(await response.json(), { error: { code } }, code)
    }

    const plain = await post('plain-error')
    assert.equal(plain.status, 500)
    assert.deepEqual(await plain.json(), { error: { code: 'RUNTIME_FAILED' } })
    const unknown = await post('unknown-code')
    assert.equal(unknown.status, 500)
    assert.deepEqual(await unknown.json(), { error: { code: 'RUNTIME_FAILED' } })
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('ClientError shares the model, accepts every unified server code, and rejects unknown server codes', async () => {
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const input = JSON.parse(body || '{}').input
    res.writeHead(400, {
      'content-type': 'application/json',
      'x-request-id': 'req-client-1',
    })
    res.end(JSON.stringify({ error: { code: input === 'unknown-code' ? 'LEGACY_CODE' : input } }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const client = createClient({
      mode: 'run',
      baseURL: 'http://127.0.0.1:' + server.address().port,
      token: () => 'session-token',
    })
    for (const code of DSH_ERROR_CODES) {
      await assert.rejects(client.run(code), (error) => {
        assert.ok(error instanceof ClientError, code)
        assert.ok(error instanceof DshError, code)
        assert.ok(error instanceof AppError, code)
        assert.equal(error.name, 'ClientError', code)
        assert.equal(error.code, code, code)
        assert.equal(error.message, code, code)
        assert.equal(error.status, 400, 'response status overrides the default status')
        assert.equal(error.requestId, 'req-client-1', code)
        assert.equal(error.hint, DSH_ERROR_DEFAULTS[code].hint, code)
        assert.equal(error.docUrl, DSH_ERROR_DEFAULTS[code].docUrl, code)
        assert.equal(error.retryable, DSH_ERROR_DEFAULTS[code].retryable, code)
        return true
      })
    }
    await assert.rejects(client.run('unknown-code'), (error) => {
      assert.equal(error.code, 'INVALID_RESPONSE')
      assert.ok(error instanceof ClientError)
      return true
    })
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }

  const local = new ClientError('INVALID_INPUT')
  assert.equal(local.name, 'ClientError')
  assert.equal(local.message, 'INVALID_INPUT')
  assert.equal(local.status, 400)
  assert.equal(local.hint, DSH_ERROR_DEFAULTS.INVALID_INPUT.hint)
  assert.equal(local.requestId, undefined)
  const clientOnly = new ClientError('UPLOAD_FAILED')
  assert.equal(clientOnly.code, 'UPLOAD_FAILED')
  assert.equal(isDshErrorCode(clientOnly.code), false)
  assert.ok(clientOnly.hint.length > 0)
  assert.equal(clientOnly.docUrl, DOC_BASE)
})

test('details and causes never appear in hint or docUrl', () => {
  const secret = 'sk-live-should-not-leak'
  for (const code of DSH_ERROR_CODES) {
    const error = new AppError(code, secret, { cause: new Error(secret) })
    assert.equal(error.message.includes(secret), true, 'detail stays in the message')
    assert.equal(error.hint.includes(secret), false, code)
    assert.equal(error.docUrl.includes(secret), false, code)
    assert.equal(error.hint.includes('sk-live'), false, code)
    assert.equal(error.docUrl.includes('sk-live'), false, code)
    assert.equal(error.status, DSH_ERROR_DEFAULTS[code].status, code)
  }
})
