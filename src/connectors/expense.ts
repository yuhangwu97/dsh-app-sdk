import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { idInput, invalid, readConnector, type HttpConnectorPolicy } from './base.js'
import { businessCatalog } from './business-catalog.js'
import { businessHttp } from './business-http.js'

export interface ExpenseStatusOptions extends Omit<HttpConnectorPolicy, 'name' | 'description'> {
  baseURL: string
  name?: string
  description?: string
}

const owner = z.object({ tenant: idInput, user: idInput, expenseId: idInput })
const output = businessCatalog.getExpense.output
  .pick({ expenseId: true, status: true, revision: true })
  .extend({ reference: businessCatalog.submitExpense.output.shape.reference })
export const expenseStatusFields = Object.keys(output.shape)

/** Look up an approved expense ID for the authenticated employee. No caller-supplied owner. */
export function expenseStatusTool(options: ExpenseStatusOptions) {
  if (!idInput.safeParse(options?.tenant).success) invalid()
  const read = businessHttp(options).read('/tenants/{tenant}/users/{user}/expenses/{expenseId}')
  return readConnector({
    ...options,
    name: options.name ?? 'getMyExpenseStatus',
    description: options.description ?? '按报销单号查询本人报销进度、单据版本和回执号。',
    output,
    async read(expenseId, context) {
      const { tenant, user } = context.principal
      if (!idInput.safeParse(user).success) throw new AppError('DENIED')
      const raw = await read({ tenant, user, expenseId }, context)
      // Prove ownership before readConnector strips the private fields.
      const result = owner.safeParse(raw)
      if (!result.success || result.data.tenant !== tenant ||
          result.data.user !== user || result.data.expenseId !== expenseId)
        throw new AppError('DENIED')
      return raw
    },
  })
}
