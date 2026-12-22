import { createHash } from 'node:crypto'
// Server integration for a generated enterprise project. Importing this file starts no listener.
import { AppError, createAgent, loadDshPlugin } from '@yuhangwu97/dsh-app-sdk'
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'
import {
  createEnterpriseConsole,
  createStudioQueue,
  createStudioScheduler,
  createMultiTenantConsoleHandler,
  createPublishedAppHandler,
} from '@yuhangwu97/dsh-app-studio'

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

// Keep model (including credentials and upstream URL) inside the server closure.
export function modelProvider({ id, name, model, rates }) {
  if (!model?.name || !['deepseek', 'openai'].includes(model.protocol))
    throw new AppError('INVALID_INPUT')
  const config = { ...model }
  return {
    id, name, model: config.name, rates,
    async execute({ instruction, input, principal, signal, checkAccess }) {
      const agent = createAgent({ model: config, checkAccess })
      const { text, usage } = await agent.run([instruction, input].join('\n\n'), principal, signal)
      return { text, usage: usage ?? null }
    },
  }
}

// tenants: [{ tenant, name, store, studio, providers }]. Bootstrap each tenant once at provisioning time.
// authenticate(token, signal) must look up the current session. allow must check the app entitlement.
// An external directory can supply allowReviewer(principal, signal) to recheck
// reviewers during recovery and administrators during unattended connector probes.
export function createStudioHost({
  tenants, origin, sso, authenticate = sso?.authenticate, allow, allowReviewer, publishOrigin, authenticateApp = sso?.authenticateApp, embedOrigins,
}) {
  if (typeof allow !== 'function' || (allowReviewer !== undefined && typeof allowReviewer !== 'function'))
    throw new AppError('INVALID_INPUT')
  const slots = tenants.map(({ name, tenant, store, studio, providers, billing, apiKeys, templateRecipients,
    vectors, webhooks, schedules, queue: config, connectors, connectorSources, connectorStagingSources,
    demoConnectors, localWebhookReceiver, modelManagement }) => {
    const instance = createEnterpriseConsole({ tenant, store, studio, providers, apiKeys, modelManagement, connectorAllow: allow,
      templateRecipients, vectors, webhooks, connectors, connectorSources, connectorStagingSources,
      demoConnectors, localWebhookReceiver })
    const onError = error => console.error('Studio worker', tenant, error.code)
    const scheduler = schedules === true ? createStudioScheduler({ console: instance, store, allow, onError }) : undefined
    const queue = config === undefined ? undefined : createStudioQueue({ console: instance, store, config, allow, onError })
    const watch = demoConnectors === true || !!connectorStagingSources?.grants?.length
    return { name, console: instance, billing, scheduler, queue, watch, notify: !!webhooks?.targets?.length, onError }
  })
  let running = false
  function startWorkers() {
    if (running) throw new AppError('REVISION_CONFLICT')
    running = true
    const stops = slots.flatMap(slot => [
      slot.scheduler?.start(),
      slot.queue?.start(),
      slot.console.startFlowRecovery(slot.onError, allowReviewer),
      slot.watch && slot.console.startConnectorWatch(slot.onError, allowReviewer),
      slot.notify && slot.console.startWebhooks(slot.onError),
    ]).filter(Boolean)
    return async () => {
      await Promise.all(stops.map(stop => stop()))
      running = false
    }
  }
  const handler = createMultiTenantConsoleHandler({ tenants: slots, origin, authenticate, publishOrigin })
  // Require an explicit resolver for the employee-facing HTTP service.
  const publishedHandler = publishOrigin ? createPublishedAppHandler({
    origin: publishOrigin, tenants: slots.map(slot => slot.console),
    authenticate: authenticateApp, allow, embedOrigins,
  }) : undefined
  const resolveApp = authenticateApp ?? authenticate
  const consoles = new Map(slots.map(slot => [slot.console.tenant, slot.console]))

  async function invoke(token, request, signal = AbortSignal.timeout(60000)) {
    if (typeof token === 'string' && token.startsWith('dsh_app_')) {
      const binding = consoles.get(token.slice('dsh_app_'.length).split('.')[0])
      if (!binding) throw new AppError('DENIED')
      return binding.runWithApiKey(token, request, allow, signal)
    }
    const who = await resolveApp(token, signal)
    const admin = who && consoles.get(who.tenant)
    if (!admin) throw new AppError('DENIED')
    return admin.runPublished(who, request, async (principal, app) => {
      const fresh = await resolveApp(token, signal)
      return fresh?.tenant === principal.tenant && fresh?.user === principal.user
        && (await allow(principal, app, signal)) === true
    }, signal, createHash('sha256').update(token).digest('hex'))
  }
  return {
    startWorkers,
    queueFor: tenant => slots.find(slot => slot.console.tenant === tenant)?.queue,
    handler: sso ? sso.wrapConsole(handler) : handler,
    publishedHandler: sso && publishedHandler ? sso.wrapApp(publishedHandler) : publishedHandler,
    invoke,
  }
}
