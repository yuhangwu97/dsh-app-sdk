import { requireDsh } from './dependencies.js'

export type DshWebFetchHttp = typeof import('@deepseek-ai/dsh-web-fetch-http')
export type DshToolWeb = typeof import('@deepseek-ai/dsh-tool-web')

/** Load DSH's bounded HTTP fetch provider. */
export function loadDshWebFetchHttp(): DshWebFetchHttp {
  return requireDsh<DshWebFetchHttp>('@deepseek-ai/dsh-web-fetch-http')
}

/** Load DSH's fetch-output renderer (HTML-to-text envelope). */
export function loadDshToolWeb(): DshToolWeb {
  return requireDsh<DshToolWeb>('@deepseek-ai/dsh-tool-web')
}
