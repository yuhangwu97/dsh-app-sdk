export const routeReasons = new Map([
  ['primary', '主路由优先'],
  ['economy', '按等量输入与输出费率优先'],
  ['disabled', '优先候选已停用，切换至另一条路由'],
  ['unhealthy', '优先候选探测确认故障，切换至另一条路由'],
  ['unavailable', '无可用候选路由'],
  ['denied', '应用未获路由授权'],
])

export const allowsRoute = (route, app) => route.apps === undefined || route.apps.includes(app)
export const routingRate = route => route.rates.inputPerMillion + route.rates.outputPerMillion

export function previewDecision(policy, app, routes, disabled, unhealthy) {
  const primary = routes.get(policy.primary)
  const backup = routes.get(policy.backup)
  if (!primary || !backup) return { reason: 'unavailable' }
  if (!allowsRoute(primary, app) || !allowsRoute(backup, app) || Boolean(primary.demo) !== Boolean(backup.demo))
    return { reason: 'denied' }

  const economy = policy.mode === 'economy'
  const [preferred, alternate] = economy && routingRate(backup) < routingRate(primary)
    ? [backup.id, primary.id] : [primary.id, backup.id]
  const blocked = id => disabled.has(id) ? 'disabled' : unhealthy.has(id) ? 'unhealthy' : undefined
  const reason = blocked(preferred)
  if (!reason) return { provider: preferred, reason: economy ? 'economy' : 'primary' }
  if (!blocked(alternate)) return { provider: alternate, reason }
  return { reason: 'unavailable' }
}
