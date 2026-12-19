import type { ConversationApproval, ConversationMetering, ConversationReceipt, ConversationTurn } from './conversation-types.js'

const uuid = /^(?:[\da-fA-F]{8}-[\da-fA-F]{4}-[1-8][\da-fA-F]{3}-[89aAbB][\da-fA-F]{3}-[\da-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/
const transitions = {
  pending: ['pending_approval', 'review'],
  approved: ['pending_approval', 'resume'],
  reconciling: ['pending_approval', 'reconcile'],
  completed: ['completed', 'none'],
  failed_final: ['failed', 'none'],
  rejected: ['rejected', 'none'],
} as const

export function approvalProgress(status: ConversationApproval['status']): ConversationApproval {
  return { status, nextAction: transitions[status][1], canResume: status === 'approved' }
}

type Invalid = () => never
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const label = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && /\S/.test(v)

// Shared by the host projection and dependency-free client. Never expose raw tool output.
export function projectReceipt(status: 'completed' | 'failed_final', raw: unknown, invalid: Invalid): ConversationReceipt {
  if (!object(raw) || raw.status !== status) return invalid()
  const receipt: ConversationReceipt = { status }
  const fields = status === 'completed' ? ['reference', 'digest', 'target'] : ['code']
  for (const key of ['reference', 'digest', 'target', 'code']) {
    const value = raw[key]
    if (value === undefined) continue
    if (!fields.includes(key) || !label(value, 1024)) return invalid()
    Object.assign(receipt, { [key]: value })
  }
  return receipt
}

export function projectMetering(raw: unknown, invalid: Invalid): ConversationMetering {
  if (!object(raw) || !label(raw.model, 128) || !label(raw.requestId, 128)) return invalid()
  const result: ConversationMetering = { requestId: raw.requestId, model: raw.model }
  if (raw.usage !== undefined) {
    if (!object(raw.usage)) return invalid()
    const { inputTokens, outputTokens, totalTokens, cacheReadTokens } = raw.usage
    if (!count(inputTokens) || !count(outputTokens) || !count(totalTokens) || inputTokens + outputTokens !== totalTokens ||
      (cacheReadTokens !== null && (!count(cacheReadTokens) || cacheReadTokens > inputTokens))) return invalid()
    result.usage = { inputTokens, outputTokens, totalTokens, cacheReadTokens }
  }
  if (raw.budget !== undefined) {
    if (!object(raw.budget)) return invalid()
    const { status, amount } = raw.budget
    if (!count(amount) || (status !== 'held' && status !== 'estimated' && status !== 'billed')) return invalid()
    result.budget = { status, amount }
  }
  return result
}

export function readProgress(turn: ConversationTurn, raw: Record<string, unknown>, invalid: Invalid) {
  if (raw.metering !== undefined) turn.metering = projectMetering(raw.metering, invalid)
  const { approval, receipt } = raw
  if (approval === undefined && receipt === undefined) return
  if (!turn.runId || !uuid.test(turn.runId) || !object(approval) || typeof approval.status !== 'string' ||
      !Object.hasOwn(transitions, approval.status)) return invalid()
  const status = approval.status as ConversationApproval['status']
  const next = approvalProgress(status)
  if (turn.status !== transitions[status][0] || approval.nextAction !== next.nextAction ||
      approval.canResume !== next.canResume) return invalid()
  turn.approval = next
  if (status === 'completed' || status === 'failed_final') turn.receipt = projectReceipt(status, receipt, invalid)
  else if (receipt !== undefined) return invalid()
}
