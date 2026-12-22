// Stdio MCP server fixture. Extra argv (used by the `--` separator test) is ignored.
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { registerFixtureTools } from './mcp-server-fixture.mjs'

const server = new McpServer({ name: 'dsh-fixture-stdio', version: '1.0.0' })
registerFixtureTools(server)
await server.connect(new StdioServerTransport())
