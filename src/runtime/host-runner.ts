import { addAbortListener } from 'node:events'
import { types } from 'node:util'
import { AppError } from '../contracts/errors.js'
import type { HostModel, HostStep, HostStepRequest, ModelUsage } from '../contracts/model.js'
import type { Context } from '../contracts/principal.js'
import { eventWriter } from './events.js'
import { bindQuestions } from './questions.js'
import type { RuntimeOptions, RuntimeResult } from './run-types.js'
import type { traceRun } from './trace.js'

const maxArgumentBytes = 64_000
const maxResultBytes = 64_000
const maxSchemaBytes = 4_000_000
const maxTextBytes = 4 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value))
    return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function ownData(object: object, key: string, invalid: () => never): unknown {
  const property = Object.getOwnPropertyDescriptor(object, key)
  if (!property?.enumerable || !Object.hasOwn(property, 'value')) invalid()
  return property.value
}

function jsonRecord(input: unknown, maxBytes: number, code: 'INVALID_INPUT' | 'INVALID_OUTPUT') {
  const invalid = () => { throw new AppError(code) }
  if (!isRecord(input)) invalid()
  const parts: string[] = []
  let remaining = maxBytes
  function write(text: string) {
    remaining -= Buffer.byteLength(text)
    if (remaining < 0) invalid()
    parts.push(text)
  }
  function encode(value: unknown, depth: number) {
    if (depth > 64) invalid()
    if (typeof value === 'string') {
      if (value.length > remaining) invalid()
      write(JSON.stringify(value))
    } else if (value === null || typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value))) {
      write(JSON.stringify(value))
    } else if (isRecord(value)) {
      write('{')
      let first = true
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== 'string') return invalid()
        if (!first) write(',')
        first = false
        encode(key, depth)
        write(':')
        encode(ownData(value, key, invalid), depth + 1)
      }
      write('}')
    } else if (typeof value === 'object' && !types.isProxy(value) && Array.isArray(value)) {
      if (value.length > remaining || Reflect.ownKeys(value).length !== value.length + 1) invalid()
      write('[')
      for (let i = 0; i < value.length; i++) {
        if (i > 0) write(',')
        encode(ownData(value, String(i), invalid), depth + 1)
      }
      write(']')
    } else invalid()
  }
  // Copy bounded JSON data without invoking accessors or serialization hooks.
  encode(input, 0)
  return JSON.parse(parts.join('')) as Record<string, unknown>
}

function invalidOutput(): never {
  throw new AppError('INVALID_OUTPUT')
}

function fields(value: unknown, allowed: readonly string[]) {
  if (!isRecord(value)) invalidOutput()
  const data: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) invalidOutput()
    data[key] = ownData(value, key, invalidOutput)
  }
  return data
}

function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readUsage(value: unknown): ModelUsage | null {
  if (value == null) return null
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens } = fields(value, [
    'inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens',
  ])
  if (!tokenCount(inputTokens) || !tokenCount(outputTokens) || !tokenCount(totalTokens) ||
      totalTokens !== inputTokens + outputTokens ||
      (cacheReadTokens !== null && (!tokenCount(cacheReadTokens) || cacheReadTokens > inputTokens)))
    invalidOutput()
  if (inputTokens === 0 || outputTokens === 0) return null
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens }
}

function addUsage(total: ModelUsage | null, step: ModelUsage | null): ModelUsage | null {
  if (!total || !step) return null
  const totalTokens = total.totalTokens + step.totalTokens
  if (!Number.isSafeInteger(totalTokens)) return null
  return {
    inputTokens: total.inputTokens + step.inputTokens,
    outputTokens: total.outputTokens + step.outputTokens,
    totalTokens,
    cacheReadTokens: total.cacheReadTokens === null || step.cacheReadTokens === null
      ? null : total.cacheReadTokens + step.cacheReadTokens,
  }
}

function readStep(value: unknown) {
  const reply = fields(value, ['text', 'tool', 'args', 'usage'])
  const usage = readUsage(reply.usage)
  if ('text' in reply) {
    const { text } = reply
    if ('tool' in reply || 'args' in reply || typeof text !== 'string' ||
        Buffer.byteLength(text) > maxTextBytes || !text.trim()) invalidOutput()
    return { text, usage }
  }
  if (typeof reply.tool !== 'string' || !reply.tool.trim()) invalidOutput()
  return { tool: reply.tool, args: jsonRecord(reply.args, maxArgumentBytes, 'INVALID_OUTPUT'), usage }
}

async function callStep(
  step: HostStep,
  request: Omit<HostStepRequest, 'signal'>,
  signal: AbortSignal,
  checkActive: () => void,
) {
  signal.throwIfAborted()
  const controller = new AbortController()
  let stop!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => {
      reject(new AppError('ABORTED'))
      controller.abort()
    }
  })
  using listener = addAbortListener(signal, stop)
  try {
    // The callback receives its own signal, with no caller-provided abort reason.
    const pending = Promise.resolve().then(() => {
      checkActive()
      return step({ ...request, signal: controller.signal })
    })
    return await Promise.race([pending, cancelled])
  } catch (error) {
    if (signal.aborted) throw new AppError('ABORTED', undefined, { cause: error })
    // Keep the host's fixed error codes (for example a cassette replay
    // overrun or an explicit host refusal); never forward other details.
    if (error instanceof AppError) throw error
    throw new AppError('MODEL_UNAVAILABLE', undefined, { cause: error })
  }
}

export async function runHost(
  opts: RuntimeOptions,
  model: HostModel,
  prompt: string,
  context: Context,
  trace: ReturnType<typeof traceRun>,
  finalize: (result: RuntimeResult) => void | Promise<void>,
): Promise<RuntimeResult> {
  const lifetime = new AbortController()
  const deadline = performance.now() + opts.timeoutMs
  const signal = AbortSignal.any([context.signal, lifetime.signal])
  const checkAccess = opts.checkAccess ?? context.checkAccess
  const emit = opts.onEvent && eventWriter(opts.onEvent, signal)
  const results: HostStepRequest['results'][number][] = []
  let modelCalls = 0
  let usage: ModelUsage | null = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 }

  function stopped() {
    if (performance.now() >= deadline) lifetime.abort()
    return signal.aborted
  }
  function checkActive() {
    if (stopped()) throw new AppError('ABORTED')
  }
  async function waitForCheck(check?: () => void | Promise<void>) {
    checkActive()
    if (!check) return
    // Read-only checks have no signal parameter, so cancellation stops our wait.
    let stop!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => reject(new AppError('ABORTED'))
    })
    using listener = addAbortListener(signal, stop)
    const pending = Promise.resolve().then(() => {
      checkActive()
      return check()
    })
    await Promise.race([pending, cancelled])
    checkActive()
  }
  const verifyAccess = () => waitForCheck(checkAccess)
  const toolAccess = checkAccess && verifyAccess
  const operationStatus = (error: unknown) =>
    stopped() || (error instanceof AppError && error.code === 'ABORTED') ? 'cancelled' : 'failed'

  async function execute(): Promise<RuntimeResult> {
    await verifyAccess()
    const questions = bindQuestions(signal, toolAccess)
    if (opts.plugins.length || questions?.onUserQuestion) throw new AppError('INVALID_INPUT')
    const registered = new Map(opts.tools.map(tool => [tool.name, tool]))
    if (registered.size !== opts.tools.length) throw new AppError('INVALID_INPUT')
    const tools = opts.tools.map(({ name, description, parameters }) => {
      if (typeof name !== 'string' || !name.trim() || typeof description !== 'string')
        throw new AppError('INVALID_INPUT')
      return { name, description, parameters: jsonRecord(parameters, maxSchemaBytes, 'INVALID_INPUT') }
    })
    const { step } = model

    while (modelCalls < opts.maxModelCalls) {
      if (modelCalls) await verifyAccess()
      const request: Omit<HostStepRequest, 'signal'> = {
        input: prompt, tools: structuredClone(tools), results: structuredClone(results),
        ...(opts.maxTokens !== undefined && { maxTokens: opts.maxTokens }),
      }
      checkActive()
      const finishModel = trace.begin()
      modelCalls++
      let reply: ReturnType<typeof readStep>
      try {
        const value = await callStep(step, request, signal, checkActive)
        checkActive()
        reply = readStep(value)
        if (reply.tool !== undefined && !registered.has(reply.tool)) throw new AppError('UNEXPECTED_TOOL')
        checkActive()
        usage = addUsage(usage, reply.usage)
        finishModel('succeeded')
      } catch (error) {
        finishModel(operationStatus(error))
        throw error
      }

      if (reply.text !== undefined) {
        if (emit && opts.publicText === true && !tools.length) {
          await verifyAccess()
          await emit({ type: 'text.delta', text: reply.text })
        }
        checkActive()
        const receipts = results.map(({ tool }) => tool)
        return {
          text: reply.text, receipts, executedTools: [...receipts],
          runtimeStatus: 'completed' as const, modelCalls, usage,
        }
      }

      const { tool: name, args } = reply
      const tool = registered.get(name)!
      await verifyAccess()
      if (emit) {
        await emit({ type: 'tool.start', name })
        await verifyAccess()
      }
      const invocationArgs = structuredClone(args)
      checkActive()
      const finishTool = trace.begin(name)
      try {
        checkActive()
        // Keep the invocation in this run until it settles, including after cancellation.
        const result = await tool.invoke(invocationArgs, {
          ...context, signal, checkAccess: toolAccess, ...(questions && { ask: questions.ask }),
        })
        checkActive()
        if (typeof result !== 'string' || Buffer.byteLength(result) > maxResultBytes) invalidOutput()
        await verifyAccess()
        await emit?.({ type: 'tool.result', name })
        checkActive()
        finishTool('succeeded')
        results.push({ tool: name, args, result })
      } catch (error) {
        finishTool(operationStatus(error))
        throw error instanceof AppError ? error : new AppError('TOOL_FAILED')
      }
    }
    throw new AppError('MODEL_LIMIT')
  }

  const timer = setTimeout(() => lifetime.abort(), opts.timeoutMs)
  try {
    const result = await execute().catch(error => {
      throw error instanceof AppError ? error : new AppError('RUNTIME_FAILED')
    })
    // Finalization checks tool receipts and revalidates access within the same deadline.
    await waitForCheck(() => finalize(result))
    return result
  } catch (error) {
    if (stopped()) throw new AppError('ABORTED')
    throw error
  } finally {
    clearTimeout(timer)
    lifetime.abort()
  }
}
