import { businessCatalog } from './business-catalog.js'
import { ownedStatusTool, type ExpenseStatusOptions } from './expense.js'

export type OrderStatusOptions = ExpenseStatusOptions

const output = businessCatalog.getSalesOrder.output
  .pick({ orderId: true, status: true, revision: true })
  .extend({ reference: businessCatalog.requestReturn.output.shape.reference })
export const orderStatusFields = Object.keys(output.shape)

/** Read an authorized employee's own order status without disclosing amounts or shipping details. */
export function orderStatusTool(options: OrderStatusOptions) {
  return ownedStatusTool(options, {
    field: 'orderId', output, name: 'getMyOrderStatus',
    description: '按订单号查询本人订单状态、订单版本和回执号。',
  })
}
