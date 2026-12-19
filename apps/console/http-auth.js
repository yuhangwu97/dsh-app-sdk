const methods = new Map([
  ['bearer', 'Bearer Token'], ['x-api-key', 'X-API-Key'], ['x-access-token', 'X-Access-Token'],
  ['oauth2', 'OAuth 2.0 · 客户端凭据'], ['basic', 'HTTP Basic'], ['hmac', 'HMAC-SHA256 · RFC 9421'],
])
const scheme = config => config?.profile?.kind ?? config?.authHeader?.toLowerCase() ?? 'bearer'
const validPath = path => typeof path === 'string' && path.length <= 1024 && path.startsWith('/') &&
  path.slice(1).split('/').every(part => /^[\w-][\w.-]{0,127}$/.test(part))

export function authLabel(config) {
  const p = config.profile
  const label = methods.get(scheme(config))
  return [label, p?.username, p?.keyId, p?.clientId, p?.path, p?.mode && 'client_secret_' + p.mode,
    p?.scope, config.sourceId && 'DSH · ' + config.sourceId].filter(Boolean).join(' · ')
}

// Extract only security metadata, never accept addresses, examples or secrets from a document.
function recommendations(doc, method, path, base, trusted) {
  const operation = doc.paths?.[path]?.[method.toLowerCase()]
  const security = operation?.security ?? doc.security
  if (!Array.isArray(security)) return []
  const schemes = doc.components?.securitySchemes
  const found = []
  for (const entry of security.slice(0, 24)) {
    if (!entry || Object.keys(entry).length !== 1) continue
    const name = Object.keys(entry)[0]
    if (!schemes || !Object.hasOwn(schemes, name)) continue
    const s = schemes[name]
    if (s?.type === 'http' && typeof s.scheme === 'string' && /^(basic|bearer)$/i.test(s.scheme))
      found.push({ kind: s.scheme.toLowerCase() })
    if (s?.type === 'apiKey' && s.in === 'header' && typeof s.name === 'string' && /^x-(api-key|access-token)$/i.test(s.name))
      found.push({ kind: s.name.toLowerCase() })
    const grant = s?.type === 'oauth2' && s.flows?.clientCredentials
    if (!grant || !Array.isArray(entry[name])) continue
    let route = grant.tokenUrl
    if (typeof route !== 'string' || /[\\?#\s]/.test(route)) continue
    if (!trusted.includes(route) && route.startsWith('https://') && URL.canParse(route) && URL.canParse(base)) {
      const parsed = new URL(route)
      if (parsed.origin !== new URL(base).origin || parsed.origin + parsed.pathname !== route) continue
      route = parsed.pathname
    }
    if ((!trusted.includes(route) && !validPath(route)) || !entry[name].every(s => typeof s === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s))) continue
    const scope = entry[name].join(' ')
    if (scope.length <= 1024) found.push({ kind: 'oauth2', path: route, scope })
  }
  return found
}

export function authFields({ node, field, button, config, prior, base, id, http, demo, grants = [], issuers = [] }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const option = ([value, label]) => new Option(label, value)
  const choice = node('select', '', ...[...methods].slice(0, http ? methods.size : 3).map(option))
  const source = node('select', '', new Option('由本系统加密保管', ''))
  for (const g of grants) source.add(new Option('DSH · ' + g.alias, g.alias))
  if (config?.sourceId && !grants.some(g => g.alias === config.sourceId))
    source.add(new Option('不可用 · ' + config.sourceId, config.sourceId))
  source.value = config?.sourceId ?? ''
  const provider = field('凭据来源', source, '由宿主指定可用的 DSH 凭据，执行时重新读取。')
  provider.hidden = !http || !grants.length && !source.value
  const input = (limit, placeholder = '') => Object.assign(node('input'), {
    maxLength: limit, placeholder, spellcheck: false, autocomplete: 'off',
  })
  const key = input(128, '例如 erp-service')
  const username = input(128)
  const client = input(256)
  const path = input(1024, '/oauth/token')
  const trusted = () => issuers.filter(rule => rule.origin === URL.parse(base.value.trim())?.origin).map(rule => rule.endpoint)
  const endpoints = node('datalist')
  endpoints.id = 'cx-oauth-endpoints'
  path.setAttribute('list', endpoints.id)
  const scope = input(1024, '例如 orders.read tickets.read')
  const mode = node('select', '', new Option('client_secret_basic', 'basic'), new Option('client_secret_post', 'post'))
  const secret = Object.assign(input(8192), { type: 'password', autocomplete: 'new-password' })
  const credential = field('接口令牌', secret)
  const help = node('small')
  credential.append(help)
  const userField = field('用户名', username)
  const keyField = field('签名密钥 ID', key)
  const oauth = box('cx-live-form-grid cx-oauth', field('Client ID', client), field('客户端认证方式', mode),
    field('令牌路径', path, '填写同源路径，或选择宿主授权的独立令牌地址。'), field('Scope（可选）', scope, '多个权限用空格分隔。'))
  const info = node('small', 'cx-auth-info')
  const suggestion = box('cx-auth-suggest')
  suggestion.hidden = true
  const methodsField = field(http ? '接口认证' : '认证头', choice)
  const basics = box('cx-live-form-grid', methodsField, provider, userField, keyField)
  const fields = box('cx-auth', endpoints, basics, oauth, info, suggestion)
  function load(value) {
    choice.value = scheme(value)
    const p = value?.profile
    client.value = p?.clientId ?? ''
    username.value = p?.username ?? ''
    key.value = p?.keyId ?? ''
    path.value = p?.path ?? '/oauth/token'
    scope.value = p?.scope ?? ''
    mode.value = p?.mode ?? 'basic'
    secret.value = ''
  }
  function profile() {
    const kind = choice.value
    if (kind === 'basic') return { kind, username: username.value.trim() }
    if (kind === 'hmac') return { kind, keyId: key.value.trim() }
    if (kind === 'oauth2') return { kind, clientId: client.value.trim(), path: path.value.trim(), mode: mode.value,
      ...(scope.value.trim() && { scope: scope.value.trim().replace(/\s+/g, ' ') }) }
  }
  function needsSecret() {
    return !prior || prior.sourceId || prior.baseURL !== base.value.trim() || scheme(prior) !== choice.value ||
      JSON.stringify(prior.profile) !== JSON.stringify(profile())
  }
  const selected = () => grants.find(g => g.alias === source.value)
  function sync() {
    const kind = choice.value
    const managed = Boolean(source.value)
    for (const el of [choice, client, path, scope, mode, username, key]) el.disabled = managed
    endpoints.replaceChildren(...trusted().map(url => new Option(url, url)))
    oauth.hidden = kind !== 'oauth2'
    const target = oauth.hidden ? basics : oauth
    if (credential.parentElement !== target) target.append(credential)
    keyField.hidden = kind !== 'hmac'
    userField.hidden = kind !== 'basic'
    credential.hidden = demo || managed
    credential.firstChild.textContent = ({ oauth2: 'Client Secret', basic: '密码', hmac: '签名密钥' })[kind] ?? '接口令牌'
    secret.required = !credential.hidden && needsSecret()
    help.textContent = secret.required ? '首次配置或更改地址、认证参数时需重新填写。' : '留空沿用原凭据，输入新值可轮换。'
    const rule = selected()
    const details = {
      basic: '用户名不能含冒号，仅通过 HTTPS 发送。',
      hmac: '密钥至少 32 个字符。上游需支持 RFC 9421 和内容摘要，校验 60 秒有效期及随机数。',
      oauth2: '由服务端换取令牌，到期前按需重新获取。401 会清除缓存，不自动重复业务请求。',
    }
    info.textContent = [details[kind], managed && (rule ? '支持 ' + rule.connectors.join('、') + ' · ' + rule.baseURL : '该来源已撤销，请重新选择。'),
      demo && '演示只核对配置，不交换令牌或发送业务请求。'].filter(Boolean).join(' ')
    info.hidden = !info.textContent
  }
  function onDocument(doc, method, route) {
    suggestion.hidden = !doc
    suggestion.replaceChildren()
    if (!doc) return
    const found = recommendations(doc, method, route, base.value.trim(), trusted())
    suggestion.append(node('small', '', found.length ? 'OpenAPI 认证建议 · 应用后清空未保存的密钥，请核对整条流程。'
      : '文档未指定可直接匹配的认证方式，请核对接口认证。'))
    for (const item of found.slice(0, 6)) {
      const label = [methods.get(item.kind), item.path, item.scope].filter(Boolean).join(' · ')
      suggestion.append(button('采用 ' + label, () => {
        source.value = ''
        load({ profile: item })
        sync()
        fields.scrollIntoView({ block: 'center' })
        choice.focus({ preventScroll: true })
      }, 'compact'))
    }
  }
  source.onchange = () => {
    const grant = selected()
    if (grant) base.value = grant.baseURL
    load(grant ?? config)
    sync()
  }
  choice.onchange = () => { secret.value = ''; sync() }
  for (const el of [base, client, path, scope, username, key, mode])
    el.addEventListener('input', () => { secret.value = ''; sync() })
  load(config)
  sync()
  function read() {
    const p = profile()
    if (p?.kind === 'basic' && (!/^[!-~]{1,128}$/.test(p.username) || p.username.includes(':'))) throw Error('请填写不含空格和冒号的 Basic 用户名。')
    if (p?.kind === 'hmac' && !/^[\w-][\w.-]{0,127}$/.test(p.keyId)) throw Error('请填写有效的签名密钥 ID。')
    if (p?.kind === 'oauth2') {
      if (!/^[!-~]{1,256}$/.test(p.clientId)) throw Error('请填写有效的 Client ID。')
      if (!validPath(p.path) && !trusted().includes(p.path)) throw Error('请填写同源路径（如 /oauth/token）或选择已许可的独立令牌地址。')
      if (p.scope && !p.scope.split(' ').every(s => /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s))) throw Error('Scope 请用空格分隔，不能包含引号和反斜杠。')
    }
    if (source.value) {
      const grant = selected()
      if (!grant || !grant.connectors.includes(id.value.trim()) || grant.baseURL !== base.value.trim())
        throw Error('连接器 ID 或服务地址与 DSH 凭据授权不一致。')
    }
    const token = credential.hidden ? '' : secret.value
    if (secret.required && !token) throw Error('请填写' + credential.firstChild.textContent + '。')
    if (token && !/^[!-~]+$/.test(token)) throw Error('凭据须使用无空格的可见 ASCII 字符。')
    if (token && p?.kind === 'hmac' && token.length < 32) throw Error('签名密钥至少 32 个字符。')
    if (token && choice.value === 'bearer' && !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('请只填写 Bearer 令牌本身。')
    return { token, metadata: { ...(p && { profile: p }), ...(source.value && { sourceId: source.value }),
      ...(!p && choice.value !== 'bearer' && { authHeader: choice.value }) } }
  }
  return { fields, read, onDocument, focus() { fields.scrollIntoView({ block: 'center' }); choice.focus({ preventScroll: true }) } }
}
