import { AppError } from '../contracts/errors.js'
import type { Script } from '../contracts/model.js'
import type { RuntimeOptions } from './run-types.js'

/** Local model only. Loading the selected DSH modules still runs their code. */
export async function probeRuntime(opts: RuntimeOptions, signal: AbortSignal) {
  let observed: string[] | undefined
  let messages = ''
  const script: Script = (request) => {
    observed = (request.tools ?? []).map((t) => t.name).sort()
    messages = JSON.stringify(request.messages)
    return 'ok'
  }
  const { runOnce } = await import('./runner.js')
  await runOnce(
    { ...opts, model: { script } },
    'Check capability inventory.',
    {
      principal: { tenant: 'probe', user: 'probe' },
      signal,
    },
    true,
  )
  if (!observed) throw new AppError('RUNTIME_FAILED', 'No model request observed')
  return { observed, messages }
}
