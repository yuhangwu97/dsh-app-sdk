/** Shared HTTP shapes, independent of the server runtime. */
export type InboxView = 'mine' | 'pending' | 'handled'
export type InboxFilter = { view?: InboxView; cursor?: string; limit?: number }
export type InboxDecision = { decision: 'approve' | 'reject' | 'reconcile'; comment?: string; expectedRevision?: string }
export type InboxEvent = {
  user: string; at: number; action: InboxDecision['decision'] | 'withdraw' | 'assign'
  role?: string; comment?: string; assignee?: string
}
export type InboxItem = {
  runId: string; tool: string; owner: string; message: string; createdAt: number
  status: 'pending_approval' | 'running' | 'completed' | 'failed' | 'rejected' | 'withdrawn'
  revision?: string
  stage?: string; canResume?: boolean; overdue: boolean; reference?: string; assignee?: string; history: InboxEvent[]
}
export type InboxPage = { items: InboxItem[]; cursor?: string }
