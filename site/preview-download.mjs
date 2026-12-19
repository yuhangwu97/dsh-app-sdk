// The preview pins each resource by digest. Only retry transport errors and temporary HTTP failures.
export async function previewDownload(url, timeoutMs) {
  for (let attempt = 1; ; attempt++) {
    let status
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
      if (response.ok) return Buffer.from(await response.arrayBuffer())
      status = response.status
      await response.body?.cancel()
      throw Error('HTTP ' + status)
    } catch (cause) {
      const retryable = !status || status === 408 || status === 429 || status >= 500
      const detail = cause.cause?.code || cause.message
      const message = 'Preview download failed for ' + url + ' (attempt ' + attempt + ') ' + detail
      if (!retryable || attempt >= 3) throw Error(message, { cause })
      console.warn(message)
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
    }
  }
}
