// Child process used to prove the loader leaves no active handles behind.
// If a stdio child or timer leaked, this process would not exit on its own.
import { loadMcpExtensionTools } from '../../dist/runtime/mcp-extensions.js'

const tools = await loadMcpExtensionTools([
  {
    id: 'orders',
    command: process.execPath,
    args: [process.env.MCP_STDIO_FIXTURE],
    tools: [
      { name: 'read_order', remoteName: 'orders.lookup', result: 'structured' },
      { name: 'note_order', remoteName: 'orders.note' },
    ],
  },
])
const context = { principal: { tenant: 'local', user: 'local' }, signal: new AbortController().signal }
const read = await tools.find(tool => tool.name === 'read_order').invoke({ id: 'A42' }, context)
const note = await tools.find(tool => tool.name === 'note_order').invoke({ id: 'A42' }, context)
console.log(JSON.stringify({ read: JSON.parse(read), note: JSON.parse(note) }))
