import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { AppError, type Code } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'

export interface DagTrace {
  name: string
  status: 'succeeded' | 'failed' | 'cancelled' | 'skipped'
  attempts: number
  durationMs: number
}

export class DagError extends AppError {
  constructor(
    code: Code,
    readonly trace: DagTrace[],
  ) {
    super(code)
    this.name = 'DagError'
  }
}

export interface DagContext<I, D> extends Context {
  input: I
  deps: Readonly<D>
  /** One-based attempt number. */
  attempt: number
}

export interface DagNodeOptions {
  retry?: {
    idempotentRead: true
    on: readonly ('MODEL_UNAVAILABLE' | 'TENANT_BUSY')[]
    maxAttempts: number
    delayMs?: number
  }
}

export interface Dag<I, O extends object = {}> {
  node<N extends string, const D extends readonly (keyof O & string)[], R>(
    name: N extends keyof O ? never : N,
    dependencies: D,
    execute: (ctx: DagContext<I, Pick<O, D[number]>>) => R,
    options?: DagNodeOptions,
  ): Dag<I, O & Record<N, Awaited<R>>>
  run(
    input: I,
    principal: Principal,
    signal?: AbortSignal,
  ): Promise<{ results: O; trace: DagTrace[] }>
}

const retryPolicy = z.strictObject({
  idempotentRead: z.literal(true),
  on: z.array(z.enum(['MODEL_UNAVAILABLE', 'TENANT_BUSY'])).min(1),
  maxAttempts: z.int().min(2).max(5),
  delayMs: z.int().positive().max(2_147_483_647).default(100),
})
const nodeOptions = z.strictObject({ retry: retryPolicy.optional() })

interface Node<I> {
  name: string
  dependencies: readonly string[]
  execute: (ctx: DagContext<I, Record<string, unknown>>) => unknown
  retry?: z.output<typeof retryPolicy>
}

// Validate the entire graph before any root can start, including disconnected cycles.
function plan<I>(nodes: Node<I>[]) {
  if (!nodes.length) throw new AppError('INVALID_INPUT', 'empty graph')
  const ids = new Map(nodes.map(({ name }, index) => [name, index]))
  const children = nodes.map((): number[] => [])
  const pending = nodes.map(({ dependencies }) => dependencies.length)
  const ready: number[] = []
  nodes.forEach(({ dependencies }, index) => {
    if (!dependencies.length) ready.push(index)
    for (const name of dependencies) {
      const parent = ids.get(name)
      if (parent === undefined) throw new AppError('INVALID_INPUT', 'missing dependency')
      children[parent].push(index)
    }
  })
  function release(index: number, remaining: number[], queue: number[]) {
    for (const child of children[index]) if (--remaining[child] === 0) queue.push(child)
  }
  const order = [...ready]
  const counts = [...pending]
  for (const index of order) release(index, counts, order)
  if (order.length !== nodes.length) throw new AppError('INVALID_INPUT', 'cyclic graph')
  return { ready, pending, release }
}

export async function runGraph<I, O extends object>(
  nodes: Node<I>[],
  concurrency: number,
  input: I,
  who: Principal,
  external?: AbortSignal,
) {
  const trace: DagTrace[] = nodes.map(({ name }) => ({
    name,
    attempts: 0,
    durationMs: 0,
    status: 'skipped',
  }))
  let principal: Principal
  let graph: ReturnType<typeof plan<I>>
  try {
    principal = identity(who)
    graph = plan(nodes)
  } catch (error) {
    throw new DagError(error instanceof AppError ? error.code : 'RUNTIME_FAILED', trace)
  }
  const { ready, release, pending } = graph
  const stop = new AbortController()
  const signal = external ? AbortSignal.any([external, stop.signal]) : stop.signal
  const results = new Map<string, unknown>()
  let failure: Code | undefined

  async function execute(index: number) {
    const { name, dependencies, execute, retry } = nodes[index]
    const record = trace[index]
    const started = performance.now()
    try {
      const deps = Object.freeze(
        Object.fromEntries(dependencies.map((key) => [key, results.get(key)])),
      )
      for (;;) {
        signal.throwIfAborted()
        const attempt = ++record.attempts
        try {
          const result = await execute({ input, deps, principal, signal, attempt })
          signal.throwIfAborted()
          results.set(name, result)
          record.status = 'succeeded'
          release(index, pending, ready)
          return
        } catch (error) {
          if (
            !retry ||
            attempt >= retry.maxAttempts ||
            !(error instanceof AppError) ||
            !retry.on.some((code) => code === error.code)
          )
            throw error
          await wait(retry.delayMs, undefined, { signal })
        }
      }
    } catch (error) {
      if (signal.aborted) record.status = 'cancelled'
      else {
        record.status = 'failed'
        failure = error instanceof AppError ? error.code : 'RUNTIME_FAILED'
        stop.abort()
      }
    } finally {
      record.durationMs = Math.round(performance.now() - started)
    }
  }

  // Release dependants as soon as their own parents finish, without waiting for other branches.
  await new Promise<void>((resolve) => {
    let active = 0
    let cursor = 0
    function schedule() {
      while (!signal.aborted && active < concurrency && cursor < ready.length) {
        active++
        execute(ready[cursor++]).then(() => {
          active--
          schedule()
        })
      }
      if (!active) resolve()
    }
    schedule()
  })
  if (signal.aborted) throw new DagError(failure ?? 'ABORTED', trace)
  return {
    results: Object.fromEntries(nodes.map(({ name }) => [name, results.get(name)])) as O,
    trace,
  }
}

/** Immutable, named dependency graph. The concurrency limit applies separately to each run. */
export function dag<I>({ concurrency = 4 }: { concurrency?: number } = {}): Dag<I> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new AppError('INVALID_INPUT', 'invalid graph concurrency')

  function chain<O extends object>(nodes: Node<I>[]): Dag<I, O> {
    return {
      node(name, dependencies, execute, options = {}) {
        const parsed = nodeOptions.safeParse(options)
        if (
          typeof name !== 'string' ||
          !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) ||
          nodes.some((n) => n.name === name) ||
          typeof execute !== 'function' ||
          !Array.isArray(dependencies) ||
          new Set(dependencies).size !== dependencies.length ||
          !parsed.success
        )
          throw new AppError('INVALID_INPUT', 'invalid graph node or retry policy')
        return chain([
          ...nodes,
          {
            name,
            dependencies: [...dependencies],
            retry: parsed.data.retry,
            execute: execute as Node<I>['execute'],
          },
        ])
      },
      run: (input, who, signal) => runGraph<I, O>(nodes, concurrency, input, who, signal),
    }
  }
  return chain([])
}
