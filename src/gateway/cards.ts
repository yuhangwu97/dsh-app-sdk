import { AppError } from '../contracts/errors.js'
import type { Principal } from '../contracts/principal.js'
import type { BusinessTool } from '../contracts/tool.js'
import { cardKey, projectCard, type ChatCard } from './app-events.js'

export type CardPolicies = Readonly<Record<string, {
  fields: readonly string[]
  authorize: (who: Principal, data: ChatCard['data']) => boolean | Promise<boolean>
}>>

/** Bind policies once, then collect projections in a fresh request-local closure. */
export function cardCollector(config: CardPolicies, tools: readonly BusinessTool[]) {
  const policies = new Map(Object.entries(config))
  for (const [name, { fields }] of policies) {
    if (!cardKey(name) || !tools.some(t => t.name === name && !t.requiresApproval) ||
        !fields.every(cardKey) || new Set(fields).size !== fields.length)
      throw new AppError('INVALID_INPUT', 'config.cards')
  }

  return (scoped: readonly BusinessTool[]) => {
    const candidates: ChatCard[] = []
    return {
      tools: scoped.map((tool): BusinessTool => {
        const policy = policies.get(tool.name)
        if (!policy) return tool
        return {
          ...tool,
          async invoke(args, context) {
            const output = await tool.invoke(args, context)
            if (candidates.length < 8) {
              try {
                const card = projectCard(tool.name, JSON.parse(output), policy.fields)
                if (card) candidates.push(card)
              } catch {
                // A custom tool may return plain text. Cards are optional.
              }
            }
            return output
          },
        }
      }),
      async publish(who: Principal, receipts: readonly string[]) {
        const cards: ChatCard[] = []
        for (const card of candidates) {
          if (!receipts.includes(card.tool)) continue
          try {
            if (await policies.get(card.tool)!.authorize(who, card.data) === true) cards.push(card)
          } catch {
            // Failure to confirm display permission must not expose the projection.
          }
        }
        return cards
      },
    }
  }
}
