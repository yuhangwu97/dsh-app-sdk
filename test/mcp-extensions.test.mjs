import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AppError } from '@yuhangwu97/dsh-app-sdk'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import {
  loadMcpExtensionTools,
  mcpExtensionSchema,
  mcpTransportSchema,
  probeMcpTools,
} from '../dist/runtime/mcp-extensions.js'
import { addMcpCommand } from '../dist/tooling/mcp-add.js'
import { startHttpMcpFixture } from './fixtures/mcp-server-fixture.mjs'

const stdioFixture = fileURLToPath(new URL('fixtures/mcp-stdio-fixture.mjs', import.meta.url))
const exitCheck = fileURLToPath(new URL('fixtures/mcp-exit-check.mjs', import.meta.url))
const stdio = { command: process.execPath, args: [stdioFixture] }
const local = { tenant: 'local', user: 'local' }
const signal = new AbortController().signal
const context = principal => ({ principal, signal })

async function rejectsWith(promise, code) {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof AppError, 'expected AppError, got ' + String(error))
    assert.equal(error.code, code)
    return true
  })
}

async function missing(path) {
  await assert.rejects(access(path), error => error.code === 'ENOENT')
}

test('schema accepts both transports, applies safe defaults, and fails closed on every ambiguity', () => {
  const parsed = mcpExtensionSchema.parse({
    id: 'orders',
    command: 'node',
    args: ['server.mjs'],
    tools: [{ name: 'read_order', remoteName: 'orders.lookup' }],
  })
  assert.deepEqual(parsed.tools[0], { name: 'read_order', remoteName: 'orders.lookup', result: 'text' })
  assert.deepEqual(parsed.allow, { tenants: ['local'] })

  const urlMode = mcpExtensionSchema.parse({
    id: 'http_orders',
    url: 'https://mcp.example.com/v1',
    headers: { Authorization: 'Bearer token' },
    tools: [{ name: 'read_order', remoteName: 'orders.lookup', result: 'structured', timeoutMs: 30000 }],
    allow: { tenants: ['shop'], users: ['kai'] },
  })
  assert.equal(urlMode.tools[0].result, 'structured')
  assert.equal(urlMode.tools[0].timeoutMs, 30000)
  assert.deepEqual(urlMode.allow, { tenants: ['shop'], users: ['kai'] })
  assert.equal(
    mcpExtensionSchema.safeParse({ ...urlMode, url: 'http://127.0.0.1:9000/mcp' }).success,
    true,
  )
  assert.equal(mcpExtensionSchema.safeParse({ ...urlMode, url: 'http://localhost:9000/mcp' }).success, true)

  const base = {
    id: 'orders',
    command: 'node',
    tools: [{ name: 'read_order', remoteName: 'orders.lookup' }],
  }
  const bad = [
    { ...base, command: '   ' },
    { ...base, tools: [] },
    { ...base, tools: [{ name: 'read_order', remoteName: 'bad remote' }] },
    { ...base, tools: [{ name: 'read-order', remoteName: 'orders.lookup' }] },
    { ...base, tools: [{ name: 'read_order', remoteName: 'orders.lookup' }, { name: 'read_order', remoteName: 'orders.note' }] },
    { ...base, tools: [{ name: 'read_order', remoteName: 'orders.lookup', result: 'auto' }] },
    { ...base, tools: [{ name: 'read_order', remoteName: 'orders.lookup', timeoutMs: 0 }] },
    { ...base, tools: [{ name: 'read_order', remoteName: 'orders.lookup', timeoutMs: 2_147_483_648 }] },
    { ...base, extra: true },
    { ...base, allow: { tenants: ['local'], extra: [] } },
    { ...base, env: { 'BAD KEY': 'x' } },
    { ...base, env: { GOOD: 'x\u0000y' } },
    { id: 'orders', tools: base.tools },
    { ...base, url: 'https://mcp.example.com/mcp' },
    { id: 'orders', url: 'https://mcp.example.com/mcp', tools: base.tools, args: ['x'] },
    { id: 'orders', url: 'https://mcp.example.com/mcp', tools: base.tools, env: { A: 'b' } },
    { id: 'orders', command: 'node', tools: base.tools, headers: { A: 'b' } },
    { id: 'orders', url: 'http://mcp.example.com/mcp', tools: base.tools },
    { id: 'orders', url: 'https://user:pass@mcp.example.com/mcp', tools: base.tools },
    { id: 'orders', url: 'ftp://mcp.example.com/mcp', tools: base.tools },
    { id: '1orders', command: 'node', tools: base.tools },
    { id: 'orders', command: 'node', tools: base.tools, headers: { A: 'b\r\nInjected: x' } },
    { id: 'orders', command: 'node', tools: base.tools, headers: { 'Bad Header': 'x' } },
  ]
  for (const entry of bad)
    assert.equal(mcpExtensionSchema.safeParse(entry).success, false, JSON.stringify(entry))
  assert.equal(mcpTransportSchema.safeParse({ command: 'node' }).success, true)
  assert.equal(mcpTransportSchema.safeParse({}).success, false)
})

test('loader discovers remote tools, enforces the allowlist, and derives strict input schemas', { timeout: 30_000 }, async () => {
  const tools = await loadMcpExtensionTools([
    {
      id: 'orders',
      ...stdio,
      tools: [
        { name: 'read_order', remoteName: 'orders.lookup', result: 'structured' },
        { name: 'note_order', remoteName: 'orders.note' },
        { name: 'ping', remoteName: 'ping' },
      ],
      allow: { tenants: ['shop'], users: ['kai'] },
    },
  ])
  assert.deepEqual(tools.map(tool => tool.name), ['read_order', 'note_order', 'ping'])
  const read = tools.find(tool => tool.name === 'read_order')
  const note = tools.find(tool => tool.name === 'note_order')
  const ping = tools.find(tool => tool.name === 'ping')

  assert.deepEqual(
    JSON.parse(await read.invoke({ id: 'A42' }, context({ tenant: 'shop', user: 'kai' }))),
    { state: 'delivered' },
  )
  assert.equal(
    await note.invoke({ id: 'A42' }, context({ tenant: 'shop', user: 'kai' })),
    JSON.stringify('note:A42'),
  )
  assert.equal(await ping.invoke({}, context({ tenant: 'shop', user: 'kai' })), JSON.stringify('pong'))

  // Strict input: unknown keys and wrong types never reach the remote server.
  await rejectsWith(read.invoke({ id: 'A42', extra: true }, context({ tenant: 'shop', user: 'kai' })), 'INVALID_INPUT')
  await rejectsWith(read.invoke({ id: 42 }, context({ tenant: 'shop', user: 'kai' })), 'INVALID_INPUT')
  await rejectsWith(ping.invoke({ extra: true }, context({ tenant: 'shop', user: 'kai' })), 'INVALID_INPUT')
  // Allowlist: other tenants and non-listed users are denied before dispatch.
  await rejectsWith(read.invoke({ id: 'A42' }, context({ tenant: 'other', user: 'kai' })), 'DENIED')
  await rejectsWith(read.invoke({ id: 'A42' }, context({ tenant: 'shop', user: 'zoe' })), 'DENIED')
})

test('loader defaults allow to local/local and fails closed on unknown remote tools or duplicates', { timeout: 30_000 }, async () => {
  const [only] = await loadMcpExtensionTools([
    { id: 'orders', ...stdio, tools: [{ name: 'note_order', remoteName: 'orders.note' }] },
  ])
  assert.equal(
    await only.invoke({ id: 'A42' }, context(local)),
    JSON.stringify('note:A42'),
  )
  await rejectsWith(only.invoke({ id: 'A42' }, context({ tenant: 'other', user: 'local' })), 'DENIED')

  await rejectsWith(
    loadMcpExtensionTools([
      { id: 'orders', ...stdio, tools: [{ name: 'missing', remoteName: 'orders.missing' }] },
    ]),
    'PLUGIN_CAPABILITY_MISSING',
  )
  await rejectsWith(
    loadMcpExtensionTools([
      { id: 'orders', ...stdio, tools: [{ name: 'note_order', remoteName: 'orders.note' }] },
      { id: 'orders', ...stdio, tools: [{ name: 'ping', remoteName: 'ping' }] },
    ]),
    'INVALID_INPUT',
  )
  await rejectsWith(
    loadMcpExtensionTools([
      { id: 'one', ...stdio, tools: [{ name: 'same', remoteName: 'orders.note' }] },
      { id: 'two', ...stdio, tools: [{ name: 'same', remoteName: 'ping' }] },
    ]),
    'INVALID_INPUT',
  )
  await rejectsWith(
    loadMcpExtensionTools([
      { id: 'bad', ...stdio, tools: [{ name: 'x', remoteName: 'orders.note' }], allow: { tenants: [] } },
    ]),
    'INVALID_INPUT',
  )
  await rejectsWith(
    loadMcpExtensionTools([
      { id: 'bad id', ...stdio, tools: [{ name: 'x', remoteName: 'orders.note' }] },
    ]),
    'INVALID_INPUT',
  )
  await rejectsWith(
    loadMcpExtensionTools([
      { id: 'down', command: process.execPath, args: ['-e', 'process.exit(2)'], tools: [{ name: 'x', remoteName: 'y' }] },
    ]),
    'NOT_CONFIGURED',
  )
})

test('add mcp probes a loopback HTTP server, writes a minimal config, and rejects duplicates without writing', { timeout: 30_000 }, async () => {
  const fixture = await startHttpMcpFixture()
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mcp-add-'))
  try {
    const config = join(dir, 'dsh.extensions.json')
    const summary = await addMcpCommand([fixture.url, '--config', config, '--tools', 'orders.lookup,orders.note'])
    assert.equal(summary.mcp.id, 'mcp-127-0-0-1')
    assert.equal(summary.mcp.transport, 'http')
    assert.equal(summary.mcp.config, config)
    assert.equal(summary.mcp.trust, 'tools run under host privileges')
    assert.deepEqual(summary.mcp.tools.map(tool => tool.name), ['orders_lookup', 'orders_note'])
    assert.equal(summary.next, "createAgent({ extensions: '" + config + "' })")

    const raw = JSON.parse(await readFile(config, 'utf8'))
    assert.equal(raw.version, 1)
    assert.equal(raw.mcp.length, 1)
    assert.equal(raw.mcp[0].id, 'mcp-127-0-0-1')
    assert.equal(raw.mcp[0].url, fixture.url)
    assert.deepEqual(raw.mcp[0].allow, { tenants: ['local'] })
    assert.deepEqual(raw.mcp[0].tools[0], {
      name: 'orders_lookup',
      remoteName: 'orders.lookup',
      description: 'Look up an order by id',
      result: 'structured',
    })
    assert.equal(raw.mcp[0].tools[1].result, 'text')
    assert.equal(raw.mcp[0].tools[1].description, 'Return a free-text order note')
    assert.equal((await stat(config)).mode & 0o777, 0o600)
    assert.ok(!JSON.stringify(summary).includes('private-fallback'))

    // The written config loads and runs end to end over HTTP.
    const [read] = await loadMcpExtensionTools(raw.mcp)
    assert.deepEqual(JSON.parse(await read.invoke({ id: 'A42' }, context(local))), { state: 'delivered' })

    // Duplicate id fails closed and leaves the config byte-identical.
    const before = await readFile(config, 'utf8')
    await rejectsWith(addMcpCommand([fixture.url, '--config', config, '--id', 'mcp-127-0-0-1']), 'INVALID_INPUT')
    assert.equal(await readFile(config, 'utf8'), before)

    // A failed discovery never creates a config.
    const failed = join(dir, 'failed.json')
    await rejectsWith(addMcpCommand(['http://127.0.0.1:1/mcp', '--config', failed]), 'NOT_CONFIGURED')
    await missing(failed)
    await rejectsWith(addMcpCommand([fixture.url, '--config', failed, '--tools', 'orders.missing']), 'INVALID_INPUT')
    await missing(failed)
    await rejectsWith(addMcpCommand(['http://mcp.example.com/mcp', '--config', failed]), 'INVALID_INPUT')
    await missing(failed)
    await rejectsWith(addMcpCommand([fixture.url, 'extra', '--config', failed]), 'INVALID_INPUT')
    await rejectsWith(addMcpCommand([]), 'INVALID_INPUT')
    await rejectsWith(addMcpCommand([fixture.url, '--config', failed, '--id', 'bad id']), 'INVALID_INPUT')
    await missing(failed)
  } finally {
    await fixture.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('add mcp names tools, keeps existing keys, supports -- tools separator, and fails closed on existing configs', { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mcp-stdio-'))
  try {
    const config = join(dir, 'dsh.extensions.json')
    await writeFile(config, JSON.stringify({ version: 1, skills: ['skills/demo'] }))
    const summary = await addMcpCommand([stdio.command, ...stdio.args, '--config', config, '--id', 'stdio-orders'])
    assert.equal(summary.mcp.id, 'stdio-orders')
    assert.equal(summary.mcp.transport, 'stdio')
    assert.deepEqual(
      summary.mcp.tools.map(tool => tool.name),
      ['orders_lookup', 'orders_note', 'echo', 'ping', 'mcp_9lives', 'dash_tool', 'dash_tool_2', 'orders_unapproved'],
    )
    const raw = JSON.parse(await readFile(config, 'utf8'))
    assert.deepEqual(raw.skills, ['skills/demo'])
    assert.equal(raw.version, 1)
    const entry = raw.mcp[0]
    assert.equal(entry.command, process.execPath)
    assert.deepEqual(entry.args, [stdioFixture])
    assert.deepEqual(entry.allow, { tenants: ['local'] })
    const byName = new Map(entry.tools.map(tool => [tool.name, tool]))
    assert.equal(byName.get('orders_lookup').result, 'structured')
    assert.equal(byName.get('orders_note').result, 'text')
    assert.equal(byName.get('orders_lookup').description, 'Look up an order by id')
    assert.equal(byName.get('echo').description, 'MCP tool echo')
    assert.equal(byName.get('mcp_9lives').remoteName, '9lives')
    assert.equal(byName.get('dash_tool_2').remoteName, 'dash.tool')
    assert.equal(byName.get('orders_unapproved').remoteName, 'orders.unapproved')

    // Filter by remote name selects and names only those tools, in server order.
    const filtered = join(dir, 'filtered.json')
    await addMcpCommand([stdio.command, ...stdio.args, '--config', filtered, '--id', 'dash', '--tools', 'dash.tool,dash-tool'])
    const filteredRaw = JSON.parse(await readFile(filtered, 'utf8'))
    assert.deepEqual(filteredRaw.mcp[0].tools.map(tool => [tool.name, tool.remoteName]), [
      ['dash_tool', 'dash-tool'],
      ['dash_tool_2', 'dash.tool'],
    ])
    await rejectsWith(
      addMcpCommand([stdio.command, ...stdio.args, '--config', filtered, '--id', 'other', '--tools', 'dash-tool,nope']),
      'INVALID_INPUT',
    )
    const before = await readFile(filtered, 'utf8')
    assert.equal(await readFile(filtered, 'utf8'), before)

    // `--` passes option-looking tokens to the MCP command instead of this CLI.
    const separated = join(dir, 'separated.json')
    await addMcpCommand([stdio.command, stdioFixture, '--config', separated, '--id', 'sep', '--', '--tools', 'x'])
    const separatedRaw = JSON.parse(await readFile(separated, 'utf8'))
    assert.deepEqual(separatedRaw.mcp[0].args, [stdioFixture, '--tools', 'x'])

    // Existing configs with unknown keys or a future version are not modified.
    const unknown = join(dir, 'unknown.json')
    await writeFile(unknown, JSON.stringify({ version: 1, mystery: true }))
    await rejectsWith(addMcpCommand([stdio.command, ...stdio.args, '--config', unknown, '--id', 'x']), 'INVALID_INPUT')
    assert.equal(await readFile(unknown, 'utf8'), JSON.stringify({ version: 1, mystery: true }))
    const future = join(dir, 'future.json')
    await writeFile(future, JSON.stringify({ version: 2 }))
    await rejectsWith(addMcpCommand([stdio.command, ...stdio.args, '--config', future, '--id', 'x']), 'INVALID_INPUT')
    assert.equal(await readFile(future, 'utf8'), JSON.stringify({ version: 2 }))

    // Unreachable stdio command never creates a config.
    const down = join(dir, 'down.json')
    await rejectsWith(addMcpCommand([join(dir, 'does-not-exist'), '--config', down]), 'NOT_CONFIGURED')
    await missing(down)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the loader leaves no child process or timer behind: a plain Node process exits on its own', { timeout: 30_000 }, async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [exitCheck], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, MCP_STDIO_FIXTURE: stdioFixture },
    timeout: 20_000,
  })
  assert.deepEqual(JSON.parse(stdout.trim()), {
    read: { state: 'delivered' },
    note: 'note:A42',
  })
})


async function startSlowHttpMcp() {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'dsh-slow-http', version: '1.0.0' })
    server.registerTool('slow.tool', { description: 'Waits until the test releases it' }, async () => {
      await gate
      return { content: [{ type: 'text', text: 'late' }] }
    })
    return server
  }, { legacy: 'stateless' })
  const http = createServer(async (request, response) => {
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const headers = new Headers()
      for (const [name, value] of Object.entries(request.headers))
        if (typeof value === 'string') headers.set(name, value)
      const init = { method: request.method, headers }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = Buffer.concat(chunks)
        init.duplex = 'half'
      }
      const target = 'http://127.0.0.1:' + http.address().port + request.url
      const result = await handler.fetch(new Request(target, init))
      response.writeHead(result.status, Object.fromEntries(result.headers))
      response.end(Buffer.from(await result.arrayBuffer()))
    } catch {
      response.writeHead(500)
      response.end()
    }
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  return {
    url: 'http://127.0.0.1:' + http.address().port + '/mcp',
    async close() {
      release()
      http.closeAllConnections()
      await new Promise(resolve => http.close(resolve))
      await handler.close?.()
    },
  }
}

test('add mcp rejects cross-server local tool-name collisions and already-colliding configs', { timeout: 30_000 }, async () => {
  const fixture = await startHttpMcpFixture()
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mcp-collide-'))
  try {
    const config = join(dir, 'dsh.extensions.json')
    const first = await addMcpCommand([fixture.url, '--config', config, '--id', 'orders-a', '--tools', 'orders.lookup'])
    assert.deepEqual(first.mcp.tools.map(tool => tool.name), ['orders_lookup'])
    const before = await readFile(config, 'utf8')

    // A different server id and entry, but the same local tool name: rejected, no write.
    await rejectsWith(
      addMcpCommand([fixture.url, '--config', config, '--id', 'orders-b', '--tools', 'orders.lookup']),
      'INVALID_INPUT',
    )
    assert.equal(await readFile(config, 'utf8'), before)

    // A different subset of tools on a second server with distinct local names still works.
    const second = await addMcpCommand([fixture.url, '--config', config, '--id', 'orders-b', '--tools', 'orders.note'])
    assert.deepEqual(second.mcp.tools.map(tool => tool.name), ['orders_note'])
    assert.equal(JSON.parse(await readFile(config, 'utf8')).mcp.length, 2)

    // An existing config that already has the same local tool name across two entries fails closed.
    const collided = join(dir, 'collided.json')
    const collidedRaw = JSON.stringify({
      version: 1,
      mcp: [
        { id: 'one', url: fixture.url, tools: [{ name: 'dup_tool', remoteName: 'orders.lookup' }], allow: { tenants: ['local'] } },
        { id: 'two', url: fixture.url, tools: [{ name: 'dup_tool', remoteName: 'orders.note' }], allow: { tenants: ['local'] } },
      ],
    })
    await writeFile(collided, collidedRaw)
    await rejectsWith(
      addMcpCommand([fixture.url, '--config', collided, '--id', 'three', '--tools', 'ping']),
      'INVALID_INPUT',
    )
    assert.equal(await readFile(collided, 'utf8'), collidedRaw)

    // Duplicate ids across existing entries also fail closed without a write.
    const dupIds = join(dir, 'dup-ids.json')
    const dupIdsRaw = JSON.stringify({
      version: 1,
      mcp: [
        { id: 'same', url: fixture.url, tools: [{ name: 'tool_one', remoteName: 'orders.lookup' }], allow: { tenants: ['local'] } },
        { id: 'same', url: fixture.url, tools: [{ name: 'tool_two', remoteName: 'orders.note' }], allow: { tenants: ['local'] } },
      ],
    })
    await writeFile(dupIds, dupIdsRaw)
    await rejectsWith(
      addMcpCommand([fixture.url, '--config', dupIds, '--id', 'three', '--tools', 'ping']),
      'INVALID_INPUT',
    )
    assert.equal(await readFile(dupIds, 'utf8'), dupIdsRaw)
  } finally {
    await fixture.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP connect and tool calls honor AbortSignal with ABORTED instead of TOOL_FAILED', { timeout: 30_000 }, async () => {
  // Already-aborted probe: ABORTED before any connection or child process.
  await rejectsWith(probeMcpTools(stdio, AbortSignal.abort()), 'ABORTED')

  // Already-aborted tool call: ABORTED, not TOOL_FAILED.
  const [note] = await loadMcpExtensionTools([
    { id: 'orders', ...stdio, tools: [{ name: 'note_order', remoteName: 'orders.note' }] },
  ])
  await rejectsWith(note.invoke({ id: 'A42' }, { principal: local, signal: AbortSignal.abort() }), 'ABORTED')

  // Abort while connecting to a server that never answers HTTP.
  const hanging = createServer(() => {})
  hanging.listen(0, '127.0.0.1')
  await once(hanging, 'listening')
  try {
    const controller = new AbortController()
    const started = Date.now()
    const probe = probeMcpTools(
      { url: 'http://127.0.0.1:' + hanging.address().port + '/mcp' },
      controller.signal,
    )
    setTimeout(() => controller.abort(), 100)
    await rejectsWith(probe, 'ABORTED')
    assert.ok(Date.now() - started < 8000, 'abort must interrupt a hanging connect')
  } finally {
    hanging.closeAllConnections()
    await new Promise(resolve => hanging.close(resolve))
  }

  // Abort an in-flight tool call on a server whose tool never answers.
  const slow = await startSlowHttpMcp()
  try {
    const [slowTool] = await loadMcpExtensionTools([
      { id: 'slow', url: slow.url, tools: [{ name: 'slow_tool', remoteName: 'slow.tool' }] },
    ])
    const controller = new AbortController()
    const started = Date.now()
    const call = slowTool.invoke({}, { principal: local, signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    await rejectsWith(call, 'ABORTED')
    assert.ok(Date.now() - started < 8000, 'abort must interrupt an in-flight tool call')
  } finally {
    await slow.close()
  }
})

test('the SDK and non-MCP agents never load @modelcontextprotocol/client; MCP use imports it lazily', { timeout: 30_000 }, async () => {
  const moduleSource = await readFile(
    fileURLToPath(new URL('../dist/runtime/mcp-extensions.js', import.meta.url)),
    'utf8',
  )
  assert.doesNotMatch(moduleSource, /^import[^;\n]*['"]@modelcontextprotocol/m)
  assert.match(moduleSource, /import\(['"]@modelcontextprotocol\/client['"]\)/)
  const rootSource = await readFile(fileURLToPath(new URL('../dist/index.js', import.meta.url)), 'utf8')
  assert.doesNotMatch(rootSource, /@modelcontextprotocol\/client/)

  // Inside the repository so the bare package name resolves from node_modules.
  const dir = await mkdtemp(resolve('.dsh-mcp-lazy-'))
  try {
    const setup = join(dir, 'setup.mjs')
    const log = join(dir, 'resolved.log')
    const out = join(dir, 'out.json')
    const script = [
      "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'",
      "import * as module from 'node:module'",
      'const log = process.env.MCP_IMPORT_LOG',
      "const record = (specifier) => { if (specifier.includes('@modelcontextprotocol/')) appendFileSync(log, specifier + '\\n') }",
      "if (typeof module.registerHooks === 'function') {",
      '  module.registerHooks({ resolve(specifier, context, nextResolve) { record(specifier); return nextResolve(specifier, context) } })',
      '} else {',
      "  const hook = 'data:text/javascript,' + encodeURIComponent(\"import { appendFileSync } from 'node:fs'; export async function resolve(specifier, context, nextResolve) { if (specifier.includes('@modelcontextprotocol/')) appendFileSync(\" + JSON.stringify(log) + \", specifier + '\\\\n'); return nextResolve(specifier, context) }\")",
      '  await module.register(hook)',
      '}',
      "const count = () => { try { return readFileSync(log, 'utf8').trim().split('\\n').filter(Boolean).length } catch { return 0 } }",
      "const sdk = await import('@yuhangwu97/dsh-app-sdk')",
      "const agent = sdk.createAgent({ model: { protocol: 'host', name: 'lazy-host', step: async () => ({ text: 'ok' }) } })",
      'await agent.ready()',
      "await agent.run('hello without MCP')",
      'const phase1 = count()',
      'await sdk.loadExtensions({ mcp: [{ id: \'orders\', command: process.execPath, args: [process.env.MCP_STDIO_FIXTURE], tools: [{ name: \'note_order\', remoteName: \'orders.note\' }] }] })',
      'const phase2 = count()',
      "writeFileSync(process.env.MCP_PHASE_OUT, JSON.stringify({ phase1, phase2, log: readFileSync(log, 'utf8') }))",
    ].join('\n')
    await writeFile(setup, script)
    await promisify(execFile)(process.execPath, [setup], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: {
        ...process.env,
        MCP_IMPORT_LOG: log,
        MCP_PHASE_OUT: out,
        MCP_STDIO_FIXTURE: stdioFixture,
      },
      timeout: 20_000,
    })
    const result = JSON.parse(await readFile(out, 'utf8'))
    assert.equal(result.phase1, 0, 'importing the SDK and running a non-MCP agent must not import MCP')
    assert.ok(result.phase2 > 0, 'using an MCP extension must load the MCP client lazily')
    assert.match(result.log, /@modelcontextprotocol\/client/)
    assert.match(result.log, /@modelcontextprotocol\/client\/stdio/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
