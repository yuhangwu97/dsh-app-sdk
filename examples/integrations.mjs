import {
  AppError,
  loadSkill,
  mcpTool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  difyKnowledge,
} from '@yuhangwu97/dsh-app-sdk/knowledge'

const orderId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)

// Build once per tenant from trusted host configuration. The host connects and closes the MCP client.
export async function createReturnsGateway({
  tenant,
  authenticate,
  model,
  dify,
  client,
  clientVersion = 2,
  authorizeOrder,
  plugins = [],
  onTrace,
}) {
  if (
    typeof authenticate !== 'function' ||
    typeof dify?.allowDocument !== 'function' ||
    typeof authorizeOrder !== 'function'
  )
    throw new AppError('INVALID_INPUT', 'Session, document and order checks are required')

  const knowledge = difyKnowledge({ ...dify, tenant })
  const lookup = mcpTool({
    client,
    clientVersion,
    name: 'lookup_order',
    remoteName: 'orders.lookup',
    description: 'Read the number of days since delivery of this customer’s order.',
    input: z.object({ id: orderId }),
    output: z.object({ daysSinceDelivery: z.int().nonnegative() }),
    authorize: (who, { id }) => who.tenant === tenant && authorizeOrder(who, id),
  })
  const returns = await loadSkill(new URL('./skills/returns/SKILL.md', import.meta.url))

  return createTenantGateway({
    authenticate,
    tenants: [
      {
        tenant,
        knowledge,
        agent: {
          model,
          skills: [returns],
          tools: [lookup],
          requiredTools: [lookup.name],
          plugins,
          onTrace,
        },
      },
    ],
  })
}

// Keep order identifiers out of the Dify query. The model still sees the specific question.
export async function askReturnWindow(gateway, session, id, signal) {
  if (!orderId.safeParse(id).success) throw new AppError('INVALID_INPUT')
  return gateway.ask(session, 'returns', 'How many days remain for order ' + id + '?', signal)
}
