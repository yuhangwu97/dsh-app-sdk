// Worker entry only. A worker keeps CPU-heavy trusted document parsing off the
// request loop. It is not an untrusted-file sandbox.
import { parentPort, workerData } from 'node:worker_threads'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { extractDocumentText } from '@yuhangwu97/dsh-app-sdk/internal/knowledge/documents.js'

if (parentPort) {
  try {
    const markdown = 'html' in workerData
      ? (await import('./connector-document-html.js')).htmlToMarkdown(workerData.html)
      : await extractDocumentText({ filename: workerData.filename, data: workerData.data }, workerData.connector === true)
    parentPort.postMessage({ markdown })
  } catch (error) {
    const code = error instanceof AppError && ['NOT_CONFIGURED', 'QUOTA_EXCEEDED'].includes(error.code)
      ? error.code : 'INVALID_INPUT'
    parentPort.postMessage({ code })
  }
}
