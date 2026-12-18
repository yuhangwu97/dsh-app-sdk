import test from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from '@yuhangwu97/dsh-app-sdk'
import { createAgent, tool } from '@yuhangwu97/dsh-app-sdk/runtime'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const principal = { tenant: 'tenant-a', user: 'alice' }
const ctx = { principal, signal: new AbortController().signal }

test('tool compiles structured nested objects, arrays, enums, literals, and optional params for DSH', async () => {
  const createOrder = tool({
    name: 'create_order',
    description: 'Create an order with line items and shipping filter',
    input: z.object({
      customerId: z.string().min(2).describe('Customer ID'),
      priority: z.enum(['standard', 'rush']).optional(),
      version: z.literal(1),
      shipping: z.object({
        city: z.string(),
        express: z.boolean().optional(),
      }),
      items: z
        .array(
          z.object({
            sku: z.string().min(1),
            qty: z.number().int().min(1),
          }),
        )
        .min(1),
    }),
    output: z.object({ accepted: z.boolean(), count: z.number() }),
    authorize: (who, data) => who.tenant === 'tenant-a' && data.customerId.startsWith('C-'),
    execute: (data) => ({ accepted: true, count: data.items.length }),
  })

  // Compiled parameters must be accepted cleanly by DSH's defineTool
  const dshDef = defineTool({
    name: createOrder.name,
    description: createOrder.description,
    parameters: createOrder.parameters,
    output: { schema: { type: 'string' }, render: (_, v) => [{ type: 'text', text: v }] },
    execute: async () => 'ok',
  })
  assert.equal(dshDef.parameters.type, 'object')
  assert.deepEqual(dshDef.parameters.required, ['customerId', 'version', 'shipping', 'items'])
  assert.equal(dshDef.parameters.properties.shipping.additionalProperties, false)
  assert.equal(dshDef.parameters.properties.items.type, 'array')
  assert.equal(dshDef.parameters.properties.items.items.additionalProperties, false)

  // Valid structured invocation
  const ok = JSON.parse(
    await createOrder.invoke(
      {
        customerId: 'C-100',
        version: 1,
        shipping: { city: 'Shanghai' },
        items: [{ sku: 'BOOK-1', qty: 2 }],
      },
      ctx,
    ),
  )
  assert.deepEqual(ok, { accepted: true, count: 1 })

  // Nested unknown keys fail closed even when input uses z.object (not z.strictObject)
  await assert.rejects(
    createOrder.invoke(
      {
        customerId: 'C-100',
        version: 1,
        shipping: { city: 'Shanghai', injected: true },
        items: [{ sku: 'BOOK-1', qty: 2 }],
      },
      ctx,
    ),
    { code: 'INVALID_INPUT' },
  )
  await assert.rejects(
    createOrder.invoke(
      {
        customerId: 'C-100',
        version: 1,
        shipping: { city: 'Shanghai' },
        items: [{ sku: 'BOOK-1', qty: 2, extra: 'no' }],
      },
      ctx,
    ),
    { code: 'INVALID_INPUT' },
  )

  // Zod refinement still enforced on nested values
  await assert.rejects(
    createOrder.invoke(
      {
        customerId: 'C-100',
        version: 1,
        shipping: { city: 'Shanghai' },
        items: [{ sku: 'BOOK-1', qty: 0 }],
      },
      ctx,
    ),
    { code: 'INVALID_INPUT' },
  )
})

test('structured tool parameters run end-to-end through DSH runtime', async () => {
  const received = []
  const searchOrders = tool({
    name: 'search_orders',
    description: 'Search orders by structured filter',
    input: z.object({
      filter: z.object({
        statuses: z.array(z.enum(['open', 'shipped'])),
        minTotal: z.number().optional(),
      }),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    output: z.object({ matched: z.number() }),
    authorize: (who) => who.tenant === 'tenant-a',
    execute: (data) => {
      received.push(data)
      return { matched: data.filter.statuses.length }
    },
  })

  const agent = createAgent({
    tools: [searchOrders],
    requiredTools: ['search_orders'],
    model: {
      script: scripted(
        {
          tool: 'search_orders',
          args: { filter: { statuses: ['open', 'shipped'], minTotal: 50 } },
        },
        'Found 2 orders.',
      ),
    },
  })

  const result = await agent.run('Find open or shipped orders over 50', principal)
  assert.equal(result.text, 'Found 2 orders.')
  assert.deepEqual(result.receipts, ['search_orders'])
  assert.deepEqual(received, [{ filter: { statuses: ['open', 'shipped'], minTotal: 50 } }])
})

test('tool schema enforces nesting depth <= 4, max keys, and rejects open/unsupported schemas', () => {
  const makeTool = (input) =>
    tool({
      name: 'bounded_tool',
      description: 'Test bounds',
      input,
      output: z.string(),
      authorize: () => true,
      execute: () => 'ok',
    })

  // Depth 4 containers inside root: allowed
  const depth4 = z.object({
    l1: z.object({
      l2: z.object({
        l3: z.object({
          l4: z.array(z.string()),
        }),
      }),
    }),
  })
  assert.ok(makeTool(depth4).parameters.l1)

  // Depth 5 containers inside root: rejected
  const depth5 = z.object({
    l1: z.object({
      l2: z.object({
        l3: z.object({
          l4: z.object({
            l5: z.array(z.string()),
          }),
        }),
      }),
    }),
  })
  assert.throws(() => makeTool(depth5), { code: 'INVALID_INPUT' })

  // Exceeding 32 keys on one object: rejected
  const tooManyFlat = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, z.string()]))
  assert.throws(() => makeTool(z.object(tooManyFlat)), { code: 'INVALID_INPUT' })

  // Exceeding 64 total keys across nested objects: rejected
  const group = () =>
    z.object(Object.fromEntries(Array.from({ length: 22 }, (_, i) => [`f${i}`, z.string()])))
  assert.throws(
    () => makeTool(z.object({ a: group(), b: group(), c: group() })),
    { code: 'INVALID_INPUT' },
  )

  // Unsupported / open schemas rejected
  assert.throws(() => makeTool(z.object({ meta: z.record(z.string(), z.string()) })), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => makeTool(z.object({ bag: z.looseObject({ a: z.string() }) })), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => makeTool(z.object({ x: z.union([z.string(), z.number()]) })), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => makeTool(z.object({ x: z.string().nullable() })), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => makeTool(z.object({ list: z.array(z.unknown()) })), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => makeTool(z.object({ pair: z.tuple([z.string(), z.number()]) })), {
    code: 'INVALID_INPUT',
  })
  assert.throws(() => makeTool(z.object({ when: z.date() })), {
    code: 'INVALID_INPUT',
  })
})
