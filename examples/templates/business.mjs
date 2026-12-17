import { loadApprovedPlugins, openApiGetTool, z } from '@yuhangwu97/dsh-app-sdk'

// Replace this one-record grant with an authoritative per-user policy before adding users.
function ticketTool(principal, env) {
  const baseURL = env.DSH_TICKET_API
  const id = env.DSH_TICKET_ID
  const token = env.DSH_TICKET_TOKEN
  if (!baseURL?.startsWith('https://') || !token?.trim() || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(id ?? ''))
    throw Error('Provide an HTTPS DSH_TICKET_API, DSH_TICKET_ID and a scoped DSH_TICKET_TOKEN')

  const path = '/tickets/{id}'
  const operationId = 'getTicket'
  return openApiGetTool({
    name: 'ticket_status',
    description: 'Look up the status of one authorized ticket by ID.',
    tenant: principal.tenant,
    authorize: (who, requested) => who.user === principal.user && requested === id,
    token: () => token,
    baseURL,
    path,
    operationId,
    document: {
      openapi: '3.1.0',
      paths: {
        [path]: {
          get: {
            operationId,
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
            responses: { 200: { description: 'Ticket ID and status' } },
          },
        },
      },
    },
    // The connector verifies the returned ID and passes only the selected field to the model.
    output: z.object({ status: z.enum(['open', 'pending', 'closed']) }),
  })
}

export async function businessCapabilities(principal, env) {
  const tools = env.DSH_ENABLE_TICKETS === '1' ? [ticketTool(principal, env)] : []
  // Never derive this policy or the manifest location from an HTTP request.
  const plugins = env.DSH_TRUST_CALC === '1'
    ? await loadApprovedPlugins(new URL('./plugins.json', import.meta.url), {
        trust: true,
        allow: { 'dsh-calc-tool@0.1.0': ['calc'] },
      })
    : []
  return { tools, plugins }
}
