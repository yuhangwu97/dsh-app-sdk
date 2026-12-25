// This entire entry point runs locally with synthetic identities, ERP and a scripted model.
import { createApp, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'
import { startDemo } from './replenishment-demo.mjs'

const mode = process.argv[2] ?? 'transfer'
const demo = await startDemo(mode === 'manual' ? 'lost-reply' : mode)
const storage = memoryCheckpointStore()

async function createOffice() {
  return await createApp({
    preset: 'office', name: 'replenishment', tenant: demo.tenant, storage,
    authenticate: demo.authenticate, identity: demo.identity, business: demo.connector,
    replenishment: demo.policy,
    inbox: { receiptAttempts: mode === 'manual' ? 0 : 1, routes: {
      transferStock: ['keeper'],
      requestPurchase: [
        { upToCents: 10000, reviewers: ['buyer'] },
        { reviewers: ['buyer', 'finance'] },
      ],
    } },
    conversations: { authorize: who => who.user === 'employee' },
    model: {
      protocol: 'host',
      name: 'replenishment-demo',
      step: ({ results }) =>
        results.length
          ? { text: '本次未发起写入，请查看库存或预算。' }
          : { tool: 'replenishStock', args: demo.stock },
    },
  })
}

let app
async function boot() {
  app = await createOffice()
  const server = await app.listen()
  const baseURL = 'http://127.0.0.1:' + server.address().port
  return session => createClient({ mode: 'app', baseURL, token: () => session })
}

async function run() {
  let client = await boot()
  const request = { ...demo.stock, requestId: 'restock-001' }
  const thread = 'stock'
  let item
  if (mode === 'chat') {
    const { conversations } = client('employee')
    await conversations.send(thread, '请检查 USB-C 库存，优先调拨，不够再申请采购。')
    // Chat requests return before the agent finishes the turn.
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const turn = (await conversations.read(thread)).turns.at(-1)
      if (turn?.runId) { item = await client('employee').inbox.get(turn.runId); break }
      if (turn?.status === 'failed') throw Error(turn.text)
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    if (!item) throw Error('No restock proposal')
  } else {
    item = await app.replenish('employee', request)
  }
  console.log('补货决策', item)
  if (item.status !== 'pending_approval') return
  const { runId } = item
  if (mode === 'withdraw') return console.log('申请人撤回', await client('employee').inbox.withdraw(runId))
  while (item.status === 'pending_approval') {
    // The demo simulates distinct reviewers. Never auto-approve or impersonate reviewers in production.
    let inbox = client(item.stage).inbox
    const todo = (await inbox.list()).items.find(row => row.runId === runId)
    if (!todo) throw Error('No task for this reviewer')
    console.log('待办', todo.stage, todo.message)
    if (mode === 'assign') {
      console.log('转交给', (await inbox.assign(runId, 'keeper2')).assignee)
      inbox = client('keeper2').inbox
    }
    if (mode === 'conflict') demo.restock()
    if (mode === 'revoked') demo.revoke()
    const decision = mode === 'reject' ? 'reject' : 'approve'
    try {
      item = await inbox.review(runId, { decision, comment: '模拟审核 ' + todo.stage })
    } catch (error) {
      if (mode === 'conflict' && error.code === 'REVISION_CONFLICT') {
        console.log('审批前库存已变动，撤回旧申请', error.code)
        return console.log(await client('employee').inbox.withdraw(runId))
      }
      if (mode !== 'revoked' || error.code !== 'DENIED') throw error
      return console.log('审批前撤权', error.code)
    }
    if (mode === 'manual' && item.status === 'running' && !item.canResume) {
      console.log('仅核对原单回执', item.runId)
      item = await inbox.review(runId, { decision: 'reconcile' })
    }
    if (mode === 'restart' && item.stage === 'finance') {
      await app.close()
      client = await boot()
      console.log('重建应用，复用原存储继续办理', runId)
    }
  }
  if (mode === 'duplicate') console.log('同号查询', await app.replenish('employee', request))
  if (mode === 'chat') console.log('原会话', (await client('employee').conversations.read(thread)).turns.at(-1))
  console.log('申请人进度', await client('employee').inbox.get(runId))
}

try {
  await run()
} finally {
  console.log('业务台账', demo.report())
  await app?.close()
  await demo.close()
}
