import { readProgress } from './conversation-progress.js'
import { cardKey, projectCard } from './app-events.js'
import { ClientError } from './chat-client.js'
import type {
  ConversationAnswers, ConversationDecision, ConversationList, ConversationQuestion, ConversationSnapshot, ConversationTurn, QuestionField,
} from './conversation-types.js'

type Options = { signal?: AbortSignal }
type Post = (body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
const identifier = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && /\S/.test(value)
const turnKey = (value: unknown): value is string => identifier(value) && /^[a-zA-Z0-9_-]+$/.test(value)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function invalid(): never { throw new ClientError('INVALID_RESPONSE') }
function label(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : invalid()
}
function formLabel(value: unknown) {
  const text = label(value)
  return text.length <= 512 ? text : invalid()
}

// Only allow known field types and display strings. Never spread server attributes into a DOM node.
function projectQuestion(raw: unknown): ConversationQuestion {
  if (!record(raw) || !Array.isArray(raw.fields) || !raw.fields.length || raw.fields.length > 16) invalid()
  const names = new Set<string>()
  const fields = raw.fields.map((field: unknown): QuestionField => {
    if (!record(field)) invalid()
    const { name, type, required, options } = field
    if (!cardKey(name) || names.has(name) || (required !== undefined && typeof required !== 'boolean')) invalid()
    names.add(name)
    const base = { name, label: formLabel(field.label), required: required === true }
    switch (type) {
      case 'select':
      case 'multiselect': {
        if (!Array.isArray(options) || !options.length || options.length > 32) invalid()
        const values = new Set<string>()
        return { ...base, type, options: options.map((option: unknown) => {
          if (!record(option)) invalid()
          const value = formLabel(option.value)
          if (values.has(value)) invalid()
          values.add(value)
          return { value, label: formLabel(option.label) }
        }) }
      }
      case 'text':
      case 'textarea':
      case 'date':
      case 'file':
      case 'confirm':
        if (options !== undefined) invalid()
        return { ...base, type }
      default: return invalid()
    }
  })
  return { id: label(raw.id), title: formLabel(raw.title), fields }
}

function projectTurn(raw: unknown, cardsEnabled: boolean): ConversationTurn {
  if (!record(raw)) invalid()
  const { id, input, text, status, runId, taskId, question, cards, citations } = raw
  if (!turnKey(id) || typeof input !== 'string' || input.length > 4096 || typeof text !== 'string' ||
      (status !== 'running' && status !== 'waiting_input' && status !== 'pending_approval' &&
       status !== 'completed' && status !== 'failed' && status !== 'cancelled' && status !== 'rejected')) invalid()
  const turn: ConversationTurn = { id, input, status, text }
  if (runId !== undefined) turn.runId = label(runId)
  if (taskId !== undefined) turn.taskId = label(taskId)
  readProgress(turn, raw, invalid)
  if (status === 'waiting_input') turn.question = projectQuestion(question)
  if (cardsEnabled && cards !== undefined) {
    if (!Array.isArray(cards) || cards.length > 8) invalid()
    turn.cards = cards.map((item: unknown) => {
      if (!record(item)) invalid()
      return projectCard(item.tool, item.data) ?? invalid()
    })
  }
  if (citations !== undefined) {
    if (!Array.isArray(citations)) invalid()
    turn.citations = citations.map((item: unknown) => {
      if (!record(item)) invalid()
      return { id: label(item.id), revision: label(item.revision) }
    })
  }
  return turn
}

export function conversationMethods(post: Post, cards: boolean) {
  async function request(thread: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<ConversationSnapshot> {
    if (!identifier(thread) || (('turnId' in body || body.op !== 'read') && !turnKey(body.turnId)))
      throw new ClientError('INVALID_INPUT')
    const data = await post({ thread, ...body }, signal)
    if (!record(data) || 'error' in data || data.thread !== thread || !Array.isArray(data.turns) || data.turns.length > 32) invalid()
    if (body.op === 'review' && data.turns.length !== 0) invalid()
    const turns = data.turns.map(row => projectTurn(row, cards))
    if (new Set(turns.map(t => t.id)).size !== turns.length) invalid()
    if (body.op === 'read') {
      if (body.turnId !== undefined && turns.some(turn => turn.id !== body.turnId)) invalid()
    } else if (body.op !== 'review') {
      const target = turns.find(turn => turn.id === body.turnId)
      if (!target || (body.op === 'send' && target.input !== body.input)) invalid()
    }
    return { thread, turns }
  }
  return {
    /** List recent thread IDs visible to the current authenticated user. */
    async list(options?: Options): Promise<ConversationList> {
      const data = await post({ op: 'list' }, options?.signal)
      if (!record(data) || 'error' in data || !Array.isArray(data.threads) || data.threads.length > 32 ||
          !data.threads.every(identifier) || new Set(data.threads).size !== data.threads.length) invalid()
      return { threads: data.threads }
    },
    read(thread: string, options?: Options) {
      return request(thread, { op: 'read' }, options?.signal)
    },
    /** Read one authorized turn. A missing turn is not permission to resend a write. */
    async readTurn(thread: string, turnId: string, options?: Options): Promise<ConversationTurn | null> {
      const snapshot = await request(thread, { op: 'read', turnId }, options?.signal)
      return snapshot.turns[0] ?? null
    },
    async send(thread: string, input: string, options?: Options & { turnId?: string }) {
      if (typeof input !== 'string' || !input.trim() || input.length > 4096 || input.trimStart().startsWith('/'))
        throw new ClientError('INVALID_INPUT')
      const turnId = options?.turnId ?? crypto.randomUUID()
      return request(thread, { op: 'send', turnId, input }, options?.signal)
    },
    async answer(thread: string, turnId: string, answers: ConversationAnswers, options: Options & { questionId: string }) {
      if (!identifier(options?.questionId) || !record(answers)) throw new ClientError('INVALID_INPUT')
      return request(thread, { op: 'answer', turnId, questionId: options.questionId, answers }, options.signal)
    },
    cancel(thread: string, turnId: string, options?: Options) {
      return request(thread, { op: 'cancel', turnId }, options?.signal)
    },
    async review(thread: string, turnId: string, decision: ConversationDecision, options: Options & { owner: string }) {
      if (!identifier(options?.owner) || !['approve', 'reject', 'reconcile'].includes(decision))
        throw new ClientError('INVALID_INPUT')
      return request(thread, { op: 'review', turnId, decision, owner: options.owner }, options.signal)
    },
  }
}

export type ConversationClient = ReturnType<typeof conversationMethods>
