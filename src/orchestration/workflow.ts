import { AppError } from '../contracts/errors.js'
import { identity, type Context, type Principal } from '../contracts/principal.js'

type MaybePromise<T> = T | Promise<T>
type Step<T, R> = (value: T, ctx: Context) => MaybePromise<R>
type TaskMap<T> = Record<string, Step<T, unknown>>
type Outputs<S extends TaskMap<never>> = { [K in keyof S]: Awaited<ReturnType<S[K]>> }

export interface Workflow<I, O> {
  step<N>(next: Step<O, N>): Workflow<I, N>
  /** Run exactly one branch with the previous step's output. */
  branch<T, F>(test: Step<O, boolean>, onTrue: Step<O, T>, onFalse: Step<O, F>): Workflow<I, T | F>
  /** Independent named reads share the input. Default concurrency is four per run. */
  parallel<S extends TaskMap<O>>(
    tasks: S,
    options?: { concurrency?: number },
  ): Workflow<I, Outputs<S>>
  run(input: I, who: Principal, signal?: AbortSignal): Promise<O>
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

/** A plain function can be a step. Failure stops the sequence. */
export function workflow<I>(): Workflow<I, I> {
  function chain<O>(previous: (value: I, ctx: Context) => Promise<O>): Workflow<I, O> {
    function step<N>(next: Step<O, N>): Workflow<I, N> {
      return chain<N>(async (input, ctx) => {
        const value = await previous(input, ctx)
        ctx.signal.throwIfAborted()
        return next(value, ctx)
      })
    }
    return {
      step,
      branch<T, F>(test: Step<O, boolean>, onTrue: Step<O, T>, onFalse: Step<O, F>) {
        return step<T | F>(async (value, ctx) => {
          const choice = await test(value, ctx)
          ctx.signal.throwIfAborted()
          if (typeof choice !== 'boolean')
            throw new AppError('INVALID_OUTPUT', 'expected boolean condition')
          return choice ? onTrue(value, ctx) : onFalse(value, ctx)
        })
      },
      parallel<S extends TaskMap<O>>(tasks: S, { concurrency = 4 } = {}) {
        return step(parallelStep<O, S>(tasks, concurrency))
      },
      async run(input: I, who: Principal, signal = new AbortController().signal) {
        signal.throwIfAborted()
        const result = await previous(input, { principal: identity(who), signal })
        signal.throwIfAborted()
        return result
      },
    }
  }
  return chain<I>(async (input) => input)
}
