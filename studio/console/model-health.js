const verificationAgeMs = 24 * 60 * 60 * 1000
// Match the Console audit schema's probeCode enum.
const probeFailureCodes = new Set([
  'ABORTED', 'DENIED', 'INVALID_INPUT', 'INVALID_OUTPUT', 'MISSING_RECEIPT',
  'MODEL_LIMIT', 'MODEL_UNAVAILABLE', 'NOT_CONFIGURED', 'QUOTA_EXCEEDED',
  'REVISION_CONFLICT', 'RUNTIME_FAILED', 'TENANT_BUSY',
])
const probeFailureHints = new Map([
  ['MODEL_UNAVAILABLE', '请检查供应商凭据、模型权限和端点，再重新探测。'],
  ['MODEL_LIMIT', '请检查供应商的用量和限流，再重新探测。'],
  ['ABORTED', '请先按请求号核对用量，再重新探测。'],
  ['MISSING_RECEIPT', '请先按请求号核对用量，再重新探测。'],
  ['INVALID_OUTPUT', '请检查响应模型和供应商协议，再重新探测。'],
  ['REVISION_CONFLICT', '探测期间配置版本发生变更，请重新探测。'],
])

export function safeProbeFailureCode(code) {
  return probeFailureCodes.has(code) ? code : undefined
}

export function modelHealth(state, routeId) {
  const catalog = state.modelCatalog
  const route = catalog?.routes.find(row => row.id === routeId)
  if (!route) return undefined

  const vendor = catalog.vendors.find(row => row.id === route.vendor)
  const events = state.events ?? []
  const receipts = (state.models?.receipts ?? []).filter(row =>
    row.provider === routeId && row.nodeId === 'catalog-probe')
  const outcomes = new Map()
  const history = []
  let changeIndex = -1
  let changeDetail
  let hasIdentityBoundary = false
  let sawOutcome = false

  // The audit array is in commit order, newest first. Only claims determine attempt order.
  for (const [index, entry] of events.entries()) {
    const isRoute = entry.target === routeId
    const isVendor = entry.target === route.vendor
    // A reused ID does not transfer history from the previous route or vendor.
    if ((isRoute && (entry.action === 'modelCreate' || entry.action === 'modelRemove')) ||
        (isVendor && (entry.action === 'vendorCreate' || entry.action === 'vendorRemove'))) {
      hasIdentityBoundary = true
      break
    }

    let change
    if (isRoute && entry.action === 'modelUpdate') change = '模型配置已修改，请重新探测。'
    if (isRoute && entry.action === 'providerToggle') change = '模型启停状态已变更，请重新探测。'
    if (isVendor && entry.action === 'vendorRotate') change = '供应商密钥已轮换，请重新探测。'
    if (change) {
      changeIndex = index
      changeDetail ??= change
      continue
    }
    if (!isRoute) continue

    if (entry.action === 'modelProbeSuccess' || entry.action === 'modelProbeFailure') {
      sawOutcome = true
      if (entry.requestId && !outcomes.has(entry.requestId)) outcomes.set(entry.requestId, { entry, index })
      continue
    }
    if (entry.action !== 'modelProbe') continue

    const match = outcomes.get(entry.requestId)
    outcomes.delete(entry.requestId)
    const outcome = match?.entry
    const passed = outcome?.action === 'modelProbeSuccess'
    const receipt = passed ? receipts.find(row => row.requestId === entry.requestId) : undefined
    const usage = receipt?.usage
    history.push({
      at: entry.at,
      requestId: entry.requestId,
      status: passed ? 'success' : outcome ? 'failed' : 'unknown',
      code: outcome?.action === 'modelProbeFailure' ? safeProbeFailureCode(outcome.code) : undefined,
      app: receipt?.app,
      previousConfiguration: changeIndex !== -1,
      crossedChange: !!match && match.index < changeIndex,
      latencyMs: passed ? outcome.latencyMs : undefined,
      estimate: receipt?.estimate,
      usage: usage ? {
        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens, cacheReadTokens: usage.cacheReadTokens,
      } : undefined,
    })
    if (history.length === 5) break
  }

  const result = (status, label, detail) => ({ status, label, detail, history })
  if (vendor?.protocol === 'openai' && !catalog.openAIBaseURLs?.includes(vendor.baseURL)) {
    return result('unavailable', '不可用', '供应商端点授权已收回，暂无法探测。')
  }
  if (state.models?.disabled?.includes(routeId)) {
    return result('unavailable', '不可用', '模型已停用，重新启用后请探测。')
  }
  if (!vendor || (state.models?.providers && !state.models.providers.some(row => row.id === routeId))) {
    return result('unavailable', '不可用', '模型路由当前未注册，恢复后请探测。')
  }

  const latest = history[0]
  if (!latest) {
    if (!hasIdentityBoundary && (sawOutcome || receipts.length)) {
      return result('unknown', '验证结果不明', '保留的记录缺少对应的探测发起事件，请重新探测。')
    }
    return result('unverified', '未验证', changeDetail ?? '当前配置暂无探测记录，请发起探测。')
  }
  if (latest.previousConfiguration) return result('stale', '待重新验证', changeDetail)
  if (latest.status === 'unknown') {
    return result('unknown', '验证结果不明', '探测已发起，暂无结果。请先按请求号核对用量，再重新探测。')
  }
  if (latest.status === 'failed') {
    return result('failed', '最近探测失败', probeFailureHints.get(latest.code) ?? '请核对模型配置，再重新探测。')
  }
  const age = Date.now() - Date.parse(latest.at)
  if (!Number.isFinite(age) || age < 0 || age >= verificationAgeMs) {
    return result('stale', '待重新验证', '通过记录已过期或时间无法确认，请重新探测。')
  }
  return result('success', '最近探测通过', '验证结果反映探测发起时的配置与凭据。')
}
