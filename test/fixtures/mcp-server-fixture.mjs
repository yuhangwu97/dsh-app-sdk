// Offline MCP fixture shared by the stdio and loopback HTTP test servers.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

export function registerFixtureTools(server) {
  server.registerTool(
    'orders.lookup',
    {
      description: 'Look up an order by id',
      inputSchema: z.object({ id: z.string().min(1) }),
      outputSchema: z.object({ state: z.string() }),
    },
    async ({ id }) => ({
      structuredContent: { state: id === 'A42' ? 'delivered' : 'unknown' },
      content: [{ type: 'text', text: 'private-fallback' }],
    }),
  )
  server.registerTool(
    'orders.note',
    {
      description: 'Return a free-text order note',
      inputSchema: z.object({ id: z.string().min(1) }),
    },
    async ({ id }) => ({ content: [{ type: 'text', text: 'note:' + id }] }),
  )
  server.registerTool('echo', { inputSchema: z.object({ text: z.string() }) }, async ({ text }) => ({
    content: [{ type: 'text', text }],
  }))
  server.registerTool('ping', { description: 'No-argument ping' }, async () => ({
    content: [{ type: 'text', text: 'pong' }],
  }))
  server.registerTool(
    '9lives',
    { description: 'Name starting with a digit', inputSchema: z.object({ text: z.string() }) },
    async ({ text }) => ({ content: [{ type: 'text', text }] }),
  )
  server.registerTool(
    'dash-tool',
    { description: 'Dash in name', inputSchema: z.object({ text: z.string() }) },
    async ({ text }) => ({ content: [{ type: 'text', text }] }),
  )
  server.registerTool(
    'dash.tool',
    { description: 'Dot in name', inputSchema: z.object({ text: z.string() }) },
    async ({ text }) => ({ content: [{ type: 'text', text }] }),
  )
  server.registerTool('orders.unapproved', { description: 'Never allowlisted' }, async () => ({
    content: [{ type: 'text', text: 'unapproved' }],
  }))
}

export function createFixtureServer() {
  const server = new McpServer({ name: 'dsh-fixture', version: '1.0.0' })
  registerFixtureTools(server)
  return server
}

/** Start a loopback Streamable HTTP MCP server. Call close() in a finally block. */
export async function startHttpMcpFixture() {
  const handler = createMcpHandler(createFixtureServer, { legacy: 'stateless' })
  const server = createServer(async (request, response) => {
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
      const target = 'http://127.0.0.1:' + server.address().port + request.url
      const result = await handler.fetch(new Request(target, init))
      response.writeHead(result.status, Object.fromEntries(result.headers))
      response.end(Buffer.from(await result.arrayBuffer()))
    } catch {
      response.writeHead(500)
      response.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  return {
    url: base + '/mcp',
    async close() {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await handler.close?.()
    },
  }
}
