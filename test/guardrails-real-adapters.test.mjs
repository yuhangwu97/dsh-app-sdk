import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  createMemoryReceiptStore,
  createWriteGuardrail,
  GuardrailError,
} from '../guardrails/dist/index.js'
import { guardrailToVercelTool } from '../guardrails/dist/adapters/vercel-ai-sdk.js'
import {
  guardrailToLangGraphNode,
  guardrailToLangGraphTool,
  langGraphInterruptFromResult,
} from '../guardrails/dist/adapters/langgraph.js'
import { loadRealFrameworks } from '../guardrails/test/real-frameworks.mjs'

const frameworks = await loadRealFrameworks()
const owner = { tenant: 'shop', user: 'lin' }
const manager = { tenant: 'shop', user: 'manager' }

function createOrdersGuardrail() {
  const state = { writes: [] }
  const guardrail = createWriteGuardrail({
    tenant: 'shop',
    receiptStore: createMemoryReceiptStore(),
    tools: [
      {
        name: 'orders.refund',
        description: 'Refund an order',
        destructive: true,
        authorize: (principal) => ['lin', 'manager'].includes(principal.user),
        approval: {
          idempotencyKey: (input) => input.idempotencyKey,
          reviewer: (principal) => principal.tenant === 'shop' && principal.user === 'manager',
        },
        execute: async (input) => {
          state.writes.push({ tool: 'orders.refund', orderId: input.orderId, idempotencyKey: input.idempotencyKey })
          return JSON.stringify({ reference: 'R-' + input.orderId, orderId: input.orderId })
        },
      },
      {
        name: 'orders.lookup',
        description: 'Read an order',
        readOnly: true,
        authorize: (principal) => ['lin', 'manager'].includes(principal.user),
        execute: async (input) => JSON.stringify({ id: input.id, state: 'delivered' }),
      },
    ],
  })
  return { guardrail, state }
}

test('real framework devDependencies are pinned dev-only and do not enter the packed runtime', async () => {
  const pkg = JSON.parse(await readFile(resolve('guardrails/package.json'), 'utf8'))
  assert.equal(pkg.devDependencies.ai, '7.1.20')
  assert.equal(pkg.devDependencies['@langchain/langgraph'], '1.8.2')
  assert.equal(pkg.devDependencies['@mastra/core'], undefined)
  assert.equal(pkg.dependencies.ai, undefined)
  assert.equal(pkg.dependencies['@langchain/langgraph'], undefined)
  assert.equal(pkg.dependencies['@mastra/core'], undefined)
  assert.equal(pkg.peerDependenciesMeta.ai.optional, true)
  assert.equal(pkg.peerDependenciesMeta['@langchain/langgraph'].optional, true)
  assert.equal(pkg.peerDependenciesMeta['@mastra/core'].optional, true)
  if (frameworks.available.ai) assert.equal(frameworks.versions.ai, '7.1.20')
  if (frameworks.available.langgraph) assert.equal(frameworks.versions.langgraph, '1.8.2')
  // Both real packages remain optional peers of the published package, never runtime deps.
  for (const name of ['ai', '@langchain/langgraph']) {
    assert.equal(pkg.peerDependencies[name] !== undefined, true, name)
    assert.equal(pkg.dependencies[name], undefined, name)
  }
})

test(
  'Vercel AI SDK: real ai@7.1.20 tool()/generateText with MockLanguageModelV4 executes the guardrail',
  { skip: !frameworks.available.ai && 'ai not installed; run npm ci --prefix guardrails --ignore-scripts' },
  async () => {
    const { tool, generateText, jsonSchema, stepCountIs } = frameworks.ai
    const { MockLanguageModelV4 } = frameworks.aiTest
    const { guardrail, state } = createOrdersGuardrail()
    const vtool = guardrailToVercelTool(guardrail, 'orders.refund', {
      description: 'Refund an order',
      inputSchema: jsonSchema({
        type: 'object',
        properties: { orderId: { type: 'string' }, idempotencyKey: { type: 'string' } },
        required: ['orderId', 'idempotencyKey'],
        additionalProperties: false,
      }),
      principal: owner,
    })
    // The real ai tool() accepts the structural wrapper shape unchanged.
    const aiTool = tool(vtool)
    assert.equal(aiTool.description, 'Refund an order')
    assert.equal(typeof aiTool.execute, 'function')
    assert.equal(typeof aiTool.inputSchema, 'object')

    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    }
    let calls = 0
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1
        if (calls % 2 === 1)
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'call-' + calls,
                toolName: 'refund',
                input: JSON.stringify({ orderId: 'A42', idempotencyKey: 'refund-A42' }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage,
            warnings: [],
          }
        return {
          content: [{ type: 'text', text: 'done' }],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        }
      },
    })

    const first = await generateText({
      model,
      tools: { refund: aiTool },
      prompt: 'refund A42',
      stopWhen: stepCountIs(2),
    })
    assert.equal(first.text, 'done')
    assert.equal(first.toolResults.length, 1)
    const pending = first.toolResults[0].output
    assert.equal(pending.status, 'pending_approval')
    assert.equal(pending.tool, 'orders.refund')
    assert.match(pending.approval.summary, /orders\.refund/)
    assert.match(pending.approval.summary, /orderId=A42/)
    assert.equal(state.writes.length, 0, 'approval request must not execute the business write')
    assert.equal(guardrail.approvals().find((row) => row.requestId === pending.requestId).status, 'pending')

    // Owner cannot self-approve (even via the real tool path); the manager approves, then the
    // same key is an idempotent replay through generateText's tool loop.
    await assert.rejects(guardrail.decide(owner, pending.requestId, 'approve'), (error) => error instanceof GuardrailError && error.code === 'DENIED')
    const approved = await guardrail.decide(manager, pending.requestId, 'approve')
    assert.equal(approved.status, 'completed')
    assert.equal(state.writes.length, 1)

    const second = await generateText({
      model,
      tools: { refund: aiTool },
      prompt: 'refund A42 again',
      stopWhen: stepCountIs(2),
    })
    assert.equal(second.text, 'done')
    const replayed = second.toolResults[0].output
    assert.equal(replayed.status, 'completed')
    assert.equal(replayed.idempotent, true)
    assert.equal(state.writes.length, 1, 'replay must not write again')

    // Read tools are not approval-gated; input is validated by the real ai tool schema before execute.
    const readTool = tool(
      guardrailToVercelTool(guardrail, 'orders.lookup', {
        description: 'Read an order',
        inputSchema: jsonSchema({
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        }),
        principal: owner,
      }),
    )
    let readCalls = 0
    const readModel = new MockLanguageModelV4({
      doGenerate: async () => {
        readCalls += 1
        if (readCalls % 2 === 1)
          return {
            content: [{ type: 'tool-call', toolCallId: 'read-1', toolName: 'lookup', input: JSON.stringify({ id: 'A41' }) }],
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage,
            warnings: [],
          }
        return {
          content: [{ type: 'text', text: 'ok' }],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        }
      },
    })
    const readResult = await generateText({
      model: readModel,
      tools: { lookup: readTool },
      prompt: 'look up A41',
      stopWhen: stepCountIs(2),
    })
    assert.equal(readResult.toolResults[0].output.status, 'completed')
    assert.deepEqual(JSON.parse(readResult.toolResults[0].output.output), { id: 'A41', state: 'delivered' })
  },
)

test(
  'LangGraph: real @langchain/langgraph@1.8.2 StateGraph node + interrupt()/Command(resume) works',
  { skip: !frameworks.available.langgraph && '@langchain/langgraph not installed; run npm ci --prefix guardrails --ignore-scripts' },
  async () => {
    const { Annotation, StateGraph, START, END, MemorySaver, interrupt, Command } = frameworks.langgraph
    const { guardrail, state } = createOrdersGuardrail()

    // Structural tool shape invokes the kernel and returns the pending approval result.
    const toolShape = guardrailToLangGraphTool(guardrail, 'orders.refund', { description: 'Refund an order', schema: { type: 'object' } })
    assert.deepEqual(Object.keys(toolShape).sort(), ['description', 'invoke', 'name', 'schema'])
    const direct = await toolShape.invoke({ orderId: 'L1', idempotencyKey: 'refund-L1' }, { configurable: { principal: owner } })
    assert.equal(direct.status, 'pending_approval')
    assert.equal(state.writes.length, 0)
    await guardrail.decide(manager, direct.requestId, 'reject')
    assert.equal(state.writes.length, 0)

    // Real StateGraph node: interrupt() with the adapter's payload, resume after manager approval.
    const node = guardrailToLangGraphNode(guardrail, 'orders.refund')
    const graphNode = async (graphState, config) => {
      const out = await node(graphState, config)
      const payload = langGraphInterruptFromResult(out.guardrail)
      if (payload) return interrupt(payload)
      return out
    }
    const GraphState = Annotation.Root({
      input: Annotation(),
      guardrail: Annotation(),
      tool: Annotation(),
      thread: Annotation(),
    })
    const graph = new StateGraph(GraphState)
      .addNode('refund', graphNode)
      .addEdge(START, 'refund')
      .addEdge('refund', END)
      .compile({ checkpointer: new MemorySaver() })
    const first = await graph.invoke(
      { input: { orderId: 'L2', idempotencyKey: 'refund-L2' }, thread: 'thread-1' },
      { configurable: { thread_id: '1', principal: owner } },
    )
    assert.ok(Array.isArray(first.__interrupt__) && first.__interrupt__.length === 1, 'graph should interrupt for approval')
    const payload = first.__interrupt__[0].value
    assert.equal(payload.tool, 'orders.refund')
    assert.equal(state.writes.length, 0)
    assert.equal(guardrail.approvals().find((row) => row.requestId === payload.requestId).status, 'pending')

    await assert.rejects(guardrail.decide(owner, payload.requestId, 'approve'), (error) => error instanceof GuardrailError && error.code === 'DENIED')
    const approved = await guardrail.decide(manager, payload.requestId, 'approve')
    assert.equal(approved.status, 'completed')
    assert.equal(state.writes.length, 1)

    const resumed = await graph.invoke(
      new Command({ resume: { decision: 'approve', requestId: payload.requestId } }),
      { configurable: { thread_id: '1', principal: owner } },
    )
    assert.equal(resumed.guardrail.status, 'completed', 'resumed node reads the stored receipt')
    assert.equal(resumed.guardrail.idempotent, true)
    assert.equal(state.writes.length, 1, 'resume must not execute the write a second time')

    // Replaying the node on the same approved business key returns the completed receipt.
    const replay = await node(
      { input: { orderId: 'L2', idempotencyKey: 'refund-L2' } },
      { configurable: { principal: owner } },
    )
    assert.equal(replay.guardrail.status, 'completed')
    assert.equal(replay.guardrail.idempotent, true)
    assert.equal(state.writes.length, 1)
  },
)

test('Mastra and Dify remain structural-only with explicit caveats (no real install/server in this pass)', async () => {
  const pkg = JSON.parse(await readFile(resolve('guardrails/package.json'), 'utf8'))
  assert.equal(pkg.devDependencies['@mastra/core'], undefined)
  assert.equal(pkg.dependencies['@mastra/core'], undefined)
  assert.equal(pkg.dependencies['dify'], undefined)
  const readme = await readFile(resolve('guardrails/README.md'), 'utf8')
  const doc = await readFile(resolve('docs/guardrails-package.md'), 'utf8')
  for (const text of [readme, doc]) {
    assert.match(text, /Mastra/)
    assert.match(text, /structural/i)
    assert.match(text, /Dify/)
  }
})
