import type { MarketIndex, MarketPlugin, MarketVersion } from '@deepseek-ai/dsh-plugin-market-index'
import { requireDsh } from './dependencies.js'

export type { MarketIndex, MarketPlugin, MarketVersion }
export type DshMarket = typeof import('@deepseek-ai/dsh-plugin-market-index')

/** Load DSH's market index parser. Index content is still parsed by DSH's own validator. */
export function loadDshPluginMarketIndex(): DshMarket {
  return requireDsh<DshMarket>('@deepseek-ai/dsh-plugin-market-index')
}
