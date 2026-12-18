/** Wire types shared by the host and the dependency-free browser client. */
export type PendingApproval = {
  status: 'pending_approval'
  runId: string
  approval: { tool: string; message: string }
}

export type RuntimeEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'tool.start' | 'tool.result'; name: string }
