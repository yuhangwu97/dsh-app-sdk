// Explicit loopback only. Generate independent case and pickup codes on each run.
import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  createAgentTeam,
  createMemory,
  memoryCheckpointStore,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createHttpHandler,
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const { DSH_APP_BASE_URL: baseURL, DSH_APP_MODEL: name } = process.env
if (!baseURL || !name || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname))
  throw Error('Set a loopback DSH_APP_BASE_URL and DSH_APP_MODEL')
// A reasoning model may use most of a small output budget before emitting text.
const maxTokens = Number(process.env.DSH_TEST_AGENT_MAX_TOKENS ?? 256)
assert(Number.isSafeInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 4096)
const agent = { model: { protocol: 'openai', baseURL, name }, maxTokens, timeoutMs: 90000 }
async function run(pool) {
  const sessions = new Map()
  const store = memoryCheckpointStore()
  const thread = 'support'
  const cases = ['a', 'b'].map((tenant, i) => ({
    principal: { tenant, user: 'lin' },
    session: randomUUID(),
    code: String(randomInt(100000 + i * 200000, 300000 + i * 200000)),
    pickup: String(randomInt(500000 + i * 200000, 700000 + i * 200000)),
    traces: [],
    reads: 0,
  }))
  for (const c of cases) sessions.set(c.session, c.principal)
  function open(tenant) {
    return createMemory({
      store: pool ? postgresCheckpointStore({ tenant, pool: pool(tenant, 'workflow') }) : store,
    })
  }
  function build() {
    return createTenantGateway({
      authenticate: (token) => sessions.get(token) ?? null,
      tenants: cases.map((c) => {
        const { tenant, user } = c.principal
        const lookup = tool({
          name: 'lookup_order',
          description: '根据订单编号查询取件码。id 填订单编号，例如 A41。',
          input: z.object({ id: z.string() }),
          output: z.object({ pickup: z.string() }),
          authorize: (p, { id }) => p.tenant === tenant && p.user === user && id === 'A41',
          execute: () => {
            c.reads++
            return { pickup: c.pickup }
          },
        })
        return {
          tenant,
          agent,
          memory: open(tenant),
          // Retain the case ID as a fact. Replaying the old answer instruction
          // can cause a small model to answer “收到” again on the next turn.
          retain: ({ input }) => {
            const code = /^请记住本次工单编号是 ([0-9]{6})。/.exec(input)?.[1]
            return code ? { user: '工单编号是 ' + code + '。' } : null
          },
          team: createAgentTeam({
            supervisor: agent,
            requiredSpecialists: ['shipping'],
            maxModelCalls: 6,
            maxDelegations: 1,
            specialists: [
              {
                name: 'shipping',
                description: '查询订单的取件码。task 必须包含订单编号。',
                agent: { ...agent, tools: [lookup], requiredTools: ['lookup_order'] },
              },
            ],
            authorize: (p, d) => p.tenant === tenant && p.user === user && d.task.includes('A41'),
            onTrace: (t) => c.traces.push(t),
          }),
        }
      }),
    })
  }
  let listener = createHttpHandler(build(), { timeoutMs: 125000 })
  const server = createServer((req, res) => listener(req, res))
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port + '/v1/'
    async function post(c, path, body, status = 200) {
      const res = await fetch(url + path, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + c.session,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(130000),
      })
      const result = await res.json()
      assert.equal(res.status, status, JSON.stringify(result.error))
      assert.ok(!('trace' in result || 'delegations' in result || 'turns' in result))
      return result
    }
    for (const c of cases) {
      const input = '请记住本次工单编号是 ' + c.code + '。只回复“收到”。'
      await post(c, 'chat', { thread, input })
      const view = await open(c.principal.tenant).read(c.principal, thread)
      assert.deepEqual(view.turns, [{ user: '工单编号是 ' + c.code + '。' }])
    }
    // Recreate the gateway and (for PostgreSQL) its connection pools.
    listener = createHttpHandler(build(), { timeoutMs: 125000 })
    for (const c of cases) {
      const other = cases.find((x) => x !== c)
      const recalled = await post(c, 'chat', {
        thread,
        input: '上一条我告诉你的工单编号是什么？请只回复六位数字。',
      })
      assert.ok(
        recalled.text.includes(c.code) && !recalled.text.includes(other.code),
        'case recall',
      )
      const result = await post(c, 'team', {
        input:
          '请调用 delegate 工具，把“查询订单 A41 的取件码”交给 shipping 专家。拿到结果后只回复六位数字取件码。',
      })
      assert.ok(
        result.text.includes(c.pickup) && !result.text.includes(other.pickup),
        'pickup lookup',
      )
      assert.deepEqual(result.receipts, ['delegate'])
      assert.equal(c.reads, 1)
      assert.deepEqual(
        c.traces.map((t) => t.role),
        ['specialist', 'supervisor'],
      )
      const [child, root] = c.traces
      assert.equal(child.parentSpanId, root.spanId)
      assert.equal(child.traceId, root.traceId)
      assert.equal(result.modelCalls, child.modelCalls + root.modelCalls)
      assert.ok(child.operations.some((o) => o.tool === 'lookup_order' && o.status === 'succeeded'))
      if (child.usage && root.usage)
        assert.equal(result.usage.totalTokens, child.usage.totalTokens + root.usage.totalTokens)
      else assert.equal(result.usage, null)
      assert.ok(!JSON.stringify(c.traces).includes(c.pickup))
      const memory = open(c.principal.tenant)
      const snapshot = await memory.read(c.principal, thread)
      assert.equal(snapshot.turns.length, 1)
      await memory.clear(c.principal, thread, snapshot.version, 'all')
      await assert.rejects(memory.assertCurrent(c.principal, thread, snapshot.version), {
        code: 'DENIED',
      })
      sessions.delete(c.session)
      await post(c, 'chat', { thread, input: '工单编号？' }, 403)
      await post(c, 'team', { input: '取件码？' }, 403)
      console.log(
        'PASS',
        pool ? 'PostgreSQL' : 'memory',
        c.principal.tenant,
        'recall, specialist lookup, clear, revocation',
        { teamCalls: result.modelCalls, teamTokens: result.usage?.totalTokens ?? null },
      )
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

if (process.argv.includes('--postgres')) {
  const { withDatabase } = await import('./database.mjs')
  await withDatabase(({ pool }) => run(pool))
} else await run()
