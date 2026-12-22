// Session selection stays in the shell. This view never sends a selectable tenant ID.
export function tenancy(ctx) {
  const { state, node, icon, button, admin, edit, field, textInput, toUnits,
    money, badge, section, table, switchTenant } = ctx
  const { policy, apps, studio, members } = state
  const { paused, maxSeats, maxApps, maxBudget } = policy
  const name = state.tenantName || state.tenant
  const seats = members.filter(item => item.active).length
  const allocated = apps.reduce((sum, item) => sum + BigInt(item.budget), 0n)
  const committed = apps.reduce((sum, item) => sum + BigInt(item.held) + BigInt(item.spent), 0n)
  const installed = new Map(studio.installed.map(item => [item.id, item]))
  const online = apps.filter(app => app.enabled && installed.get(app.id)?.published).length
  const div = (cls, ...children) => node('div', cls, ...children)
  const small = text => node('small', '', text)
  const title = node('h2', '', name)
  const status = node('span', paused ? 'badge waiting' : 'badge enabled', paused ? '业务已暂停' : '运行中')

  function editQuota() {
    const seatsInput = textInput(String(maxSeats))
    const appsInput = textInput(String(maxApps))
    seatsInput.inputMode = appsInput.inputMode = 'numeric'
    seatsInput.maxLength = 4
    appsInput.maxLength = 3
    const budget = textInput(maxBudget === null ? '' : money(maxBudget).slice(1).replaceAll(',', ''))
    budget.inputMode = 'decimal'
    budget.required = false
    budget.placeholder = '不设总额上限'
    edit('调整企业配额', [
      div('detail', node('strong', '', name), small('租户 ID · ' + state.tenant)),
      field('有效席位上限', seatsInput, '当前 ' + seats + ' 席，最多 1,000 席。停用成员不占席位。'),
      field('应用数量上限', appsInput, '已有 ' + apps.length + ' 个，最多 500 个。停用应用仍计入总数。'),
      field('总预算上限（元）', budget, '已分配 ' + money(allocated) + '。留空不设上限，0 表示不分配预算。'),
    ], () => {
      const count = (input, min, max, label) => {
        const value = input.value.trim()
        if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
          throw Error(label + '应为 ' + min + ' 至 ' + max + ' 之间的整数。')
        return Number(value)
      }
      const maxSeats = count(seatsInput, seats, 1000, '席位上限')
      const maxApps = count(appsInput, apps.length, 500, '应用上限')
      const amount = budget.value.trim()
      const maxBudget = amount ? toUnits(amount) : null
      if (amount && maxBudget === null) throw Error('请输入有效的非负金额，最多六位小数。')
      if (maxBudget !== null && BigInt(maxBudget) < allocated)
        throw Error('总预算不得低于已分配的 ' + money(allocated) + '。请先调低应用预算。')
      if (maxBudget !== null && (policy.maxBudget === null || maxBudget < policy.maxBudget) &&
          BigInt(maxBudget) < committed)
        throw Error('总预算不得调低至已用和预占金额 ' + money(committed) + ' 以下。')
      if (maxSeats === policy.maxSeats && maxApps === policy.maxApps && maxBudget === policy.maxBudget)
        throw Error('配额没有变化。')
      return { type: 'quota', maxSeats, maxApps, maxBudget }
    }, '保存配额')
  }

  function changeAvailability() {
    const verb = paused ? '恢复' : '暂停'
    edit(verb + '企业业务', [
      div('detail', node('strong', '', name), small('租户 ID · ' + state.tenant)),
      node('p', '', paused
        ? '恢复后，仍获授权的成员可继续使用已启用的应用。已下线的编排需要重新发布。'
        : '将阻止应用调用、试运行、发布、新增插件授权、审批提交与通过、预算预占。已执行的外部操作不会回滚。'),
      node('p', 'muted', '保留成员、应用、草稿和发布版本。管理、撤权与已有账单结算仍可进行。'),
    ], () => ({ type: paused ? 'resume' : 'pause' }), '确认' + verb)
  }

  function resource(page, glyph, caption, used, cap, detail, format = String) {
    const card = node('a', 'tn-resource',
      div('tn-label', icon(glyph), caption, icon('next')),
      div('tn-value numeric', node('strong', '', format(used)),
        node('span', 'muted', cap === null ? '未设上限' : '/ ' + format(cap))))
    card.href = '#' + page
    if (cap !== null) {
      const meter = node('progress')
      meter.max = cap || 1
      meter.value = Number(used)
      meter.setAttribute('aria-label', caption + '已使用 ' + format(used) + '，上限 ' + format(cap))
      card.append(meter)
      if (Number(used) >= cap) card.classList.add('tn-full')
    }
    card.append(small(detail))
    return card
  }

  const controls = div('tn-actions',
    admin() ? button(paused ? '恢复业务' : '暂停业务', changeAvailability, paused ? 'primary' : 'tn-pause') : null,
    button('切换企业', switchTenant, 'compact', 'organization'))
  const identity = div('panel tenant-card',
    div('tenant-name', icon('organization'), div('', div('tn-name', title, status),
      small('租户 ID · ' + state.tenant + '　配置版本 v' + state.version))),
    controls)
  const limits = node('section', 'panel',
    div('section-title', node('h2', '', '资源配额'),
      admin() ? button('调整配额', editQuota, 'primary') : small('仅管理员可调整')),
    div('tn-grid',
      resource('members', 'members', '有效席位', seats, maxSeats,
        '剩余 ' + (maxSeats - seats) + ' 席 · 已停用 ' + (members.length - seats) + ' 人'),
      resource('apps', 'apps', '企业应用', apps.length, maxApps,
        '市场安装 ' + installed.size + ' 个 · 独立应用 ' + (apps.length - installed.size) + ' 个'),
      resource('apps', 'money', '已分配预算', allocated, maxBudget,
        '已用和预占 ' + money(committed) +
          (maxBudget === null ? '' : ' · 可分配 ' + money(BigInt(maxBudget) - allocated)), money)),
    div('tn-strip',
      node('span', '', paused ? '企业业务已暂停，成员暂时不能调用应用。' : '在线编排 ' + online + ' 个'),
      node('span', '', '已授权插件 ' + studio.grants.length + ' 个'),
      node('span', '', '停用应用仍占用应用名额和已分配预算。')))
  const list = section('企业应用', 'apps', div('result', table(
    ['应用', '应用 ID', '访问', '编排状态', '预算上限'],
    apps.map(app => {
      const item = installed.get(app.id)
      const access = !app.enabled ? badge('disabled') : paused
        ? node('span', 'badge waiting', '企业暂停') : badge('enabled')
      return [app.name, node('code', '', app.id), access,
        !item ? '独立应用' : !item.published ? '草稿' : item.dirty ? '已发布 · 新草稿' : '已发布',
        money(app.budget)]
    }))))
  const root = div('tn-root', identity, limits, list)
  const records = state.events.filter(item => item.policy).slice(0, 5)
  if (records.length) {
    const labels = { quota: '调整配额', pause: '暂停业务', resume: '恢复业务' }
    root.append(section('近期治理记录', 'audit', div('result', table(
      ['时间', '操作者 ID', '操作', '席位上限', '应用上限', '总预算上限'],
      records.map(row => [
        new Date(row.at).toLocaleString('zh-CN'), row.actor, labels[row.action],
        row.policy.maxSeats, row.policy.maxApps,
        row.policy.maxBudget === null ? '未设上限' : money(row.policy.maxBudget),
      ])))))
  }
  return root
}
