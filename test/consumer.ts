import { Pool } from 'pg'
import {
  createApp,
  createMemory,
  memoryCheckpointStore,
  createAgentTeam,
  type RunTrace,
  type ModelUsage,
  markdownKnowledge,
  createAgent,
  workflow,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createSyncBatches,
  type SyncBatchProgress,
  SyncConflictError,
  syncKnowledge,
  type SyncReport,
  evaluateRetrieval,
  rerankKnowledge,
  documentToMarkdown,
  importDocument,
} from '@yuhangwu97/dsh-app-sdk/knowledge'
import {
  createTenantUsageMonitor,
  type TenantUsageSnapshot,
  createTenantQuota,
  estimateTokenCost,
} from '@yuhangwu97/dsh-app-sdk/governance'
import {
  type GatewayEvent,
  createHttpHandler,
  createTenantGateway,
  oauthIntrospection,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  durableWorkflow,
  dag,
  approvalCheckpoint,
} from '@yuhangwu97/dsh-app-sdk/orchestration'
import {
  loadPlugins,
} from '@yuhangwu97/dsh-app-sdk/runtime'
import {
  searchPluginMarket,
  searchPlugins,
  loadProfilePlugins,
} from '@yuhangwu97/dsh-app-sdk/tooling'
import {
  postgresKeywordIndex,
  postgresKnowledge,
  postgresCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk/postgres'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
const toolSpec = tool({
  name: 'read_course',
  description: 'Return lesson count',
  input: z.object({ id: z.string() }),
  output: z.number(),
  authorize: (p, args) => p.user === args.id,
  execute: ({ id }) => id.length,
})
const bot = createAgent({ tools: [toolSpec], model: { script: scripted('ok') } })
const flow = workflow<string>()
  .step((s) => s.length)
  .step((n) => n.toFixed(0))
const p: Promise<string> = flow.run('123', { tenant: 'one', user: 'user' })
void bot
void p
// @ts-expect-error A numeric input must not be accepted.
flow.run(13, { tenant: 'one', user: 'user' })

const delivery = workflow<string>()
  .parallel({ stock: async (s) => s.length, price: (s) => s.toUpperCase() }, { concurrency: 2 })
  .branch(
    (v) => v.stock > 0,
    (v) => v.price,
    () => false as const,
  )
const estimate: Promise<string | false> = delivery.run('x', { tenant: 'store', user: 'l' })
void estimate
// @ts-expect-error The prior step has a string or false, not a stock property.
delivery.step((v) => v.stock)
const knowledge = markdownKnowledge()
knowledge.upsert({ tenant: 'store', id: 'x', revision: '1', markdown: 'available' })
const gateway = createTenantGateway<string>({
  authenticate: (s) => (s ? { tenant: 'store', user: 'l' } : null),
  tenants: [
    {
      tenant: 'store',
      knowledge,
      validateAnswer: ({ answer, citations }) => citations.some((p) => p.text === answer),
      agent: { model: { protocol: 'openai', baseURL: 'http://127.0.0.1:8080/v1', name: 'local' } },
    },
  ],
})
gateway.search('session', 'available')
// @ts-expect-error Only host session IDs accepted here.
gateway.search({ tenant: 'store', user: 'l' }, 'available')
const authenticated = createTenantGateway({
  authenticateForOperation: oauthIntrospection({
    endpoint: 'https://login.example.test/introspect',
    issuer: 'https://login.example.test',
    clientId: 'sdk', clientSecret: 'fixture', audience: 'api',
    scopes: { search: ['read'] },
    resolvePrincipal: ({ subject, clientId }) =>
      clientId === 'portal' ? { tenant: 'store', user: subject } : null,
  }),
  tenants: [{ tenant: 'store', knowledge, agent: {} }],
})
authenticated.search('token', 'available')
// @ts-expect-error Introspection accepts only Bearer token strings.
authenticated.search({ tenant: 'store', user: 'l' }, 'available')
const installed = await loadPlugins(new URL('./plugins.json', import.meta.url))
createAgent({ plugins: installed })

const pool = new Pool()
const migration: string = postgresKeywordIndex
void migration
const persistent = postgresKnowledge({ tenant: 'school', reader: pool, keywordIndex: true })
const review = approvalCheckpoint<{ id: string }, string>({
  name: 'review',
  version: '1',
  store: postgresCheckpointStore({ tenant: 'school', pool: new Pool() }),
  authorize: ({ reviewer }) => reviewer.user === 'admin',
  execute: async (state) => state.id,
})
review.pause('run', { id: '1' }, { tenant: 'school', user: 'owner' })
// @ts-expect-error Wrong snapshot shape
review.pause('run', { id: 3 }, { tenant: 'school', user: 'owner' })
const usage: ModelUsage | null = (await bot.run('ping', { tenant: 'school', user: 'owner' })).usage
void usage
void persistent

const handler = createHttpHandler(gateway, { heartbeatMs: 1000 })
void handler
void searchPlugins('calculator')[0].version
void loadProfilePlugins
const file = { filename: 'lab.docx', data: new Uint8Array(10) }
const text: Promise<string> = documentToMarkdown(file)
void text
const input = { ...file, tenant: 'school', id: 'manual', revision: '1' }
void importDocument(knowledge, input)
void importDocument(persistent, input)
// @ts-expect-error Reader permissions must be an array of IDs.
void importDocument(knowledge, { ...input, readers: true })

const team = createAgentTeam({
  supervisor: { model: { script: scripted('ok') } },
  specialists: [{ name: 'orders', description: 'Check orders', agent: { tools: [toolSpec] } }],
  authorize: (who, { specialist }) => who.tenant === 'store' && specialist === 'orders',
  onTrace(t: RunTrace) {
    void t.durationMs
  },
})
const memory = createMemory()
const support = createTenantGateway<string>({
  authenticate: (session) => (session ? { tenant: 'store', user: 'l' } : null),
  tenants: [
    {
      tenant: 'store',
      agent: {},
      team,
      memory,
      chatWith: 'team',
      retain: ({ input }) => ({ user: input }),
    },
  ],
})
const plan = dag<string>()
  .node('reply', [], ({ input, signal }) => support.chat('session', 't', input, signal))
  .node('cost', ['reply'], ({ deps }) =>
    estimateTokenCost(deps.reply.usage, { inputPerMillion: 2, outputPerMillion: 5 }),
  )
const amount: number | null = (await plan.run('delivery', { tenant: 'store', user: 'l' })).results
  .cost
void amount
// @ts-expect-error The callback can see only declared dependencies.
plan.node('invalid', ['cost'], ({ deps }) => deps.reply)
// @ts-expect-error Unknown dependency name.
plan.node('typo', ['answer'], () => true)
// @ts-expect-error Retrying a write is not a supported DAG policy.
plan.node('write', [], () => true, { retry: { maxAttempts: 2, on: ['DENIED'] } })
// @ts-expect-error The team gateway accepts a host session ID.
support.team({ tenant: 'store', user: 'l' }, 'hello')
void (await support.chat('session', 'thread', 'hello')).delegations?.[0].specialist
// Custom applications may still expose the three original methods without SDK traces.
void createHttpHandler({
  search: gateway.search,
  ask: gateway.ask,
  async run(...args) {
    const { trace, ...publicResult } = await gateway.run(...args)
    return publicResult
  },
})

const snapshot: SyncReport = await syncKnowledge(knowledge, {
  tenant: 'store',
  source: 'updates',
  reportPartial: true,
  changes: [{ op: 'upsert', id: 'course', markdown: 'Sample' }],
})
void snapshot.created
const conflict: SyncReport['results'] | undefined = new SyncConflictError(snapshot.results).completed
void conflict
const batches = createSyncBatches({
  tenant: 'store', source: 'updates', readers: ['l'],
  index: knowledge, store: memoryCheckpointStore(),
  authorize: ({ principal }) => principal.user === 'editor',
})
const editor = { tenant: 'store', user: 'editor' }
const changes = [{ op: 'upsert', id: 'course', markdown: 'Sample' }] as const
const applied: SyncBatchProgress = await batches.apply('a', changes, editor)
void applied.completed
void (await batches.status('a', editor)).total
void (await batches.reconcile('a', changes, editor)).status
// @ts-expect-error Batch readers are controlled by the host.
void batches.apply('a', [{ ...changes[0], readers: ['guest'] }], editor)
const reranked = rerankKnowledge(knowledge, async (_, rows) => rows.map(() => 1))
const metrics = await evaluateRetrieval(
  reranked,
  [{ principal: { tenant: 'store', user: 'l' }, query: 'Sample', relevant: ['course#p1'] }],
  1,
)
void metrics.recallAtK
const store = memoryCheckpointStore()
const flowWithReview = durableWorkflow<{ id: string }>({
  name: 'issue',
  version: '1',
  store,
  authorize: () => true,
})
  .step('format', (record) => record.id.toUpperCase(), { idempotent: true })
  .approval('review', (_, ctx) => ctx.reviewer.user === 'manager')
  .step('count', (text) => text.length, { reconcileOnError: true, readReceipt: () => null })
void flowWithReview.reconcile('run', editor, { step: 'count', attempt: 1 })
const count: Promise<number> = flowWithReview.result('run', { tenant: 'store', user: 'l' })
void count
// @ts-expect-error The last step produces a number.
flowWithReview.step('invalid', (value: string) => value)
const monitor = createTenantUsageMonitor({
  rates: { inputPerMillion: 2, outputPerMillion: 4 },
  thresholds: { failed: 1 },
  onAlert: (alert) => { void alert.metric },
})
const totals: TenantUsageSnapshot = monitor.snapshot()
void totals.estimatedCost
const quota = createTenantQuota({ tenant: 'store', limit: 10, windowMs: 60000, store })
void createTenantGateway({
  authenticate: () => null,
  tenants: [
    {
      tenant: 'store',
      agent: { onTrace: monitor.onTrace },
      quota,
      onAudit(event: GatewayEvent) {
        void event.status
      },
    },
  ],
})
void searchPluginMarket

import {
  createOrganizationPolicy,
  createKnowledgeGovernance,
  createAuditJournal,
  createBudget,
  createBudgetRouter,
} from '@yuhangwu97/dsh-app-sdk/governance'
import { createPilotTool } from '@yuhangwu97/dsh-app-sdk/tooling'
import {
  type EnterpriseReport,
  verifyEnterprise,
  enterpriseReportHtml,
} from '@yuhangwu97/dsh-app-studio'

const org = createOrganizationPolicy({
  tenant: 'store', grants: [{role:'staff', operations:['search']}],
  member: who => ({...who, active:true, roles:['staff'], groups:[], department:'ops', position:'agent'}),
})
const audit = createAuditJournal({
  tenant: 'store', secret:'synthetic-test-key-only'.repeat(2), store:memoryCheckpointStore(),
  authorizeRead: () => false,
})
const pilot = createPilotTool({pilot:'finance',policy:org,authorize:()=>false,read:()=>null})
const governed = createKnowledgeGovernance({
  tenant:'store', source: {search:async()=>[]},versions:()=>[],
})
createTenantGateway({
  authenticate: () => null, tenants: [{ tenant:'store', agent:{tools:[pilot]},
    knowledge:governed.knowledge, authorizeOperation:org.authorizeOperation, audit }],
})
const ledger = createBudget({ tenant:'store', period:'test', ceiling: 100, store:memoryCheckpointStore() })
createBudgetRouter({budget:ledger, routes:[{id:'offline',reserve:50,model:{script:()=>'ok'},
  rates:{inputPerMillion:1,outputPerMillion:2}}]})
const validateReport = async () => {
  const report: EnterpriseReport = await verifyEnterprise({ requireTarget: true, probes:{directory:async()=>false} })
  return enterpriseReportHtml(report)
}
void validateReport

import {
  createEnterpriseConsole,
  createConsoleHandler,
  verifyProduction,
  type ProductionConfig,
  type ConsoleAction,
} from '@yuhangwu97/dsh-app-studio'
const adminPanel = createEnterpriseConsole({tenant:'store',store:memoryCheckpointStore()})
createConsoleHandler({console:adminPanel,origin:'https://admin.example.org',authenticate:()=>null})
createTenantGateway({
  authenticate:()=>null,tenants:[{tenant:'store',agent:{tools:[pilot]},
    authorizeOperation:adminPanel.grant('support', org.authorizeOperation)}],
})
async function reviewProduction(config:ProductionConfig,version:number):Promise<ConsoleAction> {
  const report:EnterpriseReport = await verifyProduction(config, {allowLoad:false,allowPaid:false})
  return {version,type:'report',report}
}
void reviewProduction

// createApp is one async factory for single-operation, composed and integrated configs.
const unified = await createApp({
  tenant: 'store',
  authenticate: (session) => (session ? { tenant: 'store', user: 'l' } : null),
  model: { script: () => '{"ok":true}' },
})
const outcome = await unified.run('session', 'hello')
const structured = await unified.generate('session', 'hello', { output: z.object({ ok: z.boolean() }) })
const server = await unified.listen(0)
await unified.close()
void outcome
void structured
void server
