// Minimal local MCP server fixture for extension configuration tests.
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const server = new McpServer({ name: 'fixture-echo', version: '1.0.0' })
server.registerTool(
  'echo.lookup',
  { description: 'Echo one value', inputSchema: z.object({ value: z.string() }) },
  async ({ value }) => ({ content: [{ type: 'text', text: JSON.stringify({ value }) }] }),
)
server.registerTool('echo.ping', { description: 'Ping the fixture' }, async () => ({
  content: [{ type: 'text', text: 'pong' }],
}))
await server.connect(new StdioServerTransport())
