const states = { pending: '待投递', sending: '发送中', delivered: '已送达', failed: '失败', retry: '等待重试', orphan: '地址已变更' }
const kinds = { ping: '连通性测试', 'run.ok': '运行成功', 'run.failed': '运行失败' }
const stamp = at => new Date(at).toLocaleString('zh-CN', { hour12: false })
export function webhooks({ state, admin, node, button, table, runLink, apply, refresh }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  if (!admin() || !state.webhooks) return box('empty', '仅已启用 Webhook 的企业管理员可访问。')
  const { endpoints, localReceiver, events, evicted } = state.webhooks
  const hint = value => node('small', '', value)
  const badge = (ok, label) => node('span', 'badge ' + (ok ? 'enabled' : 'disabled'), label)
  const rows = endpoints.map(({ id, name, app, enabled, user }) => {
    const toggle = button(enabled ? '暂停' : '启用', () => apply({ type: 'webhookToggle', id, enabled: !enabled }), 'compact')
    toggle.disabled = !enabled && state.policy.paused
    const actions = box('hook-actions', toggle)
    if (!user) {
      const ping = button('发送测试', () => apply({ type: 'webhookTest', id }), 'primary')
      ping.disabled = !enabled || state.policy.paused
      actions.append(ping)
    }
    const nameOf = state.apps.find(a => a.id === app)?.name
    return [box('', node('strong', '', name), hint(id)), user ? '入站触发' : '出站通知',
      box('', nameOf || app, hint(nameOf ? app : '等待发布此应用 ID')),
      user ? box('', '执行成员 · ' + user, hint('/api/webhooks/' + state.tenant + '/' + id))
        : localReceiver ? '本机签名回执' : 'HTTPS · HMAC-SHA256',
      badge(enabled, enabled ? '已启用' : '已暂停'), actions]
  })
  const log = events.map(row => {
    const target = endpoints.find(t => t.id === row.target)
    const retry = button('重新投递', () => apply({ type: 'webhookRetry', id: row.id }), 'compact')
    retry.disabled = !target?.enabled || state.policy.paused
    return [box('', kinds[row.type], hint(stamp(row.at))),
      box('', target?.name || row.target, hint(row.id)),
      row.requestId ? box('', runLink(row.app, row.requestId), hint(row.app + ' · v' + row.revision + (row.code ? ' · ' + row.code : ''))) : '—',
      box('', badge(row.status === 'delivered', states[row.status]), row.status === 'retry' ? hint(stamp(row.due)) : undefined),
      box('', row.attempts + ' 次', hint(row.http ? 'HTTP ' + row.http : '—')), row.status === 'failed' ? retry : '—']
  })
  const title = (label, aside) => box('hook-heading', node('h2', '', label), aside)
  return box('hook-space',
    box('panel', title('连接端点 · ' + rows.length, hint('由企业服务端配置')),
      table(['名称 / ID', '方向', '关联应用', '接入方式', '状态', '操作'], rows),
      box('hook-note', localReceiver ? '本机仅做签名和验签，不访问外部网络。发送测试后，稍候刷新查看 204 回执。' :
        '入站可触发已发布应用。出站只发送运行元数据，暂停后停止新通知，恢复后继续投递已有队列。')),
    box('panel', title('最近投递 · ' + events.length, button('刷新回执', refresh, 'compact')),
      log.length ? table(['事件 / 入队时间', '端点 / 事件 ID', '请求编号 / 应用', '状态', '尝试', '操作'], log)
        : box('empty', '暂无投递记录。发送测试事件或运行关联的已发布应用后，在此查看回执。'),
      box('hook-note', '保留最近 100 条事件，已移出 ' + evicted + ' 条。重试沿用同一事件 ID，请在接收端去重。')))
}
