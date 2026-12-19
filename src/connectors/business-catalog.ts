import { z } from 'zod'
import { idInput } from './base.js'

type Fields = Readonly<Record<string, string | number>>

const revision = z.int().positive()
const quantity = z.int().positive()
const cents = z.int().nonnegative()
const halfDays = z.number().nonnegative().refine(value => Number.isSafeInteger(value * 2))
const status = z.string().max(64).regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*$/u)
const receipt = z.object({ reference: idInput })
const employee = { employeeId: idInput }
const stock = { warehouseId: idInput, sku: idInput }
const order = z.object({ orderId: idInput })
const orderSummary = z.object({ orderId: idInput, status, totalCents: cents, revision })

/** Read projections list the keys that must match the request. Every write has a review summary. */
export const businessCatalog = {
  getEmployee: {
    domain: 'hr',
    description: '查询员工的部门编号和任职状态。',
    input: z.object(employee),
    output: z.object({ ...employee, departmentId: idInput, status }),
    match: ['employeeId'],
  },
  getLeaveBalance: {
    domain: 'hr',
    description: '查询员工可用假期天数和余额版本。',
    input: z.object(employee),
    output: z.object({ ...employee, availableDays: halfDays, revision }),
    match: ['employeeId'],
  },
  requestLeave: {
    domain: 'hr',
    description: '提交请假审批。使用余额版本，起止日期为 YYYY-MM-DD，请假天数以半天为单位。',
    input: z.object({
      ...employee, startDate: z.iso.date(), endDate: z.iso.date(), days: halfDays.positive(), revision,
    }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `请假 · 员工 ${a.employeeId} · ${a.startDate} 至 ${a.endDate} · ${a.days} 天 · 余额版本 ${a.revision}`,
  },

  getBudget: {
    domain: 'finance',
    description: '查询成本中心的可用预算（整数分）和预算版本。',
    input: z.object({ costCenter: idInput }),
    output: z.object({ costCenter: idInput, availableCents: cents, revision }),
    match: ['costCenter'],
  },
  getExpense: {
    domain: 'finance',
    description: '查询报销单金额（整数分）、状态和单据版本。',
    input: z.object({ expenseId: idInput }),
    output: z.object({ expenseId: idInput, amountCents: cents.positive(), status, revision }),
    match: ['expenseId'],
  },
  submitExpense: {
    domain: 'finance',
    description: '提交报销审批。使用已核实的发票编号、金额（整数分）和成本中心预算版本。',
    input: z.object({ costCenter: idInput, amountCents: cents.positive(), invoiceId: idInput, revision }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `报销 · 成本中心 ${a.costCenter} · 发票 ${a.invoiceId} · ${a.amountCents} 分 · 预算版本 ${a.revision}`,
  },

  getStock: {
    domain: 'inventory',
    description: '按仓库和 SKU 查询可用库存数量及版本。',
    input: z.object(stock),
    output: z.object({ ...stock, available: z.int().nonnegative(), revision }),
    match: ['warehouseId', 'sku'],
  },
  reserveStock: {
    domain: 'inventory',
    description: '提交库存预留审批。使用指定仓库和 SKU 的库存版本。',
    input: z.object({ ...stock, quantity, revision }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `预留库存 · 仓库 ${a.warehouseId} · SKU ${a.sku} · 数量 ${a.quantity} · 库存版本 ${a.revision}`,
  },
  transferStock: {
    domain: 'inventory',
    description: '提交跨仓调拨审批。使用调出仓库 warehouseId 的库存版本，调入仓库为 targetWarehouseId。',
    input: z.object({ ...stock, targetWarehouseId: idInput, quantity, revision }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `库存调拨 · ${a.warehouseId} → ${a.targetWarehouseId} · SKU ${a.sku} · 数量 ${a.quantity} · 调出库存版本 ${a.revision}`,
  },

  getPurchaseOrder: {
    domain: 'procurement',
    description: '查询采购单状态、总额（整数分）和版本。',
    input: order,
    output: orderSummary,
    match: ['orderId'],
  },
  requestPurchase: {
    domain: 'procurement',
    description: '按已核实的报价单和成本中心提交采购审批。总额上限使用整数分。',
    input: z.object({
      sku: idInput, quantity, costCenter: idInput, maxTotalCents: cents.positive(), quoteId: idInput,
    }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `采购 · 报价单 ${a.quoteId} · 成本中心 ${a.costCenter} · SKU ${a.sku} · 数量 ${a.quantity} · 总额上限 ${a.maxTotalCents} 分`,
  },

  getSalesOrder: {
    domain: 'sales',
    description: '查询销售订单状态、总额（整数分）和版本。',
    input: order,
    output: orderSummary,
    match: ['orderId'],
  },
  requestReturn: {
    domain: 'sales',
    description: '按销售订单、SKU 和订单版本提交退货审批。',
    input: z.object({ orderId: idInput, sku: idInput, quantity, revision }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `退货 · 销售订单 ${a.orderId} · SKU ${a.sku} · 数量 ${a.quantity} · 订单版本 ${a.revision}`,
  },

  getTicket: {
    domain: 'service',
    description: '查询服务工单状态及版本。',
    input: z.object({ ticketId: idInput }),
    output: z.object({ ticketId: idInput, status, revision }),
    match: ['ticketId'],
  },
  assignTicket: {
    domain: 'service',
    description: '提交服务工单指派审批。使用工单版本和接单人编号。',
    input: z.object({ ticketId: idInput, assigneeId: idInput, revision }),
    output: receipt,
    match: [],
    message: (a: Fields) =>
      `工单指派 · 工单 ${a.ticketId} · 接单人 ${a.assigneeId} · 工单版本 ${a.revision}`,
  },
} as const
