import type { AppMode, AppArgs, AppResult } from '../contracts/app.js'
import { DshError } from '../contracts/errors.js'
import type { AppEvent, AppOptions, AppOutcome } from './app-events.js'

/**
 * Browser-safe error for gateway clients. It shares the unified error model
 * with the host: the same codes and per-code defaults, plus the HTTP response
 * status and request id when the failure came from the gateway. The message is
 * always the code, and client-only codes (for example `NETWORK_ERROR`) keep
 * working even though they are not server codes.
 */
export class ClientError extends DshError<string> {
  constructor(code: string, status?: number, requestId?: string) {
    super(code, undefined, {
      ...(status !== undefined && { status }),
      ...(requestId !== undefined && { requestId }),
    })
    this.name = 'ClientError'
  }
}

export type ClientEvent<M extends AppMode> =
  | { type: 'status'; status: 'processing' }
  | { type: 'result'; result: AppResult<M> }

type RequestOptions = AppOptions
export type Client<M extends AppMode> = {
  run(input: string, ...args: AppArgs<M>): Promise<AppResult<M>>
  stream(input: string, ...args: AppArgs<M>): AsyncIterableIterator<ClientEvent<M>>
}

export interface ComposedClient {
  run(input: string, options?: RequestOptions): Promise<AppOutcome>
  stream(input: string, options?: RequestOptions): AsyncGenerator<AppEvent>
}
