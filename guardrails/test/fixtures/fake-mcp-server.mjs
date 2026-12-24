// Offline stdio MCP server fixture for the approval-proxy prototype.
// Read tools never write. Write tools append one JSON line per invocation to the
// ledger file passed with --ledger. No network, no OS automation.
import { appendFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const index = process.argv.indexOf('--ledger')
const ledger = index >= 0 ? process.argv[index + 1] : undefined
const server = new McpServer({ name: 'guardrail-fixture', version: '1.0.0' })

function record(tool, args) {
  if (!ledger) throw new Error('missing ledger')
  appendFileSync(
    ledger,
    JSON.stringify({
      tool,
      orderId: args.orderId ?? null,
      idempotencyKey: args.idempotencyKey ?? null,
    }) + '\n',
  )
}

server.registerTool(
  'orders.lookup',
  {
    description: 'Read an order state',
    inputSchema: z.object({ id: z.string().min(1) }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ id }) => ({ content: [{ type: 'text', text: JSON.stringify({ id, state: 'delivered' }) }] }),
)

server.registerTool(
  'orders.dump',
  {
    description: 'Return a bounded-size read payload for output cap checks',
    inputSchema: z.object({ size: z.int().min(1).max(200_000) }),
    annotations: { readOnlyHint: true },
  },
  async ({ size }) => ({ content: [{ type: 'text', text: 'x'.repeat(size) }] }),
)

server.registerTool(
  'orders.write',
  {
    description: 'Submit an order write (refund) once under a business idempotency key',
    inputSchema: z.object({
      orderId: z.string().min(1),
      idempotencyKey: z.string().min(1),
      amount: z.int().nonnegative().optional(),
      note: z.string().optional(),
      token: z.string().optional(),
      simulate: z.enum(['lost-reply']).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  async (args) => {
    record('orders.write', args)
    if (args.simulate === 'lost-reply') process.exit(0)
    return {
      content: [
        { type: 'text', text: JSON.stringify({ reference: 'R-' + args.orderId, orderId: args.orderId }) },
      ],
    }
  },
)

server.registerTool(
  'orders.unannotated',
  {
    description: 'Write tool with no MCP annotations (conservative classification)',
    inputSchema: z.object({ orderId: z.string().min(1), idempotencyKey: z.string().min(1) }),
  },
  async (args) => {
    record('orders.unannotated', args)
    return { content: [{ type: 'text', text: JSON.stringify({ reference: 'U-' + args.orderId }) }] }
  },
)

await server.connect(new StdioServerTransport())
