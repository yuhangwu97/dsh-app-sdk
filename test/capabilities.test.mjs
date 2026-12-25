import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createCapabilityRuntime,
  disableCapabilityTool,
  enableCapabilityTool,
  isCapabilityAllowed,
  isCapabilityExposed,
  parseCapabilityPolicy,
  readCapabilityPolicy,
  writeCapabilityPolicy,
} from '../dist/capabilities/index.js'
import { AppError } from '../dist/contracts/errors.js'
import { createAgent } from '../dist/index.js'

const tenant = { tenant: 'shop', user: 'lin' }
const tool = (name, extra = {}) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, readOnly: false, ...extra })

function fakeProvider(id, source, tools, invoke) {
  let closed = false
  return {
    id,
    source,
    version: '1.0.0',
    async describe() {
      return { tools, blocked: [], health: { state: 'ready' } }
    },
    async invoke(name, args) {
      return invoke ? invoke(name, args) : name + ':' + JSON.stringify(args)
    },
    async close() {
      closed = true
    },
    get closed() {
      return closed
    },
  }
}

test('capability policy defaults: native read-only tools allowed, plugin tools require an allowlist', () => {
  const policy = { version: 1 }
  assert.equal(isCapabilityAllowed(policy, { name: 'web_search', source: 'native', readOnly: true }, tenant), true)
  assert.equal(isCapabilityAllowed(policy, { name: 'evaluate_expression', source: 'dsh-plugin', readOnly: false }, tenant), false)
  assert.equal(isCapabilityAllowed(policy, { name: 'web_search', source: 'native', readOnly: true }, tenant, 'returns'), true)
  assert.equal(isCapabilityExposed(policy, { name: 'web_search', source: 'native', readOnly: true }), true)
  assert.equal(isCapabilityExposed(policy, { name: 'evaluate_expression', source: 'dsh-plugin', readOnly: false }), false)
})

test('capability policy allow/deny precedence: explicit denies win, app allow replaces tenant allow', () => {
  const policy = parseCapabilityPolicy({
    version: 1,
    deny: ['banned'],
    tenants: {
      shop: {
        allow: ['evaluate_expression'],
        deny: ['blocked'],
        apps: {
          returns: { allow: ['read_order'] },
          strict: { deny: ['evaluate_expression'] },
        },
      },
    },
  })
  const plugin = name => ({ name, source: 'dsh-plugin', readOnly: false })
  assert.equal(isCapabilityAllowed(policy, plugin('evaluate_expression'), tenant), true)
  assert.equal(isCapabilityAllowed(policy, plugin('evaluate_expression'), tenant, 'returns'), false)
  assert.equal(isCapabilityAllowed(policy, plugin('read_order'), tenant, 'returns'), true)
  assert.equal(isCapabilityAllowed(policy, plugin('read_order'), tenant), false)
  assert.equal(isCapabilityAllowed(policy, plugin('evaluate_expression'), tenant, 'strict'), false)
  assert.equal(isCapabilityAllowed(policy, plugin('blocked'), tenant), false)
  assert.equal(isCapabilityAllowed(policy, plugin('banned'), tenant), false)
  assert.equal(isCapabilityAllowed(policy, { name: 'web_search', source: 'native', readOnly: true }, tenant, 'strict'), true)
  assert.equal(isCapabilityAllowed(policy, { name: 'web_fetch', source: 'native', readOnly: true }, { tenant: 'other', user: 'x' }), true)
  assert.equal(isCapabilityAllowed(policy, plugin('evaluate_expression'), { tenant: 'other', user: 'x' }), false)
})

test('enable/disable capability tools update tenant and app scopes and deny native tools', () => {
  let policy = { version: 1 }
  policy = enableCapabilityTool(policy, 'evaluate_expression', 'shop')
  assert.equal(isCapabilityAllowed(policy, { name: 'evaluate_expression', source: 'dsh-plugin', readOnly: false }, tenant), true)
  policy = disableCapabilityTool(policy, 'evaluate_expression', 'shop')
  assert.equal(isCapabilityAllowed(policy, { name: 'evaluate_expression', source: 'dsh-plugin', readOnly: false }, tenant), false)
  policy = enableCapabilityTool(policy, 'evaluate_expression', 'shop', 'returns')
  assert.equal(isCapabilityAllowed(policy, { name: 'evaluate_expression', source: 'dsh-plugin', readOnly: false }, tenant, 'returns'), true)
  assert.equal(isCapabilityAllowed(policy, { name: 'evaluate_expression', source: 'dsh-plugin', readOnly: false }, tenant), false)
  policy = disableCapabilityTool(policy, 'web_search', 'shop', 'returns')
  assert.equal(isCapabilityAllowed(policy, { name: 'web_search', source: 'native', readOnly: true }, tenant, 'returns'), false)
  assert.equal(isCapabilityAllowed(policy, { name: 'web_search', source: 'native', readOnly: true }, tenant), true)
  assert.throws(() => enableCapabilityTool(policy, 'bad tool', 'shop'), e => e instanceof AppError && e.code === 'INVALID_INPUT')
  assert.throws(() => parseCapabilityPolicy({ version: 1, unknown: true }), e => e instanceof AppError && e.code === 'INVALID_INPUT')
  assert.throws(() => parseCapabilityPolicy({ version: 2 }), e => e instanceof AppError && e.code === 'INVALID_INPUT')
  assert.throws(() => parseCapabilityPolicy({ version: 1, tenants: { shop: { allow: ['x; DROP'] } } }), e => e instanceof AppError && e.code === 'INVALID_INPUT')
})

test('policy files: missing is empty, invalid/oversized/symlink fail closed, writes are atomic and bounded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cap-policy-'))
  try {
    const file = join(dir, 'dsh.capabilities.json')
    assert.deepEqual(await readCapabilityPolicy(file), { version: 1 })
    const saved = await writeCapabilityPolicy(file, enableCapabilityTool({ version: 1 }, 'evaluate_expression', 'shop'))
    assert.equal(saved.tenants.shop.allow[0], 'evaluate_expression')
    assert.equal((await readCapabilityPolicy(file)).tenants.shop.allow[0], 'evaluate_expression')
    await writeFile(file, '{"version":1,"tenants":{"shop":{"allow":["ok"]}},"extra":1}', { mode: 0o600 })
    await assert.rejects(readCapabilityPolicy(file), e => e instanceof AppError && e.code === 'INVALID_INPUT')
    await writeFile(file, 'not json', { mode: 0o600 })
    await assert.rejects(readCapabilityPolicy(file), e => e instanceof AppError && e.code === 'INVALID_INPUT')
    await writeFile(file, JSON.stringify({ version: 1, deny: Array.from({ length: 300 }, (_, i) => 't' + i) }), { mode: 0o600 })
    await assert.rejects(readCapabilityPolicy(file), e => e instanceof AppError && e.code === 'INVALID_INPUT')
    await writeFile(file, Buffer.alloc(300 * 1024, 32), { mode: 0o600 })
    await assert.rejects(readCapabilityPolicy(file), e => e instanceof AppError && e.code === 'INVALID_INPUT')
    await rm(file)
    const link = join(dir, 'link.json')
    await writeFile(join(dir, 'target.json'), '{"version":1}', { mode: 0o600 })
    await symlink(join(dir, 'target.json'), link)
    await assert.rejects(readCapabilityPolicy(link), e => e instanceof AppError && e.code === 'INVALID_INPUT')
    await assert.rejects(writeCapabilityPolicy(link, { version: 1 }), e => e instanceof AppError && e.code === 'INVALID_INPUT')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('runtime: native read-only tools exposed by default; plugin tools only after allowlisting; app scope binds', async () => {
  const native = fakeProvider('native', 'native', [tool('web_search', { readOnly: true }), tool('write_native')])
  const dsh = fakeProvider('dsh-plugins', 'dsh-plugin', [tool('evaluate_expression')])
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [native, dsh],
    policy: enableCapabilityTool(enableCapabilityTool({ version: 1 }, 'evaluate_expression', 'shop'), 'write_native', 'shop'),
  })
  assert.deepEqual(runtime.tools.map(t => t.name).sort(), ['evaluate_expression', 'web_search', 'write_native'])
  assert.deepEqual(runtime.toolsFor({ tenant: 'shop' }).map(t => t.name).sort(), ['evaluate_expression', 'web_search', 'write_native'])
  assert.deepEqual(runtime.toolsFor({ tenant: 'other' }).map(t => t.name).sort(), ['web_search'])
  const runtimeApp = await createCapabilityRuntime({
    web: false,
    providers: [native, dsh],
    app: 'returns',
    policy: { version: 1, tenants: { shop: { allow: ['evaluate_expression'], apps: { returns: { allow: ['write_native'] }, strict: { deny: ['write_native'] } } } } },
  })
  assert.deepEqual(runtimeApp.tools.map(t => t.name).sort(), ['web_search', 'write_native'])
  const search = runtime.tools.find(t => t.name === 'web_search')
  const context = { principal: tenant, signal: new AbortController().signal }
  assert.equal(await search.invoke({}, context), 'web_search:{}')
  assert.equal(await search.invoke({}, { ...context, principal: { tenant: 'other', user: 'x' } }), 'web_search:{}')
  // write_native is allowlisted for shop but not for other tenants
  const write = runtime.tools.find(t => t.name === 'write_native')
  assert.equal(await write.invoke({}, context), 'write_native:{}')
  await assert.rejects(write.invoke({}, { ...context, principal: { tenant: 'other', user: 'x' } }), e => e instanceof AppError && e.code === 'DENIED')
  await assert.rejects(write.invoke({}, { ...context, principal: { tenant: 'other', user: 'x' } }), e => e.code === 'DENIED')
  await runtime.close()
  await runtimeApp.close()
})

test('runtime: blocked tools, collisions, unsupported schemas and invalid names stay unexposed', async () => {
  const first = fakeProvider('first', 'native', [tool('dup', { readOnly: true }), tool('ok', { readOnly: true })])
  const second = {
    id: 'second',
    source: 'dsh-plugin',
    version: '1',
    async describe() {
      return {
        tools: [
          tool('dup'),
          { name: 'bad_schema', description: 'bad', inputSchema: { type: 'object', properties: { x: { type: 'string', oneOf: [{ const: 'a' }] } } }, readOnly: false },
          { name: 'open', description: 'open', inputSchema: { type: 'object', properties: {}, additionalProperties: true }, readOnly: false },
          tool('fine'),
        ],
        blocked: [{ name: 'preblocked', reason: 'declared blocked' }],
        health: { state: 'degraded', code: 'partial' },
      }
    },
    async invoke(name) {
      return 'second:' + name
    },
  }
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [first, second],
    policy: { version: 1, tenants: { shop: { allow: ['second_dup', 'bad_schema', 'open', 'fine', 'preblocked'] } } },
  })
  const list = await runtime.list()
  assert.equal(list[0].tools.length, 2)
  assert.deepEqual(list[1].tools.map(t => t.name).sort(), ['fine', 'second_dup'])
  assert.equal(list[1].tools.find(t => t.name === 'second_dup').originalName, 'dup')
  assert.equal(list[1].tools.find(t => t.name === 'second_dup').origin, 'second')
  assert.deepEqual(list[1].blocked.map(b => b.name).sort(), ['bad_schema', 'open', 'preblocked'])
  assert.equal(list[1].health.state, 'degraded')
  assert.deepEqual(runtime.tools.map(t => t.name).sort(), ['dup', 'fine', 'ok', 'second_dup'])
  const fine = runtime.tools.find(t => t.name === 'fine')
  assert.equal(await fine.invoke({}, { principal: tenant, signal: new AbortController().signal }), 'second:fine')
  // The colliding plugin tool keeps its original invoke name behind a deterministic host alias.
  const aliased = runtime.tools.find(t => t.name === 'second_dup')
  assert.equal(await aliased.invoke({}, { principal: tenant, signal: new AbortController().signal }), 'second:dup')
  assert.equal(await runtime.call('second_dup', {}, { tenant: 'shop', user: 'lin' }), 'second:dup')
  await assert.rejects(runtime.call('second_dup', {}, { tenant: 'other', user: 'lin' }), e => e.code === 'DENIED')
  await assert.rejects(runtime.call('bad_schema', {}, { tenant: 'shop', user: 'lin' }), e => e.code === 'DENIED')
  await assert.rejects(createCapabilityRuntime({ web: false, providers: [fakeProvider('x', 'native', []), fakeProvider('x', 'native', [])] }), e => e.code === 'INVALID_INPUT')
  await runtime.close()
})

test('runtime: colliding plugin tools get deterministic host aliases from origin and original name', async () => {
  const web = fakeProvider('web', 'native', [tool('web_search', { readOnly: true })])
  const first = fakeProvider('coexist', 'dsh-plugin', [{ ...tool('web_search'), origin: 'acme.crm/v2' }])
  const second = fakeProvider('other', 'dsh-plugin', [{ ...tool('web_search'), origin: 'other' }])
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [web, first, second],
    policy: { version: 1, tenants: { shop: { allow: ['acme_crm_v2_web_search', 'other_web_search'] } } },
  })
  try {
    assert.deepEqual(runtime.tools.map(t => t.name).sort(), ['acme_crm_v2_web_search', 'other_web_search', 'web_search'])
    const list = await runtime.list()
    assert.deepEqual(list[1].tools.map(t => t.name), ['acme_crm_v2_web_search'])
    assert.equal(list[1].tools[0].originalName, 'web_search')
    assert.equal(list[1].tools[0].origin, 'acme.crm/v2')
    assert.deepEqual(list[2].tools.map(t => t.name), ['other_web_search'])
    assert.equal(list[2].tools[0].originalName, 'web_search')
    assert.equal(list[2].tools[0].origin, 'other')
    assert.equal(await runtime.call('web_search', {}, { tenant: 'shop', user: 'lin' }), 'web_search:{}')
    assert.equal(await runtime.call('acme_crm_v2_web_search', {}, { tenant: 'shop', user: 'lin' }), 'web_search:{}')
    assert.equal(await runtime.call('other_web_search', {}, { tenant: 'shop', user: 'lin' }), 'web_search:{}')
    await assert.rejects(runtime.call('acme_crm_v2_web_search', {}, { tenant: 'other', user: 'lin' }), e => e.code === 'DENIED')
    assert.equal(await runtime.call('web_search', {}, { tenant: 'other', user: 'lin' }), 'web_search:{}')
  } finally {
    await runtime.close()
  }
  // Duplicate names inside one provider continue to alias deterministically with a numeric suffix.
  const dups = fakeProvider('dups', 'dsh-plugin', [tool('ping'), tool('ping'), tool('ping')])
  const dupRuntime = await createCapabilityRuntime({
    web: false,
    providers: [dups],
    policy: { version: 1, tenants: { shop: { allow: ['ping', 'dups_ping', 'dups_ping_2'] } } },
  })
  try {
    assert.deepEqual(dupRuntime.tools.map(t => t.name).sort(), ['dups_ping', 'dups_ping_2', 'ping'])
    assert.equal(await dupRuntime.call('dups_ping_2', {}, { tenant: 'shop', user: 'lin' }), 'ping:{}')
  } finally {
    await dupRuntime.close()
  }
})

test('runtime: argument validation, authorization hook, deny, output bounds and provider failure mapping', async () => {
  const seen = []
  const schema = {
    type: 'object',
    properties: { query: { type: 'string' }, count: { type: 'integer', enum: [1, 2] } },
    required: ['query'],
    additionalProperties: false,
  }
  const provider = {
    id: 'dsh-plugins',
    source: 'dsh-plugin',
    version: '1',
    async describe() {
      return { tools: [{ name: 'lookup', description: 'lookup', inputSchema: schema, readOnly: false }], blocked: [], health: { state: 'ready' } }
    },
    async invoke(name, args) {
      seen.push(args)
      if (args.query === 'boom') throw new AppError('TOOL_FAILED', 'lookup')
      if (args.query === 'big') return 'x'.repeat(70_000)
      return 'ok'
    },
  }
  let allowHook = true
  const runtime = await createCapabilityRuntime({
    web: false,
    providers: [provider],
    policy: enableCapabilityTool({ version: 1 }, 'lookup', 'shop'),
    authorize: principal => {
      if (!allowHook && principal.tenant === 'shop') return false
      return true
    },
  })
  const lookup = runtime.tools.find(t => t.name === 'lookup')
  const call = args => lookup.invoke(args, { principal: tenant, signal: new AbortController().signal })
  await assert.rejects(call({}), e => e instanceof AppError && e.code === 'INVALID_INPUT')
  await assert.rejects(call({ query: 'x', extra: 1 }), e => e.code === 'INVALID_INPUT')
  await assert.rejects(call({ query: 'x', count: 3 }), e => e.code === 'INVALID_INPUT')
  await assert.rejects(call('not object'), e => e.code === 'INVALID_INPUT')
  assert.equal(await call({ query: 'hi' }), 'ok')
  assert.equal(await runtime.call('lookup', { query: 'hi', count: 2 }, { tenant: 'shop', user: 'lin' }), 'ok')
  await assert.rejects(runtime.call('lookup', { query: 'hi' }, { tenant: 'other', user: 'lin' }), e => e.code === 'DENIED')
  await assert.rejects(runtime.call('missing', {}, { tenant: 'shop', user: 'lin' }), e => e.code === 'DENIED')
  allowHook = false
  await assert.rejects(call({ query: 'hi' }), e => e.code === 'DENIED')
  allowHook = true
  await assert.rejects(call({ query: 'boom' }), e => e.code === 'TOOL_FAILED')
  const big = await call({ query: 'big' })
  assert.ok(Buffer.byteLength(big, 'utf8') <= 63_000)
  assert.ok(big.endsWith('\n…[truncated]'))
  assert.ok(seen.every(args => args && typeof args === 'object'))
  await runtime.close()
})

test('runtime: DSH plugin adoption through the warm worker (calculator fixture)', async () => {
  const policy = enableCapabilityTool({ version: 1 }, 'evaluate_expression', 'local')
  const runtime = await createCapabilityRuntime({ web: false, plugins: 'examples/plugins.json', dshPlugins: { readOnlyPlugins: ['calculator'] }, policy })
  try {
    const list = await runtime.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].source, 'dsh-plugin')
    assert.equal(list[0].health.state, 'ready')
    assert.ok(list[0].tools.some(tool => tool.name === 'evaluate_expression'))
    assert.equal(runtime.tools.some(tool => tool.name === 'evaluate_expression'), true)
    const first = await runtime.call('evaluate_expression', { expression: '17*23' }, { tenant: 'local', user: 'cli' })
    assert.equal(first, '17*23 = 391')
    const started = performance.now()
    const second = await runtime.call('evaluate_expression', { expression: '2+2' }, { tenant: 'local', user: 'cli' })
    const elapsed = Math.round(performance.now() - started)
    assert.equal(second, '2+2 = 4')
    assert.ok(elapsed < 3000, `warm call took ${elapsed}ms`)
    await assert.rejects(runtime.call('evaluate_expression', { expression: '1+1' }, { tenant: 'other', user: 'cli' }), e => e.code === 'DENIED')
    await assert.rejects(runtime.call('evaluate_expression', { nope: 1 }, { tenant: 'local', user: 'cli' }), e => e.code === 'INVALID_INPUT')
  } finally {
    await runtime.close()
  }
})

test('runtime: capability tools run inside createAgent with policy applied per principal', async () => {
  const provider = {
    id: 'dsh-plugins',
    source: 'dsh-plugin',
    version: '1',
    async describe() {
      return {
        tools: [{ name: 'lookup', description: 'lookup', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false }, readOnly: false }],
        blocked: [],
        health: { state: 'ready' },
      }
    },
    async invoke(name, args) {
      return 'lookup:' + args.q
    },
  }
  const runtime = await createCapabilityRuntime({ web: false, providers: [provider], policy: enableCapabilityTool({ version: 1 }, 'lookup', 'shop') })
  try {
    let calls = 0
    const agent = createAgent({
      model: { script: (_request, turn) => { calls += 1; return turn === 0 ? { tool: 'lookup', args: { q: 'abc' } } : 'done' } },
      tools: runtime.tools,
    })
    const result = await agent.run('look up', { tenant: 'shop', user: 'lin' })
    assert.equal(result.text, 'done')
    assert.equal(calls, 2)
    assert.deepEqual(result.executedTools, ['lookup'])
    await assert.rejects(agent.run('look up', { tenant: 'other', user: 'lin' }), e => e instanceof AppError && e.code === 'DENIED')
  } finally {
    await runtime.close()
  }
})

test('runtime: missing DSH manifest fails closed', async () => {
  await assert.rejects(createCapabilityRuntime({ web: false, plugins: 'examples/does-not-exist.json' }))
})
