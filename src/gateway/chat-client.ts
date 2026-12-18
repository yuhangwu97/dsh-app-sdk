import type { AppMode, AppArgs, AppResult } from '../contracts/app.js'
import type { AppEvent, AppOptions, AppOutcome } from './app-events.js'

export class ClientError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(code)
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
