import { authFields, authLabel } from './http-auth.js'

const slotName = id => id ? '系统 ' + id.slice(-1) : '主系统'

export function routeSummary(config) {
  const { plan, services = [] } = config
  if (!plan || !services.length) return []
  return [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request].map(({ service, path }, index) => {
    const target = service ? services.find(item => item.id === service) : config
    return '第 ' + (index + 1) + ' 步 · ' + slotName(service) + ' · ' + target.baseURL + path + ' · ' + authLabel(target)
  })
}

export function serviceFields({ state, node, field, button, live, template }) {
  const hosts = state.connectorHosts ?? []
  const demo = hosts.includes('https://example.invalid')
  const panel = node('div', 'cx-systems')
  const choices = node('datalist', '', ...hosts.map(url => new Option(url, url)))
  choices.id = 'cx-hosts-' + crypto.randomUUID()
  live.base.setAttribute('list', choices.id)
  live.fields.append(choices)
  const cache = new Map()
  const saved = (config, id) => config?.services?.find(s => s.id === id)
  function systemName(id, address) {
    const host = URL.parse(address)?.host
    return slotName(id) + (host ? ' · ' + host : '')
  }
  const primaryLabel = systemName('', live.base.value)
  const services = Array.from({ length: 5 }, (_, i) => {
    const id = 'service' + (i + 2)
    const label = systemName(id, saved(live.config, id)?.baseURL ?? template?.systems?.[id]?.baseURL)
    return { id, label }
  })
  function create(id) {
    const config = saved(live.config, id)
    const prior = saved(live.prior, id)
    const item = template?.systems?.[id]
    const label = slotName(id)
    const base = Object.assign(node('input'), { type: 'url', maxLength: 2048,
      value: config?.baseURL ?? item?.baseURL ?? (demo ? ['customer_care', 'ticket_escalation'].includes(template?.id) && id === 'service2'
        ? 'https://benefits.example.invalid' : 'https://tickets.example.invalid' : ''),
      placeholder: 'https://api.example.org' })
    base.setAttribute('list', choices.id)
    const auth = authFields({ node, field, button, id: live.id, base, config, prior, http: true,
      demo, grants: state.connectorSources, issuers: state.connectorIssuers })
    if (item?.auth) auth.applyRecommendation(item.auth.selection)
    const section = node('section', 'cx-live-fields', node('h3', '', label + ' · 独立认证'),
      field('服务地址', base, item?.auth ? '来自文档 · ' + item.auth.label : '按此步骤使用的系统选择许可地址。'),
      auth.fields)
    return { section, base, auth, read() {
      const baseURL = base.value.trim()
      if (!/^https:\/\/[^\\\s@?#]+$/.test(baseURL) || !hosts.includes(URL.parse(baseURL)?.origin) || demo && !hosts.includes(baseURL))
        throw Error(label + ' · 请填写宿主许可的 HTTPS 服务地址。')
      try {
        const { token, metadata } = auth.read()
        return { config: { id, baseURL, ...metadata }, token }
      } catch (err) { throw Error(label + ' · ' + err.message) }
    } }
  }
  let active = []
  function onServicesChange(ids) {
    active = ids
    for (const id of ids) if (!cache.has(id)) cache.set(id, create(id))
    panel.replaceChildren(...ids.map(id => cache.get(id).section))
    panel.hidden = !ids.length
  }
  function complete(action) {
    if (!active.length) return action
    const tokens = {}
    action.config.services = active.map(id => {
      const { config, token } = cache.get(id).read()
      if (token) tokens[id] = token
      return config
    })
    if (Object.keys(tokens).length) action.serviceTokens = tokens
    return action
  }
  function bind(editor) {
    function refresh() {
      editor.updateSystems({ '': systemName('', live.base.value),
        ...Object.fromEntries([...cache].map(([key, { base }]) => [key, systemName(key, base.value)])) })
    }
    for (const root of [panel, live.fields]) root.addEventListener('change', refresh)
    refresh()
  }
  function onDocument(doc, method, path, id) {
    live.auth.onDocument(null)
    for (const item of cache.values()) item.auth.onDocument(null)
    if (doc) (id ? cache.get(id)?.auth : live.auth)?.onDocument(doc, method, path)
  }
  return { panel, primaryLabel, services, onServicesChange, complete, bind, onDocument }
}
