import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { AppError, createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { wrapTool } from '@yuhangwu97/dsh-app-sdk/runtime'
import {
  REDACTED_MASK_LITERAL,
  createFieldMaskingPolicy,
  fieldMasking,
  maskObject,
  maskValue,
  policyFingerprint,
  verifyPolicyFingerprint,
} from '@yuhangwu97/dsh-app-sdk/governance'

const owner = { tenant: 'acme', user: 'alice' }
const ctx = (principal = owner, signal = new AbortController().signal) => ({ principal, signal })

function toolOf(name, invoke, extra = {}) {
  return { name, description: name + ' tool', parameters: {}, invoke, ...extra }
}

function sha256Hex(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

test('createFieldMaskingPolicy supports redact, mask_keep_tail, keep_tail, hash, and drop recursively without mutating input', () => {
  const policy = createFieldMaskingPolicy([
    { field: 'password', action: 'redact' },
    { field: 'phone', action: 'mask_keep_tail', keepTail: 4 },
    { field: 'customer.email', action: 'hash' },
    { field: 'internalNote', action: 'drop' },
    { field: 'items.card', action: 'keep_tail', keepTail: 4 },
  ])

  assert.equal(Object.isFrozen(policy), true)
  assert.equal(Object.isFrozen(policy.rules), true)

  const original = {
    id: 'ord-1',
    password: 'super-secret-password',
    phone: '13800138000',
    email: 'public@example.com', // does not match customer.email
    internalNote: 'do not expose',
    customer: {
      name: 'Alice',
      email: 'alice@example.com',
      phone: '010-88881234',
    },
    items: [
      { sku: 'A1', card: '4111111111114242', internalNote: 'drop-me' },
      { sku: 'B2', card: '1234', password: 'nested-password' },
    ],
  }
  const snapshot = structuredClone(original)

  const masked = policy.maskObject(original)

  // Original input is completely unmutated.
  assert.deepEqual(original, snapshot)

  assert.equal(masked.id, 'ord-1')
  assert.equal(masked.password, REDACTED_MASK_LITERAL)
  assert.equal(masked.phone, '*******8000')
  assert.equal(masked.email, 'public@example.com')
  assert.equal('internalNote' in masked, false)

  assert.equal(masked.customer.name, 'Alice')
  assert.equal(masked.customer.email, 'sha256:' + sha256Hex('alice@example.com'))
  assert.equal(masked.customer.phone, '********1234')

  assert.deepEqual(masked.items, [
    { sku: 'A1', card: '************4242' },
    { sku: 'B2', card: '****', password: REDACTED_MASK_LITERAL },
  ])

  // Standalone maskObject / maskValue produce identical results with policy or raw rule array.
  assert.deepEqual(maskObject(policy, original), masked)
  assert.deepEqual(maskObject(policy.rules, original), masked)
  assert.deepEqual(maskValue(policy, original), masked)
  assert.deepEqual(maskValue(policy.rules, [original]), [masked])
})

test('mask_keep_tail handles Unicode runes, short strings, keepTail=0, null/undefined, and numbers', () => {
  const policy = createFieldMaskingPolicy(
    { field: 'cn', action: 'mask_keep_tail', keepTail: 2 },
    { field: 'emoji', action: 'mask_keep_tail', keepTail: 1 },
    { field: 'zero', action: 'mask_keep_tail', keepTail: 0 },
    { field: 'num', action: 'mask_keep_tail', keepTail: 3 },
    { field: 'nil', action: 'mask_keep_tail', keepTail: 4 },
    { field: 'undef', action: 'mask_keep_tail', keepTail: 4 },
  )

  const result = policy.maskObject({
    cn: '张三李四',
    emoji: '😀😁😂',
    zero: 'secret',
    num: 987654,
    nil: null,
    undef: undefined,
  })

  assert.equal(result.cn, '**李四')
  assert.equal(result.emoji, '**😂')
  assert.equal(result.zero, REDACTED_MASK_LITERAL)
  assert.equal(result.num, '***654')
  assert.equal(result.nil, REDACTED_MASK_LITERAL)
  assert.equal(result.undef, REDACTED_MASK_LITERAL)
})

test('hash action hashes strings as raw UTF-8 and structured values canonically (key-order independent)', () => {
  const policy = createFieldMaskingPolicy({ rules: [{ field: 'payload', action: 'hash' }] })

  const m1 = policy.maskObject({ payload: { b: 2, a: 1 } })
  const m2 = policy.maskObject({ payload: { a: 1, b: 2 } })
  assert.equal(m1.payload, m2.payload)
  assert.equal(m1.payload, 'sha256:' + sha256Hex('{"a":1,"b":2}'))

  const mStr = policy.maskObject({ payload: 'hello' })
  assert.equal(mStr.payload, 'sha256:' + sha256Hex('hello'))
})

test('rule ordering is first-match-wins and primitives pass through maskValue unchanged', () => {
  const policy = createFieldMaskingPolicy([
    { field: 'user.secret', action: 'hash' },
    { field: 'secret', action: 'redact' },
  ])

  const masked = policy.maskObject({
    secret: 'top',
    user: { secret: 'nested' },
  })

  assert.equal(masked.secret, REDACTED_MASK_LITERAL)
  assert.equal(masked.user.secret, 'sha256:' + sha256Hex('nested'))

  assert.equal(policy.maskValue(null), null)
  assert.equal(policy.maskValue(undefined), undefined)
  assert.equal(policy.maskValue('plain'), 'plain')
  assert.equal(policy.maskValue(42), 42)
  assert.equal(policy.maskValue(true), true)
})

test('createFieldMaskingPolicy and maskObject validate inputs and reject circular references', () => {
  for (const bad of [
    [{ field: '', action: 'redact' }],
    [{ field: '   ', action: 'redact' }],
    [{ field: 'a\u0000b', action: 'redact' }],
    [{ field: 'phone', action: 'unknown' }],
    [{ field: 'phone', action: 'mask_keep_tail', keepTail: -1 }],
    [{ field: 'phone', action: 'mask_keep_tail', keepTail: 1.5 }],
    [{ field: 'phone', action: 'redact', extra: true }],
    { rules: 'not-an-array' },
    { rules: [], extra: true },
    null,
  ]) {
    assert.throws(() => createFieldMaskingPolicy(bad), { code: 'INVALID_INPUT' })
  }

  const policy = createFieldMaskingPolicy([{ field: 'x', action: 'redact' }])
  assert.throws(() => policy.maskObject('not-an-object'), { code: 'INVALID_INPUT' })
  assert.throws(() => policy.maskObject([1, 2, 3]), { code: 'INVALID_INPUT' })
  assert.throws(() => maskObject(policy, null), { code: 'INVALID_INPUT' })

  const cyclic = { a: 1 }
  cyclic.self = cyclic
  assert.throws(() => policy.maskObject(cyclic), { code: 'INVALID_INPUT' })
})

test('policyFingerprint is deterministic, canonical (matches Go SHA-256 JSON), and verifyPolicyFingerprint fails closed', () => {
  const fp1 = policyFingerprint({ b: 2, a: 1 }, 'v1', [3, 4])
  const fp2 = policyFingerprint({ a: 1, b: 2 }, 'v1', [3, 4])
  assert.equal(fp1, fp2)
  assert.equal(fp1.length, 64)
  assert.match(fp1, /^[0-9a-f]{64}$/)
  // Exact match with Go PolicyFingerprint(map[string]any{"b":2,"a":1}, "v1", []any{3,4}):
  assert.equal(fp1, sha256Hex('[{"a":1,"b":2},"v1",[3,4]]'))

  // Empty parts matches Go PolicyFingerprint() -> sha256("[]").
  assert.equal(policyFingerprint(), sha256Hex('[]'))

  // Different content produces different fingerprint.
  const fp3 = policyFingerprint({ a: 1, b: 3 }, 'v1', [3, 4])
  assert.notEqual(fp1, fp3)

  // Fingerprinting a FieldMaskingPolicy serializes its rules cleanly.
  const pA = createFieldMaskingPolicy([{ field: 'ssn', action: 'redact' }])
  const pB = createFieldMaskingPolicy([{ action: 'redact', field: 'ssn' }])
  assert.equal(policyFingerprint(pA), policyFingerprint(pB))

  // Verification succeeds on exact match.
  assert.doesNotThrow(() => verifyPolicyFingerprint(fp1, fp2))

  // Verification fails closed with AppError('DENIED') on mismatch or empty values.
  for (const [expected, actual] of [
    ['', fp1],
    ['   ', fp1],
    [fp1, ''],
    [fp1, '   '],
    [fp1, fp3],
    [fp1, fp1.slice(0, -1) + (fp1.endsWith('0') ? '1' : '0')],
    [fp1, fp1 + 'a'],
  ]) {
    assert.throws(
      () => verifyPolicyFingerprint(expected, actual),
      (err) => err instanceof AppError && err.code === 'DENIED',
    )
  }
})

test('fieldMasking tool middleware masks JSON outputs with wrapTool and leaves plain text untouched', async () => {
  const policy = createFieldMaskingPolicy([
    { field: 'ssn', action: 'mask_keep_tail', keepTail: 4 },
    { field: 'secret', action: 'drop' },
  ])

  const jsonTool = wrapTool(
    toolOf('customers.get', async () =>
      JSON.stringify({ id: 'c1', ssn: '123-45-6789', secret: 'hidden' }),
    ),
    fieldMasking(policy),
  )
  const out = JSON.parse(await jsonTool.invoke({}, ctx()))
  assert.deepEqual(out, { id: 'c1', ssn: '*******6789' })

  const textTool = wrapTool(
    toolOf('notes.read', async () => 'plain text result'),
    fieldMasking({ name: 'mask-notes', policy }),
  )
  assert.equal(await textTool.invoke({}, ctx()), 'plain text result')
})

test('fieldMasking dynamic resolver supports per-principal/tool policies and fails closed on errors or abort', async () => {
  const adminPolicy = createFieldMaskingPolicy([])
  const viewerPolicy = createFieldMaskingPolicy([{ field: 'salary', action: 'redact' }])

  const mw = fieldMasking(async (mwCtx) => {
    if (mwCtx.principal?.user === 'admin') return adminPolicy
    if (mwCtx.tool === 'hr.lookup') return viewerPolicy
    return null
  })

  const hrTool = wrapTool(
    toolOf('hr.lookup', async () => JSON.stringify({ name: 'Bob', salary: 250000 })),
    mw,
  )

  const viewerOut = JSON.parse(await hrTool.invoke({}, ctx({ tenant: 'acme', user: 'viewer' })))
  assert.deepEqual(viewerOut, { name: 'Bob', salary: REDACTED_MASK_LITERAL })

  const adminOut = JSON.parse(await hrTool.invoke({}, ctx({ tenant: 'acme', user: 'admin' })))
  assert.deepEqual(adminOut, { name: 'Bob', salary: 250000 })

  // Resolver error fails closed with DENIED and never invokes the tool.
  let invoked = 0
  const failingResolver = wrapTool(
    toolOf('hr.lookup', async () => {
      invoked++
      return '{"salary":1}'
    }),
    fieldMasking({
      resolve: async () => {
        throw new Error('policy store offline')
      },
    }),
  )
  await assert.rejects(failingResolver.invoke({}, ctx()), { code: 'DENIED' })
  assert.equal(invoked, 0)

  // Resolver returning an invalid non-policy object fails closed with DENIED.
  const badReturn = wrapTool(
    toolOf('hr.lookup', async () => {
      invoked++
      return '{"salary":1}'
    }),
    fieldMasking(() => ({ notAPolicy: true })),
  )
  await assert.rejects(badReturn.invoke({}, ctx()), { code: 'DENIED' })
  assert.equal(invoked, 0)

  // Aborted signal rejects ABORTED before running resolver/tool.
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(hrTool.invoke({}, ctx(owner, controller.signal)), { code: 'ABORTED' })

  // Invalid middleware options fail eagerly with INVALID_INPUT.
  for (const bad of [
    null,
    {},
    { policy: viewerPolicy, resolve: () => viewerPolicy },
    { policy: { fake: true } },
    { resolve: 'not-a-fn' },
    { policy: viewerPolicy, extra: true },
    { name: '', policy: viewerPolicy },
  ]) {
    assert.throws(() => fieldMasking(bad), { code: 'INVALID_INPUT' })
  }
})

test('fieldMasking integrates end-to-end with createAgent so masked tool output reaches the model', async () => {
  const readCustomer = tool({
    name: 'customer_read',
    description: 'Read customer record',
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string(), phone: z.string(), token: z.string() }),
    authorize: () => true,
    async execute({ id }) {
      return { id, phone: '13912345678', token: 'tok_live_secret' }
    },
  })

  const maskedTool = wrapTool(
    readCustomer,
    fieldMasking(
      createFieldMaskingPolicy([
        { field: 'phone', action: 'mask_keep_tail', keepTail: 4 },
        { field: 'token', action: 'drop' },
      ]),
    ),
  )

  let step = 0
  let observedToolResult = ''
  const model = {
    protocol: 'host',
    name: 'scripted-mask-host',
    async step(request) {
      step++
      if (step === 1) return { tool: 'customer_read', args: { id: 'C1' } }
      observedToolResult = request.results[0].result
      return { text: 'Done' }
    },
  }

  const agent = createAgent({ model, tools: [maskedTool] })
  const res = await agent.run('get customer C1', owner)
  assert.equal(res.text, 'Done')
  assert.deepEqual(JSON.parse(observedToolResult), { id: 'C1', phone: '*******5678' })
})
