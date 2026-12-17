// Server integration for a generated enterprise project. Importing this file starts no listener.
import {
  AppError, callPluginTool, createAgent, createEnterpriseConsole,
  createMultiTenantConsoleHandler, createPublishedAppHandler, loadDshPlugin,
} from '@yuhangwu97/dsh-app-sdk'

// Only enable this adapter after reviewing and installing the exact dependency in the host.
export async function calculatorPlugin() {
  const name = 'dsh-calc-tool'
  const version = '0.1.0'
  const tools = ['calc']
  const plugin = await loadDshPlugin(name, { from: import.meta.url, version, tools })
  return {
    id: 'calc', name, version, tools, summary: '使用 calc 计算单个表达式，例如 1280 * 0.85。',
    async execute({ input, signal, checkAccess }) {
      await checkAccess()
      const result = await callPluginTool([plugin], 'calc', { expression: input }, { signal })
      return result.text
    },
  }
}

// Provide this function as studio.agent only for tenants allowed to call a paid model.
export function deepSeekStep(apiKey) {
  if (!apiKey?.trim()) throw new AppError('NOT_CONFIGURED')
  return async ({ instruction, input, principal, signal, checkAccess }) => {
    const agent = createAgent({ model: { apiKey }, checkAccess })
    const result = await agent.run([instruction, input].join('\n\n'), principal, signal)
    return result.text
  }
}

// tenants: [{ tenant, name, store, studio }]. Bootstrap each tenant once at provisioning time.
// authenticate(token, signal) must look up the current session. allow must check the app entitlement.
export function createStudioHost({
  tenants, origin, authenticate, allow, publishOrigin, authenticateApp, embedOrigins,
}) {
  if (typeof allow !== 'function') throw new AppError('INVALID_INPUT')
  const slots = tenants.map(({ name, tenant, store, studio }) => ({
    name, console: createEnterpriseConsole({ tenant, store, studio }),
  }))
  const handler = createMultiTenantConsoleHandler({ tenants: slots, origin, authenticate, publishOrigin })
  // Require an explicit resolver for the employee-facing HTTP service.
  const publishedHandler = publishOrigin ? createPublishedAppHandler({
    origin: publishOrigin, tenants: slots.map(slot => slot.console),
    authenticate: authenticateApp, allow, embedOrigins,
  }) : undefined
  const resolveApp = authenticateApp ?? authenticate
  const consoles = new Map(slots.map(slot => [slot.console.tenant, slot.console]))

  async function invoke(token, request, signal = AbortSignal.timeout(60000)) {
    const who = await resolveApp(token, signal)
    const admin = who && consoles.get(who.tenant)
    if (!admin) throw new AppError('DENIED')
    return admin.runPublished(who, request, async (principal, app) => {
      const fresh = await resolveApp(token, signal)
      return fresh?.tenant === principal.tenant && fresh?.user === principal.user
        && (await allow(principal, app, signal)) === true
    }, signal)
  }
  return { handler, publishedHandler, invoke }
}
