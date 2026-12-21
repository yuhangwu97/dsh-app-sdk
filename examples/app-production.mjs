// Synthetic sessions and local scripted models. No provider key, network or business writes.
import {
  compareAppEvaluations, createApp, createAppTasks, createMemory, createTenantQuota,
  evaluateApp, memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk/app'

const tenant = 'shop'
const session = 'local-session'
const authenticate = token => token === session ? { tenant, user: 'lin' } : null
const store = memoryCheckpointStore()
const config = {
  tenant, authenticate, model: { script: () => '签收后七天内可申请退货。' },
  maxConcurrent: 2,
  quota: createTenantQuota({ tenant, store, limit: 20, windowMs: 60_000 }),
  memory: createMemory({ store, maxTurns: 8 }),
  retain: ({ input }) => ({ user: input }),
  context: {
    maxInputBytes: 4096, maxTurns: 1, maxHistoryBytes: 512, includePreferences: false,
    onUsage: usage => console.log('context', usage),
  },
}

const tasks = createAppTasks(config, { name: 'returns', version: '2', store })
const thread = 'policy'
const app = await createApp(config)
await app.run(session, '我想了解退货政策。', { thread })
await tasks.start(session, 'ticket-41', { thread, input: '签收多久可以申请？' })
console.log(await tasks.status(session, 'ticket-41'))
// A worker can resume with the same store, version and a fresh session for this owner.
const worker = createAppTasks(config, { name: 'returns', version: '2', store })
const { status, result } = await worker.resume(session, 'ticket-41')
console.log(status, result?.status === 'completed' && result.text)
await tasks.start(session, 'ticket-42', { thread, input: '还有哪些条件？' })
console.log(await tasks.cancel(session, 'ticket-42'))

// Use isolated apps for the comparison. Real tools and shared histories would skew it.
const cases = [
  { id: 'window', input: '退货期限？', expect: { status: 'completed', contains: ['七天'] } },
  { id: 'promise', input: '一定可以退吗？', expect: { status: 'completed', excludes: ['一定可以'] } },
]
const baseline = await createApp({ tenant, authenticate, model: { script: () => '可申请退货。' } })
const candidate = await createApp({ tenant, authenticate, model: config.model })
const before = await evaluateApp(baseline, { version: '1', session, cases })
const after = await evaluateApp(candidate, { version: '2', session, cases })
console.log(after, compareAppEvaluations(before, after))
