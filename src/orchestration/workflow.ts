import { randomUUID } from 'node:crypto'
import { AppError } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'
import type { CheckpointStore } from '../contracts/storage.js'
import type { Review } from './checkpoint.js'
import { durableWorkflow, type DurableContext, type DurableOptions, type DurableProgress, type DurableWorkflow } from './durable.js'

type MaybePromise<T> = T | Promise<T>
type Step<T, R> = (value: T, ctx: Context) => MaybePromise<R>
type TaskMap<T> = Record<string, Step<T, unknown>>
type Outputs<S extends TaskMap<never>> = { [K in keyof S]: Awaited<ReturnType<S[K]>> }

const STEP_NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function isPlainRecord(value: unknown): value is Record<PropertyKey, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Options for one workflow step. Plain `workflow()` accepts and ignores them. */
export interface DurableStepOptions<N> {
  idempotent?: boolean
  /** Keep uncertain failures running until explicit receipt reconciliation. */
  reconcileOnError?: boolean
  /** Read authoritative downstream state. Return null while the outcome is uncertain. */
  readReceipt?: (ctx: DurableContext) => MaybePromise<
    { status: 'completed'; output: N } | { status: 'failed' } | null
  >
}

export interface DurableParallelOptions {
  concurrency?: number
  name?: string
  idempotent?: boolean
}

export interface DurableBranchOptions {
  name?: string
  idempotent?: boolean
}

/** Durable persistence and access policy for `workflow({ durable })`. */
export interface DurableConfig {
  name: string
  version: string
  store: CheckpointStore
  /**
   * Access policy for start/status/review/resume/retry/reconcile/result and
   * each step. When omitted, only `owner.tenant === 'local'` is allowed
   * (fail-closed for every other tenant).
   */
  authorize?: DurableOptions['authorize']
  /** Optional resource check for pending status reads before a reviewer decides. */
  authorizePending?: DurableOptions['authorizePending']
}

/** Result of the durable convenience `.run()`: the run id plus its first progress state. */
export interface DurableRunResult<O> {
  runId: string
  status: DurableProgress['status']
  step: string
  attempt: number
  retryable?: boolean
  output?: O
}

/** Snapshot handed to a durable approval gate's predicate. */
export type DurableApprovalReview = {
  name: string
  version: string
  runId: string
  owner: Principal
} & Review & { step: string }

export interface Workflow<I, O> {
  step<N>(next: Step<O, N>): Workflow<I, N>
  /** Durable-only name and options are validated and ignored when the workflow is not durable. */
  step<N>(name: string, next: Step<O, N>, options?: DurableStepOptions<N>): Workflow<I, N>
  /** Run exactly one branch with the previous step's output. */
  branch<T, F>(test: Step<O, boolean>, onTrue: Step<O, T>, onFalse: Step<O, F>): Workflow<I, T | F>
  /** Independent named reads share the input. Default concurrency is four per run. */
  parallel<S extends TaskMap<O>>(
    tasks: S,
    options?: { concurrency?: number },
  ): Workflow<I, Outputs<S>>
  run(input: I, who: Principal, signal?: AbortSignal): Promise<O>
}

/** Fluent durable workflow built by `workflow({ durable })`. Every builder method returns a new immutable builder. */
export interface DurableWorkflowBuilder<I, O> {
  step<N>(
    execute: (value: O, ctx: DurableContext) => MaybePromise<N>,
    options?: DurableStepOptions<N>,
  ): DurableWorkflowBuilder<I, N>
  step<N>(
    name: string,
    execute: (value: O, ctx: DurableContext) => MaybePromise<N>,
    options?: DurableStepOptions<N>,
  ): DurableWorkflowBuilder<I, N>
  /** Composite durable step. Auto name `parallel_<n>`; not retryable unless `idempotent: true`. */
  parallel<S extends TaskMap<O>>(
    tasks: S,
    options?: DurableParallelOptions,
  ): DurableWorkflowBuilder<I, Outputs<S>>
  /** Composite durable step. Auto name `branch_<n>`; not retryable unless `idempotent: true`. */
  branch<T, F>(
    test: Step<O, boolean>,
    onTrue: Step<O, T>,
    onFalse: Step<O, F>,
    options?: DurableBranchOptions,
  ): DurableWorkflowBuilder<I, T | F>
  /** Approval gate. The predicate is re-checked for stored reviews after restarts. */
  approval(
    name: string,
    authorize: (value: O, review: DurableApprovalReview) => MaybePromise<boolean>,
  ): DurableWorkflowBuilder<I, O>
  /** Start a new run with an auto-generated run id and return its first progress state. */
  run(input: I, who: Principal, signal?: AbortSignal): Promise<DurableRunResult<O>>
  start(runId: string, input: I, owner: Principal, signal?: AbortSignal): Promise<DurableProgress>
  resume(runId: string, owner: Principal, signal?: AbortSignal): Promise<DurableProgress>
  review(
    runId: string,
    owner: Principal,
    review: Review & { step: string },
    signal?: AbortSignal,
  ): Promise<DurableProgress>
  retry(
    runId: string,
    owner: Principal,
    failed: { step: string; attempt: number },
    signal?: AbortSignal,
  ): Promise<DurableProgress>
  reconcile(
    runId: string,
    owner: Principal,
    claim: { step: string; attempt: number },
    signal?: AbortSignal,
  ): Promise<DurableProgress>
  status(runId: string, owner: Principal): Promise<DurableProgress>
  result(runId: string, owner: Principal): Promise<O>
}

function parallelStep<T, S extends TaskMap<T>>(tasks: S, concurrency: number): Step<T, Outputs<S>> {
  const entries = Object.entries(tasks)
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new AppError('INVALID_INPUT', 'concurrency must be a positive integer')
  if (!entries.length || entries.some(([, task]) => typeof task !== 'function'))
    throw new AppError('INVALID_INPUT', 'provide at least one named function')

  return async (value, ctx) => {
    const stop = new AbortController()
    const signal = AbortSignal.any([ctx.signal, stop.signal])
    const results: unknown[] = []
    let cursor = 0
    async function worker() {
      while (!signal.aborted && cursor < entries.length) {
        const index = cursor++
        const [, task] = entries[index]
        try {
          results[index] = await task(value, { principal: ctx.principal, signal })
        } catch (error) {
          stop.abort(error)
        }
      }
    }
    // Join active tasks so their cleanup finishes before run() settles.
    await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker))
    signal.throwIfAborted()
    return Object.fromEntries(entries.map(([key], i) => [key, results[i]])) as Outputs<S>
  }
}

function plainChain<I, O>(previous: (value: I, ctx: Context) => Promise<O>): Workflow<I, O> {
  function step<N>(next: Step<O, N>): Workflow<I, N>
  function step<N>(name: string, next: Step<O, N>, options?: DurableStepOptions<N>): Workflow<I, N>
  function step<N>(
    first: Step<O, N> | string,
    second?: Step<O, N> | DurableStepOptions<N>,
    _third?: DurableStepOptions<N>,
  ): Workflow<I, N> {
    let next: Step<O, N>
    if (typeof first === 'function') {
      next = first
    } else {
      if (typeof first !== 'string' || !STEP_NAME.test(first)) invalid('Invalid workflow step name')
      if (typeof second !== 'function') invalid('Expected a workflow step function')
      next = second
    }
    return plainChain<I, N>(async (input, ctx) => {
      const value = await previous(input, ctx)
      ctx.signal.throwIfAborted()
      return next(value, ctx)
    })
  }
  const flow = {
    step,
    branch<T, F>(test: Step<O, boolean>, onTrue: Step<O, T>, onFalse: Step<O, F>): Workflow<I, T | F> {
      return step<T | F>(async (value, ctx) => {
        const choice = await test(value, ctx)
        ctx.signal.throwIfAborted()
        if (typeof choice !== 'boolean')
          throw new AppError('INVALID_OUTPUT', 'expected boolean condition')
        return choice ? onTrue(value, ctx) : onFalse(value, ctx)
      })
    },
    parallel<S extends TaskMap<O>>(tasks: S, { concurrency = 4 } = {}): Workflow<I, Outputs<S>> {
      return step(parallelStep<O, S>(tasks, concurrency))
    },
    async run(input: I, who: Principal, signal = new AbortController().signal) {
      signal.throwIfAborted()
      const result = await previous(input, { principal: identity(who), signal })
      signal.throwIfAborted()
      return result
    },
    /** Durable-only gate: plain workflows never persist, so approval is not available. */
    approval(): never {
      throw new AppError('NOT_CONFIGURED', 'approval requires workflow({ durable })', {
        hint: 'approval requires workflow({ durable })',
      })
    },
  }
  return flow
}

/** A plain function can be a step. Failure stops the sequence. */
function plainWorkflow<I>(): Workflow<I, I> {
  return plainChain<I, I>(async (input) => input)
}

function validateDurableConfig(input: unknown): DurableConfig {
  if (!isPlainRecord(input)) invalid('Expected workflow({ durable }) configuration')
  const keys = Reflect.ownKeys(input)
  if (keys.length !== 1 || keys[0] !== 'durable') invalid('Unknown workflow configuration')
  const raw = input.durable
  if (!isPlainRecord(raw)) invalid('Invalid durable workflow configuration')
  for (const key of Reflect.ownKeys(raw)) {
    if (key !== 'name' && key !== 'version' && key !== 'store' && key !== 'authorize' && key !== 'authorizePending')
      invalid('Unknown durable workflow configuration')
  }
  const { name, version, store, authorize, authorizePending } = raw
  if (typeof name !== 'string' || !/\S/.test(name) || name.length > 256)
    invalid('Invalid durable workflow name')
  if (typeof version !== 'string' || !/\S/.test(version) || version.length > 256)
    invalid('Invalid durable workflow version')
  if (
    typeof store !== 'object' ||
    store === null ||
    typeof (store as Record<string, unknown>).read !== 'function' ||
    typeof (store as Record<string, unknown>).compareAndSwap !== 'function'
  )
    invalid('Invalid durable workflow store')
  if (authorize !== undefined && typeof authorize !== 'function')
    invalid('Invalid durable workflow authorize')
  if (authorizePending !== undefined && typeof authorizePending !== 'function')
    invalid('Invalid durable workflow authorizePending')
  return {
    name,
    version,
    store: store as unknown as CheckpointStore,
    ...(authorize !== undefined && { authorize: authorize as DurableOptions['authorize'] }),
    ...(authorizePending !== undefined && { authorizePending: authorizePending as DurableOptions['authorizePending'] }),
  }
}

function parallelSetup(value: unknown, index: number): { name: string; idempotent: boolean; concurrency: number } {
  if (value !== undefined && !isPlainRecord(value)) invalid('Invalid parallel options')
  const options = (value ?? {}) as Record<PropertyKey, unknown>
  for (const key of Reflect.ownKeys(options)) {
    if (key !== 'concurrency' && key !== 'name' && key !== 'idempotent') invalid('Invalid parallel options')
  }
  const concurrency = options.concurrency ?? 4
  if (typeof concurrency !== 'number' || !Number.isSafeInteger(concurrency) || concurrency < 1)
    invalid('concurrency must be a positive integer')
  const idempotent = options.idempotent ?? false
  if (typeof idempotent !== 'boolean') invalid('Invalid parallel options')
  const name = options.name ?? 'parallel_' + index
  if (typeof name !== 'string' || !STEP_NAME.test(name)) invalid('Invalid parallel step name')
  return { name, idempotent, concurrency }
}

function branchSetup(value: unknown, index: number): { name: string; idempotent: boolean } {
  if (value !== undefined && !isPlainRecord(value)) invalid('Invalid branch options')
  const options = (value ?? {}) as Record<PropertyKey, unknown>
  for (const key of Reflect.ownKeys(options)) {
    if (key !== 'name' && key !== 'idempotent') invalid('Invalid branch options')
  }
  const idempotent = options.idempotent ?? false
  if (typeof idempotent !== 'boolean') invalid('Invalid branch options')
  const name = options.name ?? 'branch_' + index
  if (typeof name !== 'string' || !STEP_NAME.test(name)) invalid('Invalid branch step name')
  return { name, idempotent }
}

function durableBuilder<I, O>(
  current: DurableWorkflow<I, O>,
  count: number,
): DurableWorkflowBuilder<I, O> {
  const index = count + 1
  function step<N>(
    execute: (value: O, ctx: DurableContext) => MaybePromise<N>,
    options?: DurableStepOptions<N>,
  ): DurableWorkflowBuilder<I, N>
  function step<N>(
    name: string,
    execute: (value: O, ctx: DurableContext) => MaybePromise<N>,
    options?: DurableStepOptions<N>,
  ): DurableWorkflowBuilder<I, N>
  function step<N>(
    first: string | ((value: O, ctx: DurableContext) => MaybePromise<N>),
    second?: ((value: O, ctx: DurableContext) => MaybePromise<N>) | DurableStepOptions<N>,
    third?: DurableStepOptions<N>,
  ): DurableWorkflowBuilder<I, N> {
    let name: string
    let execute: unknown
    let options: unknown
    if (typeof first === 'function') {
      name = 'step_' + index
      execute = first
      options = second
    } else {
      name = first
      execute = second
      options = third
    }
    if (typeof execute !== 'function') invalid('Expected a workflow step function')
    const next = current.step<N>(
      name,
      execute as (value: O, ctx: DurableContext) => MaybePromise<N>,
      options as DurableStepOptions<N> | undefined,
    )
    return durableBuilder<I, N>(next, index)
  }

  return {
    step,
    parallel<S extends TaskMap<O>>(tasks: S, options?: DurableParallelOptions) {
      const { name, idempotent, concurrency } = parallelSetup(options, index)
      const next = current.step<Outputs<S>>(name, parallelStep<O, S>(tasks, concurrency), { idempotent })
      return durableBuilder<I, Outputs<S>>(next, index)
    },
    branch<T, F>(
      test: Step<O, boolean>,
      onTrue: Step<O, T>,
      onFalse: Step<O, F>,
      options?: DurableBranchOptions,
    ) {
      if (typeof test !== 'function' || typeof onTrue !== 'function' || typeof onFalse !== 'function')
        invalid('Expected branch functions')
      const { name, idempotent } = branchSetup(options, index)
      const run = async (value: O, ctx: DurableContext): Promise<T | F> => {
        const choice = await test(value, ctx)
        ctx.signal.throwIfAborted()
        if (typeof choice !== 'boolean')
          throw new AppError('INVALID_OUTPUT', 'expected boolean condition')
        return choice ? onTrue(value, ctx) : onFalse(value, ctx)
      }
      const next = current.step<T | F>(name, run, { idempotent })
      return durableBuilder<I, T | F>(next, index)
    },
    approval(name: string, authorize: (value: O, review: DurableApprovalReview) => MaybePromise<boolean>) {
      if (typeof authorize !== 'function') invalid('Expected an approval predicate')
      const next = current.approval(name, (value, review) => authorize(value, review))
      return durableBuilder<I, O>(next, index)
    },
    async run(input: I, who: Principal, signal?: AbortSignal): Promise<DurableRunResult<O>> {
      const runId = randomUUID()
      const owner = identity(who)
      const started = await current.start(runId, input, owner, signal)
      if (started.status !== 'completed') return { runId, ...started }
      const output = await current.result(runId, owner)
      return { runId, ...started, output }
    },
    start: (runId, input, owner, signal) => current.start(runId, input, owner, signal),
    resume: (runId, owner, signal) => current.resume(runId, owner, signal),
    review: (runId, owner, review, signal) => current.review(runId, owner, review, signal),
    retry: (runId, owner, failed, signal) => current.retry(runId, owner, failed, signal),
    reconcile: (runId, owner, claim, signal) => current.reconcile(runId, owner, claim, signal),
    status: (runId, owner) => current.status(runId, owner),
    result: (runId, owner) => current.result(runId, owner),
  }
}

function durableBuilderFromConfig<I>(input: unknown): DurableWorkflowBuilder<I, I> {
  const config = validateDurableConfig(input)
  const authorize =
    config.authorize ?? (({ owner }: { owner: Principal }) => owner.tenant === 'local')
  const base = durableWorkflow<I>({
    name: config.name,
    version: config.version,
    store: config.store,
    authorize,
    ...(config.authorizePending !== undefined && { authorizePending: config.authorizePending }),
  })
  return durableBuilder<I, I>(base, 0)
}

/**
 * Build a sequential workflow.
 *
 * `workflow()` runs in-process: `.step(fn)`, `.branch(test, onTrue, onFalse)`,
 * `.parallel(tasks, { concurrency })` and `.run(input, who)`.
 *
 * `workflow({ durable })` adds persistence, approval gates and receipt
 * reconciliation on top of the same fluent builder. All durable behavior (CAS
 * transitions, plan hashing, no automatic retries, explicit `retry` /
 * `reconcile`) comes from `durableWorkflow`.
 */
export function workflow<I>(): Workflow<I, I>
export function workflow<I>(config: { durable: DurableConfig }): DurableWorkflowBuilder<I, I>
export function workflow<I>(
  config?: { durable: DurableConfig },
): Workflow<I, I> | DurableWorkflowBuilder<I, I> {
  if (config === undefined) return plainWorkflow<I>()
  return durableBuilderFromConfig<I>(config)
}
