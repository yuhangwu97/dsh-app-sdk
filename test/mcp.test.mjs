import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { McpServer } from '@modelcontextprotocol/server'
import { AppError, createAgent, mcpTool, z } from '@yuhangwu97/dsh-app-sdk'

const principal = { tenant: 'shop', user: 'kai' }
const input = { id: 'A42' }
const context = { principal, signal: new AbortController().signal }
const reply = {
  structuredContent: { state: 'delivered', internal: 'private-field' },
  content: [{ type: 'text', text: 'private-fallback' }],
  _meta: { note: 'private-metadata' },
}
const policy = {
  name: 'read_order',
  remoteName: 'orders.lookup',
  description: 'Read the delivery state of an authorized order',
  input: z.object({ id: z.string().min(3) }),
  output: z.object({ state: z.string() }),
  authorize: (who, data) => who.tenant === 'shop' && who.user === 'kai' && data.id === 'A42',
}
const make = (callTool, overrides = {}) =>
  mcpTool({ ...policy, client: { callTool }, ...overrides })
const ok = '{"state":"delivered"}'

test('the official v2 client type and inferred Zod arguments fit the published declaration', async () => {
  const { default: ts } = await import('typescript')
  const name = fileURLToPath(new URL('mcp-consumer.mts', import.meta.url))
  const source = `
    import { Client } from '@modelcontextprotocol/client'
    import { mcpTool, z, type BusinessTool } from '@yuhangwu97/dsh-app-sdk'
    declare const client: Client
    const lookup: BusinessTool = mcpTool({
      client, name: 'lookup', remoteName: 'orders.lookup', description: 'Get order status',
      input: z.object({ id: z.string() }), output: z.object({ state: z.string() }),
      authorize(who, args) {
        // @ts-expect-error The schema exposes only id.
        void args.tenant
        return args.id.startsWith(who.tenant)
      },
    })
  `
  const options = {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ['node'],
  }
  const host = ts.createCompilerHost(options)
  const read = host.getSourceFile.bind(host)
  host.getSourceFile = (path, language, ...rest) =>
    path === name ? ts.createSourceFile(name, source, language) : read(path, language, ...rest)
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([name], options, host))
  assert.deepEqual(
    diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')),
    [],
  )
})

test('DSH invokes one approved MCP tool over the official in-memory transport and records its local name', async () => {
  const server = new McpServer({ name: 'orders', version: '1.0.0' })
  const client = new Client({ name: 'support', version: '1.0.0' })
  const calls = []
  server.registerTool(
    policy.remoteName,
    {
      inputSchema: policy.input,
      outputSchema: z.object({ state: z.string(), internal: z.string() }),
    },
    async (args) => {
      calls.push(args)
      return reply
    },
  )
  server.registerTool('orders.unapproved', {}, () => {
    throw Error('unapproved')
  })
  const [left, right] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(right)
    await client.connect(left)
    const lookup = mcpTool({ ...policy, client })
    let messages
    const agent = createAgent({
      tools: [lookup],
      requiredTools: [lookup.name],
      model: {
        script(request, turn) {
          if (turn === 0) return { tool: lookup.name, args: input }
          messages = JSON.stringify(request.messages)
          return 'Order delivered.'
        },
      },
    })
    assert.deepEqual((await agent.ready()).tools, [lookup.name])
    assert.equal(calls.length, 0)
    const result = await agent.run('Check order A42', principal)
    assert.equal(result.text, 'Order delivered.')
    assert.deepEqual(result.receipts, [lookup.name])
    assert.deepEqual(result.executedTools, [lookup.name])
    assert.equal(result.modelCalls, 2)
    assert.deepEqual(calls, [input])
    assert.match(messages, /delivered/)
    assert.doesNotMatch(messages, /private-|orders\.lookup|orders\.unapproved/)
  } finally {
    await Promise.allSettled([client.close(), server.close()])
  }
})

test('explicit mapping, strict inputs and mandatory business permissions precede dispatch', async () => {
  const calls = []
  const client = {
    listTools() {
      throw Error('No discovery')
    },
    async callTool(request, options) {
      assert.equal(this, client)
      assert.equal(options.timeout, 10_000)
      assert.ok(options.signal instanceof AbortSignal)
      calls.push(request)
      return reply
    },
  }
  const settings = { ...policy, client }
  const lookup = mcpTool(settings)
  settings.remoteName = 'other'
  for (const bad of [
    { client: {} },
    { clientVersion: 3 },
    { remoteName: 'bad tool' },
    { remoteName: '' },
    { description: ' ' },
    { timeoutMs: 0 },
    { result: 'automatic' },
    { authorize: null },
    { output: undefined },
    { name: undefined },
  ]) {
    assert.throws(() => mcpTool({ ...settings, ...bad }), { code: 'INVALID_INPUT' })
  }
  for (const bad of [
    { id: 'x' },
    { ...input, tenant: 'shop' },
    { ...input, remoteName: 'other' },
    { id: 'a'.repeat(64_001) },
  ]) {
    await assert.rejects(lookup.invoke(bad, context), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(lookup.invoke({ id: 'A99' }, context), { code: 'DENIED' })
  await assert.rejects(
    lookup.invoke(input, {
      ...context,
      principal: { ...principal, tenant: 'elsewhere' },
    }),
    { code: 'DENIED' },
  )
  await assert.rejects(
    lookup.invoke(input, {
      ...context,
      checkAccess: () => {
        throw new AppError('DENIED')
      },
    }),
    { code: 'DENIED' },
  )
  assert.equal(calls.length, 0)
  assert.equal(await lookup.invoke(input, context), ok)
  assert.deepEqual(calls, [{ name: policy.remoteName, arguments: input }])
})

test('v1 places the signal and timeout in the third argument and never retries', async () => {
  let calls = 0
  const lookup = make(
    async (request, schema, options) => {
      calls++
      assert.deepEqual(request.arguments, input)
      assert.equal(schema, undefined)
      assert.equal(options.timeout, 1200)
      assert.ok(options.signal instanceof AbortSignal)
      return reply
    },
    { clientVersion: 1, timeoutMs: 1200 },
  )
  assert.equal(await lookup.invoke(input, context), ok)
  assert.equal(calls, 1)
})

test('structured, JSON and text modes remain separate and schemas project approved fields', async () => {
  const text = (value) => ({ content: [{ type: 'text', text: value }] })
  const json = text(JSON.stringify(reply.structuredContent))
  const plain = { result: 'text', output: z.string() }
  assert.equal(await make(async () => reply).invoke(input, context), ok)
  assert.equal(await make(async () => json, { result: 'json' }).invoke(input, context), ok)
  assert.equal(await make(async () => text('done'), plain).invoke(input, context), '"done"')
  assert.equal(
    await make(async () => ({ structuredContent: false }), {
      output: z.boolean(),
    }).invoke(input, context),
    'false',
  )
  for (const [response, overrides] of [
    [json],
    [null],
    [{ isError: 'false', ...reply }],
    [{ structuredContent: { state: 1 } }],
    [reply, plain],
    [reply, { result: 'json' }],
    [text('private text'), { result: 'json' }],
    [{ content: [] }, plain],
    [{ content: [...json.content, ...json.content] }, plain],
    [{ content: [{ type: 'image', text: 'private' }] }, plain],
    [text('汉'.repeat(22_000)), plain],
    [text('short'), { ...plain, output: z.string().transform(() => 'x'.repeat(64_001)) }],
  ]) {
    await assert.rejects(make(async () => response, overrides).invoke(input, context), {
      code: 'INVALID_OUTPUT',
    })
  }
})

test('protocol failures and tool errors do not expose server data or retry', async () => {
  for (const fail of [
    () => {
      throw Error('private-token')
    },
    () => {
      throw new AppError('DENIED', 'private-token')
    },
    () => ({ ...reply, isError: true }),
  ]) {
    let calls = 0
    await assert.rejects(
      make(async () => {
        calls++
        return fail()
      }).invoke(input, context),
      { code: 'TOOL_FAILED', message: 'TOOL_FAILED' },
    )
    assert.equal(calls, 1)
  }
})

test('revocation of either session or business grant during the request hides the reply', async () => {
  for (const kind of ['session', 'business']) {
    let active = true
    const lookup = make(
      async () => {
        active = false
        return reply
      },
      {
        authorize: (_p, data) => Object.isFrozen(data) && (kind !== 'business' || active),
      },
    )
    await assert.rejects(
      lookup.invoke(input, {
        ...context,
        checkAccess: () => {
          if (kind === 'session' && !active) throw new AppError('DENIED', 'private')
        },
      }),
      { code: 'DENIED', message: 'DENIED' },
    )
  }
})

test('timeout and external cancellation stop waiting even when the remote client ignores abort', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    let received
    const lookup = make(
      async (_request, { signal }) => {
        received = signal
        if (cancel) controller.abort('private')
        return new Promise(() => {})
      },
      { timeoutMs: cancel ? 5000 : 40 },
    )
    await assert.rejects(lookup.invoke(input, { principal, signal: controller.signal }), {
      code: 'ABORTED',
      message: 'ABORTED',
    })
    assert.equal(received.aborted, true)
  }
  const never = make(async () => assert.fail('cancelled before request'))
  await assert.rejects(never.invoke(input, { principal, signal: AbortSignal.abort() }), {
    code: 'ABORTED',
  })
})
