const defaultModel = 'deepseek-v4-flash'
const deepSeekOrigin = 'https://api.deepseek.com'

export async function checkDeepSeekModel(
  { apiKey, name = defaultModel } = {},
) {
  const start = performance.now()
  const model = name === defaultModel || name === 'deepseek-v4-pro' ? name : null
  let httpStatus
  function finish(code) {
    return {
      ok: !code,
      model,
      durationMs: Math.round(performance.now() - start),
      ...(code && { code }),
      ...(httpStatus && { httpStatus }),
    }
  }
  if (!model)
    return finish('INVALID_INPUT')
  if (apiKey === undefined || (typeof apiKey === 'string' && !apiKey.trim()))
    return finish('NOT_CONFIGURED')
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(apiKey))
    return finish('INVALID_INPUT')

  const signal = AbortSignal.timeout(10_000)
  try {
    const response = await fetch(deepSeekOrigin + '/models', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + apiKey, accept: 'application/json' },
      signal,
      redirect: 'error',
    })
    httpStatus = response.status
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      const errors = {
        401: 'AUTH_FAILED',
        402: 'INSUFFICIENT_BALANCE',
        403: 'ACCESS_DENIED',
        429: 'RATE_LIMITED',
      }
      return finish(errors[httpStatus] ?? 'MODEL_UNAVAILABLE')
    }
    const maxBytes = 256 * 1024
    if (
      !response.body ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
        'application/json' ||
      Number(response.headers.get('content-length')) > maxBytes
    ) {
      await response.body?.cancel().catch(() => {})
      return finish('INVALID_OUTPUT')
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > maxBytes) return finish('INVALID_OUTPUT')
      chunks.push(chunk)
    }
    const catalog = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    )
    if (catalog?.object !== 'list' || !Array.isArray(catalog.data)) return finish('INVALID_OUTPUT')
    const entries = catalog.data.filter((item) => item?.id === model)
    if (!entries.length) return finish('MODEL_NOT_LISTED')
    if (entries.length !== 1 || entries[0].object !== 'model' || entries[0].owned_by !== 'deepseek')
      return finish('INVALID_OUTPUT')
    return finish()
  } catch {
    return finish(
      signal.aborted ? 'MODEL_TIMEOUT' : httpStatus ? 'INVALID_OUTPUT' : 'MODEL_UNAVAILABLE',
    )
  }
}
