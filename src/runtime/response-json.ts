import { AppError } from '../contracts/errors.js'

export async function readResponse(response: Response, maxBytes: number) {
  if (
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
      'application/json' ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel().catch(() => {})
    throw new AppError('INVALID_OUTPUT')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    if (size > maxBytes) throw new AppError('INVALID_OUTPUT')
    chunks.push(bytes)
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown
  } catch {
    throw new AppError('INVALID_OUTPUT')
  }
}
