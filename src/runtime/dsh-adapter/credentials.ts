import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { requireDsh } from './dependencies.js'

export type { CredentialProvider }
export type DshCredentials = typeof import('@deepseek-ai/dsh-credentials')

/** Load DSH's credential reference helpers. Host-provided providers still own resolution. */
export function loadDshCredentials(): DshCredentials {
  return requireDsh<DshCredentials>('@deepseek-ai/dsh-credentials')
}
