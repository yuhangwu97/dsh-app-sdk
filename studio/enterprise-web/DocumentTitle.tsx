/**
 * Adapted from @deepseek-ai/dsh-client-ui-layout 0.2.2-rc.5 (MIT), src/client/DocumentTitle.tsx.
 * Copyright (c) 2026 DeepSeek. See ./THIRD_PARTY_NOTICES.md for the license text.
 *
 * Vendored locally so the Studio workbench does not deep-import DSH UI sources.
 * Runtime behavior is unchanged; only the type and stylesheet imports are local.
 */
/** Browser title selection follows the active main panel without subscribing the frame. */
import { useEffect } from 'react'
import type { DocumentTitleProps } from './frame-types.ts'

export type { DocumentTitleProps }

/**
 * Project the selected durable session title into the browser title and
 * restore the build-selected product title when unmounted.
 * @param props - Selected session title projection.
 * @returns No rendered content.
 */
export function DocumentTitle({ useSessions, usePanelInfo, productTitle }: DocumentTitleProps): null {
  const showSessionTitle = usePanelInfo(info => info.activePanelId === null)
  const title = useSessions((state) => {
    const current = Object.values(state.byId)
      .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
    return !showSessionTitle || current === undefined ? undefined : state.byId[current]?.title
  })
  useEffect(() => {
    document.title = title === undefined ? productTitle : `${title} — ${productTitle}`
    return () => { document.title = productTitle }
  }, [productTitle, title])
  return null
}
