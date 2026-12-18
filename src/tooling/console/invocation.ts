import { z } from 'zod'

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
export type RecoveryKey = true | string
export const input = z.string().trim().min(1).max(2000)
export const invocation = z.strictObject({
  id: key, input, requestId: key, checkpoint: z.enum(['start', 'pause', 'resume', 'status']).optional(),
})
export type StudioInvocation = z.input<typeof invocation>
