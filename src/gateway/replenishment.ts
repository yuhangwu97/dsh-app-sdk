import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { idInput } from '../connectors/base.js'
import type { BusinessResult } from '../connectors/business.js'
import { AppError } from '../contracts/errors.js'
import type { Context } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import type { EnterpriseIdentity } from '../governance/office-identity.js'
import type { ApprovalDraft } from '../orchestration/tool-approval.js'

const request = z.strictObject({ sku: idInput })
const demand = request.extend({ warehouseId: idInput, costCenter: idInput, quantity: z.int().positive() })
const quote = demand.extend({ quoteId: idInput, totalCents: z.int().positive() })
export type PurchaseDemand = z.infer<typeof demand>
export type PurchaseQuote = z.infer<typeof quote>
export interface ReplenishmentOptions {
  warehouseId: string
  sources: readonly string[]
  minimum: number
  /** Defaults to minimum for every supplying warehouse. */
  reserves?: Readonly<Record<string, number>>
  costCenter: string
  quote(request: Readonly<PurchaseDemand>, context: Context): PurchaseQuote | Promise<PurchaseQuote>
}
export type StockRequest = { sku: string; requestId: string }
export type StockNotice = { status: 'sufficient' | 'over_budget'; sku: string; available: number; shortage: number }

export function stockReplenishment(options: ReplenishmentOptions): ReplenishmentOptions {
  const parsed = z.strictObject({
    warehouseId: idInput, sources: z.array(idInput).max(32),
    minimum: z.int().positive(), reserves: z.record(idInput, z.int().nonnegative()).optional(),
    costCenter: idInput, quote: z.custom<ReplenishmentOptions['quote']>(f => typeof f === 'function'),
  }).safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'replenishment')
  const { sources, warehouseId, reserves } = parsed.data
  if (new Set([warehouseId, ...sources]).size !== sources.length + 1 ||
      Object.keys(reserves ?? {}).some(key => !sources.includes(key)))
    throw new AppError('INVALID_INPUT', 'replenishment.sources')
  return parsed.data
}

/** The model selects a SKU. Locations, safety levels, cost center and prices come from the host. */
export function stockPlanner(options: ReplenishmentOptions, tools: BusinessTool[], directory: EnterpriseIdentity) {
  const { warehouseId, minimum, sources, costCenter, quote: lookup, reserves } = stockReplenishment(options)
  const stock = tools.find(t => t.name === 'getStock')
  const budget = tools.find(t => t.name === 'getBudget')
  const targets = Object.freeze(['transferStock', 'requestPurchase'])
  if (!stock || !budget || !targets.every(name => tools.some(t => t.name === name && t.requiresApproval)))
    throw new AppError('INVALID_INPUT', 'replenishment.operations')

  async function plan(args: unknown, ctx: Context): Promise<ApprovalDraft | StockNotice> {
    const input = request.safeParse(args)
    if (!input.success) throw new AppError('INVALID_INPUT')
    const { sku } = input.data
    const owner = ctx.principal
    const member = await directory.member(owner)
    if (!member.warehouses.includes(warehouseId)) throw new AppError('DENIED')
    const read = async (site: string): Promise<BusinessResult<'getStock'>> =>
      JSON.parse(await stock!.invoke({ sku, warehouseId: site }, ctx))
    const { available, revision } = await read(warehouseId)
    const shortage = Math.max(0, minimum - available)
    if (!shortage) return { status: 'sufficient', sku, available, shortage }
    const summary = '补货 · ' + warehouseId + ' · ' + sku + ' · 可用 ' + available + ' · 安全库存 ' + minimum +
      ' · 需补 ' + shortage + ' · 目标版本 ' + revision
    // Never drain another warehouse below its own reserve or place an unapproved partial transfer.
    for (const source of sources) {
      if (!member.warehouses.includes(source)) continue
      const from = await read(source)
      const floor = reserves && Object.hasOwn(reserves, source) ? reserves[source] : minimum
      if (from.available - floor >= shortage) return {
        owner, tool: 'transferStock', summary,
        input: { warehouseId: source, targetWarehouseId: warehouseId, sku, quantity: shortage, revision: from.revision },
      }
    }
    const funds: BusinessResult<'getBudget'> = JSON.parse(await budget!.invoke({ costCenter }, ctx))
    const order = Object.freeze({ sku, warehouseId, costCenter, quantity: shortage })
    await ctx.checkAccess?.()
    ctx.signal.throwIfAborted()
    const result = quote.safeParse(await lookup(order, ctx))
    ctx.signal.throwIfAborted()
    await ctx.checkAccess?.()
    if (!result.success) throw new AppError('INVALID_OUTPUT', 'quote')
    const { quoteId, totalCents, ...quotedDemand } = result.data
    if (!isDeepStrictEqual(quotedDemand, order)) throw new AppError('INVALID_OUTPUT', 'quote')
    if (funds.availableCents < totalCents) return { status: 'over_budget', sku, available, shortage }
    return {
      owner, tool: 'requestPurchase', summary,
      input: { sku, quantity: shortage, costCenter, quoteId, maxTotalCents: totalCents },
    }
  }

  const trigger: BusinessTool = {
    name: 'replenishStock', description: '检查 SKU 的安全库存，优先跨仓调拨，否则按已核实的报价和预算申请采购。仅生成待审批申请。',
    parameters: { sku: { type: 'string', required: true } },
    async invoke() { throw new AppError('NOT_CONFIGURED', 'replenishment') },
  }
  const route = Object.freeze({ trigger: trigger.name, targets })
  return { plan, trigger, route, warehouseId, async recheck(draft: ApprovalDraft, context: Context) {
    const stock = await plan({ sku: (draft.input as { sku: string }).sku }, context)
    if (!('tool' in stock) || stock.tool !== draft.tool || stock.summary !== draft.summary ||
        !isDeepStrictEqual(stock.input, draft.input)) throw new AppError('REVISION_CONFLICT')
  } }
}
