import { AsyncLocalStorage } from 'node:async_hooks'
import type { SdkUserQuestionRequest, SdkUserQuestionResult } from '@deepseek-ai/dsh-sdk-client'
import { AppError } from '../contracts/errors.js'
import type { AskForm, AskUser } from '../contracts/questions.js'

const questions = new AsyncLocalStorage<{ ask: AskUser; native: boolean }>()

/** Bind the trusted answer channel for one foreground conversation, including stream consumption. */
export async function withQuestions<T>(ask: AskUser, action: () => Promise<T>, native = false): Promise<T> {
  const scope = new AbortController()
  try {
    return await questions.run({
      native: native === true,
      ask(form, signal) {
        scope.signal.throwIfAborted()
        return ask(form, signal ? AbortSignal.any([signal, scope.signal]) : scope.signal)
      },
    }, action)
  } finally {
    scope.abort()
  }
}

/** Capture the channel before installing the HTTP and SDK callbacks. */
export function bindQuestions(run: AbortSignal, checkAccess?: () => Promise<void>) {
  const channel = questions.getStore()
  if (!channel) return
  const ask: AskUser = async (form, cancellation) => {
    const signal = cancellation ? AbortSignal.any([run, cancellation]) : run
    signal.throwIfAborted()
    await checkAccess?.()
    signal.throwIfAborted()
    let abort: () => void
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(new AppError('ABORTED'))
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      const answers = await Promise.race([stopped, channel.ask(form, signal)])
      await checkAccess?.()
      signal.throwIfAborted()
      return answers
    } finally {
      signal.removeEventListener('abort', abort!)
    }
  }

  async function onUserQuestion(
    { questions }: SdkUserQuestionRequest, { signal }: { signal: AbortSignal },
  ): Promise<SdkUserQuestionResult> {
    // Do not reinterpret plan review, authorization or any future tagged intent as user input.
    if (questions.some(q => q.intent !== undefined) ||
        new Set(questions.map(q => q.id)).size !== questions.length) return { cancelled: true }
    // Model-supplied IDs are opaque. Only generated field names cross the form boundary.
    const fields: AskForm['fields'] = questions.map((question, i) => ({
      name: 'q' + i,
      label: question.question,
      required: true,
      type: question.options?.length ? (question.multiSelect ? 'multiselect' : 'select') : 'text',
      ...(question.options?.length && {
        options: question.options.map(({ label }) => ({ value: label, label })),
      }),
    }))
    const values = await ask({ title: questions[0]?.header || '补充信息', fields }, signal)
    return {
      answers: questions.map(({ id }, i) => {
        const field = fields[i]
        const value = values[field.name]
        if (!field.options && typeof value === 'string') return { id, selected: [], custom: value }
        const selected = Array.isArray(value) ? value : [value]
        if (!selected.length || (field.type !== 'multiselect' && selected.length !== 1) ||
            selected.some(v => !field.options?.some(option => option.value === v)))
          throw new AppError('INVALID_INPUT')
        return { id, selected }
      }),
    }
  }
  return { ask, onUserQuestion: channel.native ? onUserQuestion : undefined }
}
