import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { verifyEnterprise, type EnterpriseVerification } from './verify.js'
import { parseEnterpriseReport, targets } from './report.js'
import {
  directorySchema,
  externalKnowledgeSchema,
  checkDirectory,
  checkExternalKnowledge,
} from './production-access.js'
import { billingSchema, checkBilling } from './production-billing.js'
import {
  restoreSchema,
  sustainedLoadSchema,
  checkRestore,
  checkSustainedLoad,
  targetURL,
} from './production-reliability.js'
import { liveModelSchema, checkLiveModel } from './production-model.js'

const remote = (value: string) => targetURL.safeParse(value).success
export const productionSchema = z.strictObject({
  directory: directorySchema
    .refine((c) => remote(c.gatewayURL) && remote(c.directoryURL))
    .optional(),
  externalKnowledge: externalKnowledgeSchema
    .refine((c) => remote(c.dify.baseURL) && remote(c.ragflow.baseURL))
    .optional(),
  liveModel: liveModelSchema.optional(),
  billing: billingSchema.optional(),
  restore: restoreSchema.optional(),
  sustainedLoad: sustainedLoadSchema.optional(),
})
export type ProductionConfig = z.input<typeof productionSchema>
type Target = (typeof targets)[number]
type Check = (signal: AbortSignal) => Promise<{ passed: boolean; metrics: Record<string, number> }>
export interface ProductionOptions {
  allowPaid?: boolean
  allowLoad?: boolean
  signal?: AbortSignal
  /** Local isolation check only. Use sustainedLoad.maxP95Ms for remote traffic. */
  maxP95Ms?: number
}

/** Use only with deployment-owned configuration. Validate every section before the first request. */
export async function verifyProduction(
  input: ProductionConfig = {},
  options: ProductionOptions = {},
) {
  const config = productionSchema.safeParse(input)
  if (!config.success) throw new AppError('INVALID_INPUT', 'Invalid production configuration')
  const { directory, externalKnowledge, liveModel, billing, restore, sustainedLoad } = config.data
  if (liveModel && options.allowPaid !== true)
    throw new AppError('INVALID_INPUT', 'Live model requires explicit paid authorization')
  if (sustainedLoad && options.allowLoad !== true)
    throw new AppError('INVALID_INPUT', 'Sustained load requires explicit authorization')
  const probes: NonNullable<EnterpriseVerification['probes']> = {}
  const evidence = new Map<string, Record<string, number>>()
  const signal = options.signal
  function register(id: Target, check: Check) {
    probes[id] = async (deadline) => {
      const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
      stop.throwIfAborted()
      const result = await check(stop)
      if (deadline.aborted) return false
      evidence.set(id, result.metrics)
      return !stop.aborted && result.passed
    }
  }
  if (directory) register('directory', (s) => checkDirectory(directory, s))
  if (externalKnowledge)
    register('externalKnowledge', (s) => checkExternalKnowledge(externalKnowledge, s))
  if (liveModel) register('liveModel', (s) => checkLiveModel(liveModel, s, true))
  if (billing) register('billing', (s) => checkBilling(billing, s))
  if (restore) register('restore', (s) => checkRestore(restore, s))
  if (sustainedLoad) register('sustainedLoad', (s) => checkSustainedLoad(sustainedLoad, s))
  const report = await verifyEnterprise({
    probes,
    requireTarget: true,
    maxP95Ms: options.maxP95Ms,
    timeoutMs: Math.max(650000, ((sustainedLoad?.durationSeconds ?? 0) + 120) * 1000),
  })
  return parseEnterpriseReport({
    ...report,
    checks: report.checks.map((c) =>
      evidence.has(c.id) ? { ...c, evidence: evidence.get(c.id) } : c,
    ),
  })
}
