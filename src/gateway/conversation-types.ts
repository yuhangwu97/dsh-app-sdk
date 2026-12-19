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

export interface ConversationTurn {
  id: string
  input: string
  status: 'running' | 'waiting_input' | 'pending_approval' | 'completed' | 'cancelled' | 'failed' | 'rejected'
  text: string
  question?: ConversationQuestion
  cards?: readonly ChatCard[]
  runId?: string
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
