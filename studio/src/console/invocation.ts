import { z } from 'zod'
import { idInput } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
export type RecoveryKey = true | string
export const input = z.string().trim().min(1).max(2000)
export const invocation = z.strictObject({
  id: key, input, requestId: key, expectedRevision: z.int().positive().optional(), lookupId: idInput.optional(),
  confirmReview: z.literal(true).optional(), confirmExecution: z.literal(true).optional(),
  checkpoint: z.enum(['start', 'pause', 'resume', 'status']).optional(),
})
export type StudioInvocation = z.input<typeof invocation>
