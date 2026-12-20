import { z } from 'zod'
import { AppError, type Code } from '../../contracts/errors.js'
import { invalid } from '../../connectors/base.js'
import { bounded } from '../../connectors/openapi.js'
import { demoHttpOrigins, httpSteps, isDemoHttpHost, type HttpPlan, type HttpStepReport } from '../../connectors/http-plan.js'
import type { OAuthRoute } from './connector-auth.js'
import type { httpOperations, HttpBinding, HttpService } from './connector-http.js'
import { connectorSources, sourceId, type ConnectorSources } from './connector-sources.js'
import { connectorFields } from './connectors.js'

// Slots identify the systems in the plan, never user-provided URLs or DSH refs.
export const stagingSources = z.record(z.string().regex(/^(?:primary|service[2-6])$/), sourceId)
export const stagingTarget = z.strictObject({
  id: connectorFields.id, slot: z.enum(['live', 'draft']), revision: z.string().regex(/^[0-9a-f]{24}$/),
  user: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), input: z.string().min(1).max(2000),
  sources: stagingSources, demoChange: z.boolean().optional(),
})
export type StagingTarget = z.infer<typeof stagingTarget>
export interface StagingResult {
  ok: boolean
  plan: HttpPlan
  rounds: HttpStepReport[][]
  repairs: { step: number; responsePath: NonNullable<HttpStepReport['responseRepair']> }[]
  count: number
  code?: Code
}

function denied(): never { throw new AppError('DENIED') }

export function connectorStaging(tenant: string, demo: boolean, http: ReturnType<typeof httpOperations>,
  staging: ConnectorSources | undefined, production: ConnectorSources | undefined, protectedURLs: readonly string[]) {
  if (staging && (demo || !Array.isArray(staging.grants))) invalid()
  const hosts = new Set<string>()
  const routes: OAuthRoute[] = []
  if (staging) {
    // Keep even the OAuth exchange away from production. Absolute issuers
    // must come from the host's staging grant, never a field in the draft.
    const canonical = (url: URL) => url.origin.replace(/\.(?=:|$)/, '')
    const reserved = new Set(protectedURLs.map(s => canonical(new URL(s))))
    const checked = (value: string) => {
      const url = URL.parse(value)
      if (!url || url.protocol !== 'https:' || isDemoHttpHost(url) || reserved.has(canonical(url))) invalid()
      return url.origin
    }
    for (const grant of staging.grants) {
      if (!grant || production?.grants.some(g => g.alias === grant.alias || g.ref === grant.ref)) invalid()
      const origin = checked(grant.baseURL)
      hosts.add(origin)
      if (grant.profile?.kind === 'oauth2' && !grant.profile.path.startsWith('/')) {
        checked(grant.profile.path)
        routes.push({ origin, endpoint: grant.profile.path })
      }
    }
  }
  const grants = connectorSources(staging, hosts)
  const allowed = grants.view()
  type Read = Pick<HttpBinding, 'name' | 'apps' | 'policy' | 'plan'>
  async function stage({ name, apps, policy, plan }: Read, target: StagingTarget,
    signal: AbortSignal, check: () => Promise<void>, reverify = false): Promise<StagingResult> {
    const { id, sources, revision, user, input, demoChange } = target
    const steps = httpSteps(plan)
    if (steps.some(s => s.method !== 'GET') || (demoChange && !demo)) denied()
    const slots = [...new Set(steps.flatMap(s => s.service ? [s.service] : []))]
    if (Object.keys(sources).length !== (demo ? 0 : slots.length + 1)) invalid()
    function service(slot: string): HttpService {
      const serviceId = slot === 'primary' ? id : slot
      if (demo) return { id: serviceId, baseURL: demoHttpOrigins[0], token: '' }
      const grant = allowed.find(g => g.alias === sources[slot])
      if (!grant) denied()
      const { baseURL, authHeader, profile, alias: sourceId } = grant
      const resolveSecret = grants.select({ id, baseURL, profile, authHeader, sourceId })
      if (!resolveSecret) denied()
      return { id: serviceId, baseURL, authHeader, profile, sourceId, resolveSecret, token: '' }
    }
    // Build every binding from scratch. Nothing from the production credential
    // vault, including its URLs, auth settings or refresh callbacks, is copied.
    const binding = { ...service('primary'), name, apps, policy, routes, revision: 'staging:' + revision,
      services: slots.map(service) }
    const rounds: HttpStepReport[][] = []
    const principal = { tenant, user }
    await check()
    try {
      return await bounded<StagingResult>(signal, 30000, async deadline => {
        async function read(current: HttpPlan, adaptive: boolean) {
          const trace: HttpStepReport[] = []
          rounds.push(trace)
          const result = await http.run({ ...binding, plan: { ...current, autoRepairResponse: adaptive } },
            principal, apps[0], input, deadline, check, undefined, trace, undefined, demoChange)
          await check()
          deadline.throwIfAborted()
          const count = Array.isArray(result) ? result.length : 1
          if (!count || trace.length !== steps.length ||
              trace.some(t => !t.calls || !t.records || t.alternate || t.skippedErrors || t.failed))
            throw new AppError('INSUFFICIENT_EVIDENCE')
          return count
        }

        // One adaptive run, then verify the candidate end-to-end with repair
        // disabled. Do not return a partial patch or change runtime policy.
        const count = await read(plan, true)
        const repairs = rounds[0].flatMap(t =>
          t.responseRepair ? [{ step: t.step, responsePath: t.responseRepair }] : [])
        if (!repairs.length && !reverify) return { ok: true, plan, rounds, repairs, count }
        const candidate = structuredClone(plan)
        const nodes = httpSteps(candidate)
        for (const change of repairs) nodes[change.step - 1].responsePath = change.responsePath
        const verified = await read(candidate, false)
        return { ok: true, plan: candidate, rounds, repairs, count: verified }
      })
    } catch (error) {
      await check()
      if (!(error instanceof AppError) || ['DENIED', 'REVISION_CONFLICT', 'ABORTED'].includes(error.code)) throw error
      return { ok: false, plan, rounds, repairs: [], count: 0, code: error.code }
    }
  }
  return { stage, view: grants.view }
}
