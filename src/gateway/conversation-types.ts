import type { ModelUsage } from '../contracts/model.js'
import type { AskResult } from '../contracts/app.js'
import type { ChatCard } from './app-events.js'

export interface QuestionField {
  name: string
  label: string
  type: 'text' | 'textarea' | 'select' | 'multiselect' | 'date' | 'confirm' | 'file'
  options?: readonly { value: string; label: string }[]
  required?: boolean
}

export interface ConversationQuestion {
  id: string
  title: string
  fields: readonly QuestionField[]
}

export type ConversationAnswers = Record<string, string | string[]>
export type ConversationDecision = 'approve' | 'reject' | 'reconcile'

/** The next action is for an authorized reviewer, never an applicant capability. */
export interface ConversationApproval {
  status: 'pending' | 'approved' | 'reconciling' | 'completed' | 'failed_final' | 'rejected'
  nextAction: 'review' | 'resume' | 'reconcile' | 'none'
  canResume: boolean
}

export type ConversationReceipt =
  | { status: 'completed'; reference?: string; target?: string; digest?: string }
  | { status: 'failed_final'; code?: string }

export interface ConversationMetering {
  requestId: string
  model: string
  usage?: ModelUsage
  /** Millionths of CNY for this request. A final zero is distinct from a pending hold. */
  budget?: { status: 'held' | 'estimated' | 'billed'; amount: number }
}

export interface ConversationTurn {
  id: string
  input: string
  status: 'running' | 'waiting_input' | 'pending_approval' | 'completed' | 'cancelled' | 'failed' | 'rejected'
  text: string
  question?: ConversationQuestion
  cards?: readonly ChatCard[]
  runId?: string
  approval?: ConversationApproval
  receipt?: ConversationReceipt
  metering?: ConversationMetering
  taskId?: string
  citations?: AskResult['citations']
}

export interface ConversationSnapshot {
  thread: string
  turns: readonly ConversationTurn[]
}

export interface ConversationList {
  threads: string[]
}
