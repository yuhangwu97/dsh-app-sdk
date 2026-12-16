import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callPluginTool, describePluginTools } from '../dist/tooling/plugins/call.js'
import { calculator, clock } from '../examples/plugins.mjs'

const expression = 'evaluate_expression'
const input = { expression: '17*23' }

test('DSH advertises actual descriptions and input schemas, without unrelated context or built-ins', async () => {
  const tools = await describePluginTools([calculator, clock])
  assert.deepEqual(
    tools.map((t) => t.name),
    [...calculator.tools].sort(),
  )
  const calc = tools.find((t) => t.name === expression)
  assert.deepEqual(Object.keys(calc).sort(), ['description', 'inputSchema', 'name'])
  assert.ok(calc.description)
  assert.equal(calc.inputSchema.type, 'object')
  assert.equal(calc.inputSchema.properties.expression.type, 'string')
  assert.ok(calc.inputSchema.required.includes('expression'))
  assert.ok(!JSON.stringify(tools).includes('Current time:'))
})

test('one call returns the DSH text receipt, with the original input and selected capabilities', async () => {
  const plugins = structuredClone([calculator, clock])
  const args = { ...input }
  const promise = callPluginTool(plugins, expression, args)
  args.expression = '7-3'
  plugins[0].tools.length = 0
  assert.deepEqual(await promise, { tool: expression, text: '17*23 = 391' })
})

test('declarations and real registration must agree before a tool runs', async () => {
  await assert.rejects(
    callPluginTool([{ ...calculator, tools: [expression] }], expression, input),
    { code: 'UNEXPECTED_TOOL' },
  )
  await assert.rejects(
    callPluginTool([{ ...calculator, tools: [...calculator.tools, 'missing'] }], expression, input),
    { code: 'PLUGIN_CAPABILITY_MISSING' },
  )
  await assert.rejects(describePluginTools([{ ...clock, contextIncludes: 'missing-marker' }]), {
    code: 'PLUGIN_CAPABILITY_MISSING',
  })
})

test('undeclared, malformed, lossy and oversized requests fail before importing plugins', async () => {
  const bad = { ...calculator, entry: 'file:///not-loaded.mjs' }
  for (const name of ['bash', 'lookup_order', 'undeclared']) {
    await assert.rejects(callPluginTool([bad], name, {}), { code: 'DENIED' })
  }
  await assert.rejects(callPluginTool([bad, bad], expression, input), { code: 'INVALID_INPUT' })
  const cyclic = {}
  cyclic.self = cyclic
  for (const args of [
    null,
    [],
    { x: 42n },
    { x: NaN },
    { x: new Date() },
    { x: undefined },
    { x: '数'.repeat(22000) },
    cyclic,
  ]) {
    await assert.rejects(callPluginTool([bad], expression, args), { code: 'INVALID_INPUT' })
  }
  for (const timeoutMs of [0, 1.5, Infinity, 2 ** 31])
    await assert.rejects(callPluginTool([bad], expression, input, { timeoutMs }), {
      code: 'INVALID_INPUT',
    })
  await assert.rejects(callPluginTool([bad], expression, input, { signal: AbortSignal.abort() }), {
    code: 'ABORTED',
  })
  await assert.rejects(callPluginTool([calculator], expression, input, { timeoutMs: 1 }), {
    code: 'ABORTED',
  })
})

// This fixture intentionally has no catalog entry. Record only the number of
// executions, so a failed call cannot be quietly retried as a second write.
async function pluginFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-plugin-call-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'plugin.mjs')
  const record = join(dir, 'count')
  await writeFile(record, '')
  await writeFile(
    source,
    `
    import { defineTool } from ${JSON.stringify(import.meta.resolve('@deepseek-ai/dsh-tools'))}
    import { appendFile } from 'node:fs/promises'
    export const name = 'batch-reader'
    export const inject = ['tools']
    export function apply(ctx) {
      ctx.effect(() => ctx.tools.register(defineTool({
        name: 'read_batch',
        description: 'Read a list of references',
        parameters: { refs: {type:'array',items:{type:'integer'},required:true} },
        output: {
          schema: {type:'string'},
          render: (_, value) => [{type:'text',text:'Records'},{type:'text',text:value}],
        },
        async execute({refs}) {
          await appendFile(${JSON.stringify(record)},'1')
          if (refs.includes(0)) throw Error('do not disclose this detail')
          return refs.join(',')
        },
      })))
    }
  `,
  )
  return {
    plugins: [{ id: 'batch-reader', entry: pathToFileURL(source).href, tools: ['read_batch'] }],
    count: async () => (await readFile(record, 'utf8')).length,
  }
}

test('nested arguments use the live DSH schema before any invocation and text blocks are retained', async (t) => {
  const { plugins, count } = await pluginFixture(t)
  await assert.rejects(callPluginTool(plugins, 'read_batch', { refs: [1, '2'] }), {
    code: 'INVALID_INPUT',
  })
  assert.equal(await count(), 0)
  const result = await callPluginTool(plugins, 'read_batch', { refs: [1, 2] })
  assert.deepEqual(result, { tool: 'read_batch', text: 'Records\n1,2' })
  assert.equal(await count(), 1)
})

test('failed plugin code runs once and its internal error does not reach the caller', async (t) => {
  const { plugins, count } = await pluginFixture(t)
  await assert.rejects(callPluginTool(plugins, 'read_batch', { refs: [0] }), (error) => {
    assert.equal(error.code, 'TOOL_FAILED')
    assert.doesNotMatch(error.message, /do not disclose/)
    return true
  })
  assert.equal(await count(), 1)
})

test('raw DSH parameter maps and advanced schemas can coexist in a community plugin', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-raw-map-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'plugin.mjs')
  await writeFile(
    source,
    `
    export const name = 'mixed-inputs'
    export const inject = ['tools']
    export function apply(ctx) {
      const schemas = {
        raw_input: { reference: { type:'string', required:true, description:'Receipt reference' } },
        advanced_input: { type:'object', properties:{ reference:{ type:'string', pattern:'^A[0-9]+$' } } },
      }
      for (const [name,parameters] of Object.entries(schemas)) {
        ctx.effect(()=>ctx.tools.register({
          name,parameters,description:'Read one reference.',
          output:{schema:{type:'string'},render: (_,value)=>[{type:'text',text:value}]},
          async execute({reference}) {return 'Ref '+reference},
        }))
      }
    }
  `,
  )
  const plugins = [
    {
      id: 'mixed-inputs',
      entry: pathToFileURL(source).href,
      tools: ['raw_input', 'advanced_input'],
    },
  ]
  const [advanced, raw] = await describePluginTools(plugins)
  assert.equal(advanced.inputSchema.properties.reference.pattern, '^A[0-9]+$')
  assert.deepEqual(raw.inputSchema, {
    type: 'object',
    properties: { reference: { type: 'string', description: 'Receipt reference' } },
    required: ['reference'],
  })
  await assert.rejects(callPluginTool(plugins, 'raw_input', {}), { code: 'INVALID_INPUT' })
  await assert.rejects(callPluginTool(plugins, 'advanced_input', { reference: 'Z7' }), {
    code: 'INVALID_INPUT',
  })
  assert.deepEqual(await callPluginTool(plugins, 'advanced_input', { reference: 'A7' }), {
    tool: 'advanced_input',
    text: 'Ref A7',
  })
  assert.deepEqual(await callPluginTool(plugins, 'raw_input', { reference: 'A7' }), {
    tool: 'raw_input',
    text: 'Ref A7',
  })
})
