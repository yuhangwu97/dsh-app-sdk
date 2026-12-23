import test from 'node:test'
import assert from 'node:assert/strict'
import { tool, z } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { createOfficeInbox } from '../dist/gateway/office-inbox.js'

const owner = { tenant: 'shop', user: 'owner' }
const guard = async () => {}

function setup() {
  const store = memoryCheckpointStore()
  const refund = tool({
    name: 'refund',
    description: 'Refund an order',
    input: z.object({ sku: z.string(), quantity: z.int().positive(), costCenter: z.string() }),
    output: z.object({ reference: z.string() }),
    authorize: () => true,
    approval: {
      required: true,
      message: ({ quantity, costCenter }) => '数量 ' + quantity + ' · ' + costCenter,
      reviewer: () => true,
      reconcile: () => null,
    },
    async execute({ quantity }) { return { reference: 'R-' + quantity } },
  })
  const directory = {
    async member(who) {
      return {
        tenant: who.tenant, user: who.user, active: true, employeeId: 'e-' + who.user,
        roles: ['manager'], costCenters: ['CC1', 'CC2'], warehouses: ['W1'],
      }
    },
    authorize: async () => true,
    reviewer: async () => true,
  }
  const planner = {
    warehouseId: 'W1',
    route: { trigger: 'replenishStock', targets: ['refund'] },
    plan: async () => { throw new Error('unused') },
    recheck: async () => {},
  }
  const config = {
    tenant: 'shop',
    authenticate: (session) => session === 'owner-session' ? owner : null,
  }
  const inbox = createOfficeInbox(
    config,
    { name: 'office', version: '1', store },
    directory,
    { routes: { refund: ['manager'] } },
    [refund],
    planner,
  )
  const draft = (quantity, costCenter = 'CC1') => ({
    owner,
    tool: 'refund',
    input: { sku: 'A41', quantity, costCenter },
    summary: '补货 · W1 · A41',
  })
  return { inbox, draft }
}

test('auto approval ids include the canonical input so different requests never return another order', async () => {
  const { inbox, draft } = setup()

  const first = await inbox.router.submit(draft(1), guard)
  assert.equal(first.status, 'pending_approval')
  assert.equal(first.approval.tool, 'refund')
  assert.ok(first.runId)

  // Same summary and SKU, different quantity and cost center: must not reuse the prior order.
  const second = await inbox.router.submit(draft(2), guard)
  assert.equal(second.status, 'pending_approval')
  assert.notEqual(second.runId, first.runId)
  const third = await inbox.router.submit(draft(1, 'CC2'), guard)
  assert.equal(third.status, 'pending_approval')
  assert.notEqual(third.runId, first.runId)
  assert.notEqual(third.runId, second.runId)

  const firstItem = await inbox.service.get('owner-session', first.runId)
  const secondItem = await inbox.service.get('owner-session', second.runId)
  const thirdItem = await inbox.service.get('owner-session', third.runId)
  assert.match(firstItem.message, /数量 1 · CC1/)
  assert.match(secondItem.message, /数量 2 · CC1/)
  assert.match(thirdItem.message, /数量 1 · CC2/)

  // An identical retry still returns the original order without creating a duplicate.
  const retry = await inbox.router.submit(draft(1), guard)
  assert.equal(retry.runId, first.runId)
  assert.equal(retry.status, 'pending_approval')
  const page = await inbox.service.list('owner-session', { view: 'mine', limit: 10 })
  assert.equal(page.items.length, 3)
  assert.equal(new Set(page.items.map(item => item.runId)).size, 3)
})

test('the same summary and input with a different tool cannot share an auto order', async () => {
  const store = memoryCheckpointStore()
  const policyTool = (name, amountField = 'quantity') => tool({
    name,
    description: name,
    input: z.object({ sku: z.string(), quantity: z.int().positive(), costCenter: z.string() }),
    output: z.object({ reference: z.string() }),
    authorize: () => true,
    approval: {
      required: true,
      message: ({ quantity, costCenter }) => '数量 ' + quantity + ' · ' + costCenter,
      reviewer: () => true,
      reconcile: () => null,
    },
    async execute({ quantity }) { return { reference: 'R-' + quantity } },
  })
  const refund = policyTool('refund')
  const replace = policyTool('replace')
  const directory = {
    async member(who) {
      return {
        tenant: who.tenant, user: who.user, active: true, employeeId: 'e-' + who.user,
        roles: ['manager'], costCenters: ['CC1'], warehouses: ['W1'],
      }
    },
    authorize: async () => true,
    reviewer: async () => true,
  }
  const planner = {
    warehouseId: 'W1',
    route: { trigger: 'replenishStock', targets: ['refund', 'replace'] },
    plan: async () => { throw new Error('unused') },
    recheck: async () => {},
  }
  const inbox = createOfficeInbox(
    { tenant: 'shop', authenticate: (session) => session === 'owner-session' ? owner : null },
    { name: 'office', version: '1', store },
    directory,
    { routes: { refund: ['manager'], replace: ['manager'] } },
    [refund, replace],
    planner,
  )
  const draft = (toolName) => ({
    owner,
    tool: toolName,
    input: { sku: 'A41', quantity: 1, costCenter: 'CC1' },
    summary: '补货 · W1 · A41',
  })
  const first = await inbox.router.submit(draft('refund'), guard)
  const second = await inbox.router.submit(draft('replace'), guard)
  assert.equal(first.status, 'pending_approval')
  assert.equal(second.status, 'pending_approval')
  assert.notEqual(second.runId, first.runId)
  assert.equal((await inbox.service.get('owner-session', first.runId)).tool, 'refund')
  assert.equal((await inbox.service.get('owner-session', second.runId)).tool, 'replace')
})
