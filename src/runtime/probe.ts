import { AppError } from '../contracts/errors.js'
import type { Script } from '../contracts/model.js'
import { runOnce, type RuntimeOptions } from './runner.js'

/** Local model only. Loading the selected DSH modules still runs their code. */
export async function probeRuntime(opts: RuntimeOptions, signal: AbortSignal) {
  let observed: string[] | undefined
  let messages = ''
  const script: Script = (request) => {
    observed = (request.tools ?? []).map((t) => t.name).sort()
    messages = JSON.stringify(request.messages)
    return 'ok'
  }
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
