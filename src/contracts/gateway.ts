import type { Principal } from './principal.js'

export type GatewayOperation = 'run' | 'team' | 'chat' | 'search' | 'ask' | 'sync'

export type GatewayStatus = 'succeeded' | 'denied' | 'throttled' | 'cancelled' | 'failed'

export interface GatewayEvent {
  requestId: string
  operation: GatewayOperation
  status: GatewayStatus
  durationMs: number
}

export type OperationAuthenticator<Session> = (
  session: Session,
  operation: GatewayOperation,
  signal?: AbortSignal,
) => Principal | null | Promise<Principal | null>

export type OAuthSubject = Readonly<{
  issuer: string
  subject: string
  clientId: string
}>

export type PrincipalResolver = (
  subject: OAuthSubject,
  signal: AbortSignal,
) => Principal | null | Promise<Principal | null>
