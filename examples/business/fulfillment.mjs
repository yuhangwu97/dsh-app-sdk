// Synthetic after-sales desk. Each write has a separate review and service receipt.
import { createApp, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'

const sales = { orderId: 'SO-8', status: '已签收', totalCents: 45000, revision: 3 }
const ticket = { ticketId: 'T-2', status: '待处理', revision: 1 }
const employee = { employeeId: 'E13', departmentId: 'support', status: '在职' }
const purchase = { orderId: 'PO-3', status: '报价已核实', totalCents: 21000, revision: 1 }
const west = { warehouseId: 'WEST', sku: 'BAT-6', available: 5, revision: 1 }
const east = { ...west, warehouseId: 'EAST', available: 0 }
const receipts = new Map()
const tenant = 'shop'
const sessions = new Map([['desk', 'lin'], ['sales-manager', 'sales'], ['buyer', 'purchasing'],
  ['dispatcher', 'supervisor'], ['warehouse-manager', 'keeper']])
const operator = who => who.tenant === tenant && who.user === 'lin'

function lookup(record, ...fields) {
  return {
    authorize: (who, input) => operator(who) && fields.every(k => input[k] === record[k]),
    read: () => ({ ...record }),
  }
}

// A service owns the request and version. Its approved payload must match the original exactly.
function action(reviewer, expected, reference, eligible, commit) {
  const authorize = (who, input) => operator(who) && Object.entries(expected).every(([k, v]) => input[k] === v)
  return {
    authorize,
    reviewer: (who, input, { owner }) => who.user === reviewer && authorize(owner, input),
    async execute(input, { idempotencyKey: key, principal, checkAccess }) {
      await checkAccess()
      // Use an actual transaction and a unique business request reference in production.
      const previous = receipts.get(key)
      if (previous?.status === 'completed') return previous.output
      if (previous || !authorize(principal, input) || !eligible(input)) {
        receipts.set(key, { status: 'failed' })
        throw Error('Record changed')
      }
      commit(input)
      const output = { reference }
      receipts.set(key, { status: 'completed', output })
      console.log('业务回执', reference)
      return output
    },
    readReceipt: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
  }
}

const returns = { orderId: sales.orderId, sku: 'BAT-6', quantity: 1, revision: sales.revision }
const assignment = { ticketId: ticket.ticketId, assigneeId: employee.employeeId, revision: ticket.revision }
const movement = { warehouseId: 'WEST', targetWarehouseId: 'EAST', sku: 'BAT-6', quantity: 2, revision: west.revision }
const replenishment = { sku: 'BAT-6', quantity: 3, costCenter: 'OPS', maxTotalCents: 22000, quoteId: 'Q-3' }
const business = {
  getSalesOrder: lookup(sales, 'orderId'), getTicket: lookup(ticket, 'ticketId'),
  getEmployee: lookup(employee, 'employeeId'), getPurchaseOrder: lookup(purchase, 'orderId'),
  getStock: lookup(west, 'warehouseId', 'sku'),
  requestReturn: action('sales', returns, 'R-8',
    a => sales.revision === a.revision && sales.status === '已签收',
    () => { sales.status = '退货申请已受理'; sales.revision++ }),
  assignTicket: action('supervisor', assignment, 'A-2',
    a => ticket.revision === a.revision && employee.status === '在职',
    a => { ticket.status = '已指派'; ticket.assigneeId = a.assigneeId; ticket.revision++ }),
  transferStock: action('keeper', movement, 'M-1',
    a => west.revision === a.revision && west.available >= a.quantity,
    a => { west.available -= a.quantity; east.available += a.quantity; west.revision++; east.revision++ }),
  requestPurchase: action('purchasing', replenishment, 'P-3',
    a => purchase.status === '报价已核实' && purchase.totalCents <= a.maxTotalCents,
    () => { purchase.status = '采购申请已受理'; purchase.revision++ }),
}

// Scripted model for reproducibility. The service never trusts the model to select a reviewer.
let plan
const app = await createApp({
  preset: 'office', tenant, name: 'fulfillment', storage: memoryCheckpointStore(), business,
  authenticate: key => sessions.has(key) ? { tenant, user: sessions.get(key) } : null,
  model: { script: (_, i) => plan[i] ? { tool: plan[i][0], args: plan[i][1] } : '查询完成' },
})
try {
  for (const [session, prompt, calls] of [
    ['sales-manager', '核实订单，申请退货', [['getSalesOrder', { orderId: 'SO-8' }], ['requestReturn', returns]]],
    ['dispatcher', '核实接单员工，指派工单', [['getTicket', { ticketId: 'T-2' }], ['getEmployee', { employeeId: 'E13' }], ['assignTicket', assignment]]],
    ['warehouse-manager', '核对库存，申请调拨', [['getStock', { warehouseId: 'WEST', sku: 'BAT-6' }], ['transferStock', movement]]],
    ['buyer', '核实采购单，申请补货', [['getPurchaseOrder', { orderId: 'PO-3' }], ['requestPurchase', replenishment]]],
  ]) {
    plan = calls
    const pending = await app.run('desk', prompt)
    if (pending.status !== 'pending_approval') throw Error('Expected a review')
    console.log(pending.approval.message)
    const result = await app.resume(session, pending.runId, { decision: 'approve' })
    console.log(result.status)
    if (result.status !== 'completed') break
  }
  console.log(sales.status, ticket.status, ticket.assigneeId, 'WEST', west.available, 'EAST', east.available, purchase.status)
} finally { await app.close() }
