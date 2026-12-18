// Worker entry only. A worker keeps CPU-heavy trusted document parsing off the
// request loop. It is not an untrusted-file sandbox.
import { parentPort, workerData } from 'node:worker_threads'
import { AppError } from '../../contracts/errors.js'
import { documentToMarkdown } from '../../knowledge/documents.js'

if (parentPort) {
  try {
    const markdown = await documentToMarkdown(workerData)
    parentPort.postMessage({ markdown })
  } catch (error) {
    parentPort.postMessage({
      code: error instanceof AppError && error.code === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'INVALID_INPUT',
    })
  }
}
