/**
 * Minimal local type projections of the DSH shell contracts the workbench frame
 * consumes (adapted from the props used by @deepseek-ai/dsh-client-ui-layout
 * 0.2.2-rc.5, MIT). No upstream runtime code is copied here; the workbench
 * supplies these hooks and slots itself. See ./THIRD_PARTY_NOTICES.md.
 */
import type { ReactNode } from 'react'

export type AppFrameSlot =
  | 'sidebar'
  | 'main'
  | 'rightbar'
  | 'shell.bottom'
  | 'shell.overlay'
  | 'shell.leading'

export interface LayoutInfo {
  viewportWidth: number
  sidebar: number
  rightbar?: number
  narrowExpanded?: boolean
  rightbarShown?: boolean
  rightbarTrack?: boolean
  rightbarFullscreen?: boolean
  rightbarInstant?: boolean
}

export interface LayoutActions {
  setViewportWidth(width: number): void
  setSidebar(width: number): void
  setRightbar(width: number): void
  toggleSidebar(): void
}

export interface SessionSummary {
  title?: string
  retainedBy: { mainView?: number }
}

export interface SessionState {
  byId: Record<string, SessionSummary>
}

export interface PanelInfo {
  activePanelId: string | null
}

export type HookSelector<State> = <Result>(select: (state: State) => Result) => Result

/** Props the workbench's Frame wrapper supplies to the local AppFrame. */
export interface AppFrameProps {
  useStore: HookSelector<{ layoutInfo: LayoutInfo }>
  useSessions: HookSelector<SessionState>
  usePanelInfo: HookSelector<PanelInfo>
  useFoldedLandscape: HookSelector<boolean>
  actions: LayoutActions
  renderSlot(
    slot: AppFrameSlot,
    params: Record<string, unknown>,
    options?: { entryKey?: string },
  ): ReactNode
  t(key: string, params?: Record<string, unknown>): string
}

/** Props for the browser title projection. */
export interface DocumentTitleProps {
  useSessions: HookSelector<SessionState>
  usePanelInfo: HookSelector<PanelInfo>
  /** Build-configured or localized product title. */
  productTitle: string
}
