import { createRequire } from 'node:module'
import { AppError } from '../../contracts/errors.js'

const require = createRequire(import.meta.url)

/**
 * Resolve the installed DSH SDK-client and runtime package versions.
 * Used by `dsh-app doctor`; missing DSH runtime dependencies fail closed with
 * NOT_CONFIGURED and never leak filesystem paths.
 */
export function resolveDshVersions(): { client: string; runtime: string } {
  let clientPath: string
  let runtimePath: string
  try {
    clientPath = require.resolve('@deepseek-ai/dsh-sdk-client/package.json')
    runtimePath = createRequire(clientPath).resolve('@deepseek-ai/dsh/package.json')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'MODULE_NOT_FOUND') throw error
    throw new AppError(
      'NOT_CONFIGURED',
      'Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh',
    )
  }
  const client = require(clientPath) as { version: string }
  const runtime = require(runtimePath) as { version: string }
  return { client: client.version, runtime: runtime.version }
}
