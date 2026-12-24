import { createRequire } from 'node:module'
import { AppError } from '../../contracts/errors.js'

const require = createRequire(import.meta.url)

export function dshNotConfigured() {
  return new AppError(
    'NOT_CONFIGURED',
    'DSH mode requires @yuhangwu97/dsh-app-runtime-dsh. Install it beside the SDK: npm install @yuhangwu97/dsh-app-runtime-dsh',
  )
}

export function isMissingDshDependency(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const { code } = error as NodeJS.ErrnoException
  return (
    (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND') &&
    /^Cannot find (?:module|package) '@deepseek-ai\//.test(error.message)
  )
}

// Node in the DSH 0.3 engine range (^24.22.3 || >=26.13.1) can require the pinned packages' synchronous ESM exports.
export function requireDsh<T>(specifier: string): T {
  try {
    return require(specifier)
  } catch (error) {
    if (isMissingDshDependency(error)) throw dshNotConfigured()
    throw new AppError('RUNTIME_FAILED', 'Cannot load DSH dependencies')
  }
}
