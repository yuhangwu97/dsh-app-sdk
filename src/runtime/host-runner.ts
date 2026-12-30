import { addAbortListener } from 'node:events'
import { types } from 'node:util'
import { AppError, isDshErrorCode } from '../contracts/errors.js'
import type { HostModel, HostStep, HostStepRequest, HostToolCall, ModelUsage } from '../contracts/model.js'
import type { Context } from '../contracts/principal.js'
import { eventWriter } from './events.js'
import { bindQuestions } from './questions.js'
import type { RuntimeOptions, RuntimeResult } from './run-types.js'
import {
  TOOL_EXECUTION_MAX_CALLS,
  TOOL_EXECUTION_MAX_CONCURRENCY,
  TOOL_EXECUTION_MAX_TIMEOUT_MS,
  executeTools,
} from './tool-execution.js'
import type { traceRun } from './trace.js'

const maxArgumentBytes = 64_000
const maxResultBytes = 64_000
const maxSchemaBytes = 4_000_000
const maxTextBytes = 4 * 1024 * 1024
const callIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/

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

function readStep(value: unknown, allowToolCalls: boolean) {
  const reply = fields(
    value,
    allowToolCalls ? ['text', 'tool', 'args', 'toolCalls', 'usage'] : ['text', 'tool', 'args', 'usage'],
  )
  const usage = readUsage(reply.usage)
  if ('text' in reply) {
    const { text } = reply
    if ('tool' in reply || 'args' in reply || 'toolCalls' in reply || typeof text !== 'string' ||
        Buffer.byteLength(text) > maxTextBytes || !text.trim()) invalidOutput()
    return { text, usage }
  }
  if ('toolCalls' in reply) {
    if ('tool' in reply || 'args' in reply) invalidOutput()
    const rawCalls = reply.toolCalls
    if (!Array.isArray(rawCalls) || types.isProxy(rawCalls) ||
        rawCalls.length === 0 || rawCalls.length > TOOL_EXECUTION_MAX_CALLS ||
        Reflect.ownKeys(rawCalls).length !== rawCalls.length + 1) {
      invalidOutput()
    }
    const ids = new Set<string>()
    const toolCalls: HostToolCall[] = []
    for (let i = 0; i < rawCalls.length; i++) {
      const raw = ownData(rawCalls, String(i), invalidOutput)
      const entry = fields(raw, ['id', 'tool', 'args', 'timeoutMs'])
      if (typeof entry.tool !== 'string' || !entry.tool.trim()) invalidOutput()
      let id: string | undefined
      if ('id' in entry && entry.id !== undefined) {
        if (typeof entry.id !== 'string' || !callIdPattern.test(entry.id)) invalidOutput()
        id = entry.id
      }
      const resolvedId = id ?? 'call-' + i
      if (ids.has(resolvedId)) invalidOutput()
      ids.add(resolvedId)
      let timeoutMs: number | undefined
      if ('timeoutMs' in entry && entry.timeoutMs !== undefined) {
        if (!Number.isInteger(entry.timeoutMs) || (entry.timeoutMs as number) < 1 ||
            (entry.timeoutMs as number) > TOOL_EXECUTION_MAX_TIMEOUT_MS) {
          invalidOutput()
        }
        timeoutMs = entry.timeoutMs as number
      }
      const args = jsonRecord(entry.args, maxArgumentBytes, 'INVALID_OUTPUT')
      toolCalls.push({
        ...(id !== undefined && { id }),
        tool: entry.tool,
        args,
        ...(timeoutMs !== undefined && { timeoutMs }),
      })
    }
    return { toolCalls, usage }
  }
  if (typeof reply.tool !== 'string' || !reply.tool.trim()) invalidOutput()
  return { tool: reply.tool, args: jsonRecord(reply.args, maxArgumentBytes, 'INVALID_OUTPUT'), usage }
}

function resolveParallelTools(opts: RuntimeOptions): { enabled: boolean; concurrency: number } {
  const { parallelToolCalls, toolConcurrency, toolTimeoutMs } = opts
  if (parallelToolCalls !== undefined && typeof parallelToolCalls !== 'boolean')
    throw new AppError('INVALID_INPUT', 'parallelToolCalls')
  if (
    toolConcurrency !== undefined &&
    (!Number.isInteger(toolConcurrency) ||
      toolConcurrency < 1 ||
      toolConcurrency > TOOL_EXECUTION_MAX_CONCURRENCY)
  ) {
    throw new AppError('INVALID_INPUT', 'toolConcurrency')
  }
  if (
    toolTimeoutMs !== undefined &&
    (!Number.isInteger(toolTimeoutMs) ||
      toolTimeoutMs < 1 ||
      toolTimeoutMs > TOOL_EXECUTION_MAX_TIMEOUT_MS)
  ) {
    throw new AppError('INVALID_INPUT', 'toolTimeoutMs')
  }
  if (parallelToolCalls === false && toolConcurrency !== undefined && toolConcurrency > 1) {
    throw new AppError('INVALID_INPUT', 'parallelToolCalls')
  }
  const enabled = parallelToolCalls === true || (toolConcurrency !== undefined && toolConcurrency > 1)
  const concurrency = toolConcurrency ?? (parallelToolCalls === true ? TOOL_EXECUTION_MAX_CONCURRENCY : 1)
  return { enabled, concurrency }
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
    const parallel = resolveParallelTools(opts)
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
        reply = readStep(value, parallel.enabled)
        if (reply.tool !== undefined && !registered.has(reply.tool)) throw new AppError('UNEXPECTED_TOOL')
        if (reply.toolCalls !== undefined) {
          for (const call of reply.toolCalls) {
            if (!registered.has(call.tool)) throw new AppError('UNEXPECTED_TOOL')
          }
        }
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

      if (reply.toolCalls !== undefined) {
        await verifyAccess()
        checkActive()
        const turnTools = [...new Set(reply.toolCalls.map((call) => call.tool))].map(
          (name) => registered.get(name)!,
        )
        const toolTraces = new Map<number, (status: 'succeeded' | 'failed' | 'cancelled') => void>()
        const batchStop = new AbortController()
        const batchSignal = AbortSignal.any([signal, batchStop.signal])
        let emitError: unknown
        const execution = await executeTools(
          turnTools,
          reply.toolCalls.map((call, index) => ({
            id: call.id ?? 'call-' + index,
            tool: call.tool,
            args: structuredClone(call.args),
            ...(call.timeoutMs !== undefined && { timeoutMs: call.timeoutMs }),
          })),
          {
            principal: context.principal,
            signal: batchSignal,
            ...(toolAccess && { checkAccess: toolAccess }),
            concurrency: parallel.concurrency,
            ...(opts.toolTimeoutMs !== undefined && { timeoutMs: opts.toolTimeoutMs }),
            continueOnError: false,
            onEvent: async (event) => {
              if (event.type === 'tool:start') {
                toolTraces.set(event.index, trace.begin(event.tool))
                if (emit) {
                  try {
                    await emit({ type: 'tool.start', name: event.tool })
                    await verifyAccess()
                  } catch (error) {
                    if (emitError === undefined) emitError = error
                    batchStop.abort()
                  }
                }
              } else if (event.type === 'tool:result') {
                const finishTool = toolTraces.get(event.index)
                toolTraces.delete(event.index)
                finishTool?.(event.outputBytes > maxResultBytes ? 'failed' : 'succeeded')
              } else if (event.type === 'tool:error') {
                const finishTool = toolTraces.get(event.index)
                toolTraces.delete(event.index)
                finishTool?.(event.status === 'aborted' ? 'cancelled' : 'failed')
              }
            },
          },
        )
        for (const finishTool of toolTraces.values()) finishTool('cancelled')
        toolTraces.clear()
        checkActive()
        if (emitError !== undefined) throw emitError
        const failed = execution.results.find((entry) => entry.status === 'failed')
        if (failed) {
          const code = failed.error?.code ?? 'TOOL_FAILED'
          throw new AppError(isDshErrorCode(code) ? code : 'TOOL_FAILED')
        }
        const notSucceeded = execution.results.find((entry) => entry.status !== 'succeeded')
        if (notSucceeded) {
          const code = notSucceeded.error?.code ?? 'ABORTED'
          throw new AppError(isDshErrorCode(code) ? code : 'ABORTED')
        }
        for (const entry of execution.results) {
          if (typeof entry.output !== 'string' || Buffer.byteLength(entry.output) > maxResultBytes)
            invalidOutput()
        }
        await verifyAccess()
        for (let i = 0; i < reply.toolCalls.length; i++) {
          const call = reply.toolCalls[i]
          const output = execution.results[i].output!
          if (emit) {
            await emit({ type: 'tool.result', name: call.tool })
            await verifyAccess()
          }
          checkActive()
          results.push({ tool: call.tool, args: call.args, result: output })
        }
        continue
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
