import { reader } from './http-import.js'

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

const trustedFor = (base, issuers) => issuers.filter(rule => rule.origin === URL.parse(base)?.origin).map(rule => rule.endpoint)
const validScope = value => typeof value === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(value)
const describe = item => [methods.get(item.kind), item.path, item.scope].filter(Boolean).join(' · ')

function requirement(doc, entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 1) return
  const name = Object.keys(entry)[0]
  const schemes = doc.components?.securitySchemes
  if (!schemes || !Object.hasOwn(schemes, name) || !Array.isArray(entry[name])) return
  try {
    // Expose only the local security scheme namespace to the existing bounded reference reader.
    const definition = reader({ components: { securitySchemes: schemes } })(schemes[name])
    return { definition, scopes: entry[name] }
  } catch { /* Unknown and cyclic references require manual review. */ }
}

// A security array lists alternatives. An entry with multiple schemes requires them all.
// Never collapse either into a single automatically selected credential.
function singleOAuth(doc, security) {
  if (!Array.isArray(security) || security.length !== 1) return
  const { definition, scopes } = requirement(doc, security[0]) ?? {}
  const grant = definition?.flows?.clientCredentials
  if (definition?.type === 'oauth2' && grant && Object.keys(definition.flows).length === 1 &&
      scopes.every(s => validScope(s) && grant.scopes && Object.hasOwn(grant.scopes, s))) return definition
}

export function sharedOAuth(doc, a, b) {
  const first = singleOAuth(doc, a)
  return !!first && first === singleOAuth(doc, b)
}

function securityFor(doc, method, path) {
  const operation = doc.paths?.[path]?.[method.toLowerCase()]
  if (operation) return Object.hasOwn(operation, 'security') ? operation.security : doc.security
}

// Extract only security metadata, never accept credentials or service origins from a document.
function recommendations(doc, security, base, trusted) {
  if (!Array.isArray(security)) return []
  const found = []
  for (const entry of security.slice(0, 24)) {
    const { definition: s, scopes } = requirement(doc, entry) ?? {}
    if (s?.type === 'http' && typeof s.scheme === 'string' && /^(basic|bearer)$/i.test(s.scheme))
      found.push({ kind: s.scheme.toLowerCase() })
    if (s?.type === 'apiKey' && s.in === 'header' && typeof s.name === 'string' && /^x-(api-key|access-token)$/i.test(s.name))
      found.push({ kind: s.name.toLowerCase() })
    const grant = s?.type === 'oauth2' && s.flows?.clientCredentials
    if (!grant || !scopes.every(validScope)) continue
    let route = grant.tokenUrl
    if (typeof route !== 'string' || /[\\?#\s]/.test(route)) continue
    if (!trusted.includes(route) && route.startsWith('https://') && URL.canParse(route) && URL.canParse(base)) {
      const parsed = new URL(route)
      if (parsed.origin !== new URL(base).origin || parsed.origin + parsed.pathname !== route) continue
      route = parsed.pathname
    }
    if (!trusted.includes(route) && !validPath(route)) continue
    const scope = [...new Set(scopes)].join(' ')
    if (scope.length <= 1024) found.push({ kind: 'oauth2', path: route, scope })
  }
  return found
}

export function inferAuth(doc, steps, baseURL, issuers = []) {
  const review = warning => ({ label: '待确认认证方式', warnings: [warning] })
  const trusted = trustedFor(baseURL, issuers)
  let selection, schemeDefinition
  const required = new Set()
  for (const [index, { method, path }] of steps.entries()) {
    const prefix = '第 ' + (index + 1) + ' 步'
    const security = securityFor(doc, method, path)
    if (!Array.isArray(security) || !security.length)
      return review(prefix + '未明确要求认证，请核对后选择凭据。')
    if (security.length > 1)
      return review(prefix + '有多种认证选项，请确认整条流程共用的方式。')
    const entry = requirement(doc, security[0])
    if (!entry) return review(prefix + '的认证为可选、组合或无法解析，请手动核对。')
    const [item] = recommendations(doc, security, baseURL, trusted)
    if (!item) return review(prefix + '的认证不受支持或令牌地址未经许可，请手动核对。')
    if (selection && (entry.definition !== schemeDefinition || item.kind !== selection.kind || item.path !== selection.path))
      return review(prefix + '与前一步的认证方案或令牌地址不同，请拆分连接器或确认统一授权。')
    if (item.kind === 'oauth2') {
      if (!singleOAuth(doc, security)) return review(prefix + '有多个 OAuth 流程或未声明的权限，请核对授权类型和 Scope。')
      for (const scope of entry.scopes) required.add(scope)
    } else if (entry.scopes.length) return review(prefix + '包含额外角色要求，请确认权限。')
    selection = item
    schemeDefinition = entry.definition
  }
  if (!selection) return review('请先选择接口。')
  if (selection.kind === 'oauth2') {
    selection.scope = [...required].join(' ')
    if (selection.scope.length > 1024) return review('合并后的 Scope 超出长度限制，请拆分连接器。')
  }
  return { selection, label: describe(selection), warnings: [] }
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
  const trusted = () => trustedFor(base.value.trim(), issuers)
  const endpoints = node('datalist')
  endpoints.id = 'cx-oauth-' + crypto.randomUUID()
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
  let pristine = !config && !prior
  fields.addEventListener('input', () => { pristine = false })
  function applyRecommendation(item) {
    if (!http || !pristine || source.value || secret.value) return false
    pristine = false
    const { kind } = item ?? {}
    function manual() {
      const placeholder = new Option('请手动选择认证方式', '')
      placeholder.disabled = true
      choice.prepend(placeholder)
      choice.value = ''
      sync()
      return false
    }
    if (!methods.has(kind) || kind === 'hmac') return manual()
    const next = { kind }
    if (kind === 'oauth2') {
      if (!validPath(item.path) && !trusted().includes(item.path)) return manual()
      if (item.scope && (typeof item.scope !== 'string' || item.scope.length > 1024 || !item.scope.split(' ').every(validScope))) return manual()
      next.path = item.path
      next.scope = item.scope
    }
    load({ profile: next })
    sync()
    return true
  }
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
    credential.hidden = demo || managed || !kind
    credential.firstChild.textContent = ({ oauth2: 'Client Secret', basic: '密码', hmac: '签名密钥' })[kind] ?? '接口令牌'
    secret.required = !credential.hidden && needsSecret()
    help.textContent = secret.required ? '首次配置或更改地址、认证参数时需重新填写。' : '留空沿用原凭据，输入新值可轮换。'
    const rule = selected()
    const available = http && !managed && grants.some(g =>
      g.connectors.includes(id.value.trim()) && g.baseURL === base.value.trim() && scheme(g) === kind &&
      (kind !== 'oauth2' || (g.profile.path === path.value.trim() && (g.profile.scope ?? '') === scope.value.trim())))
    const details = {
      basic: '用户名不能含冒号，仅通过 HTTPS 发送。',
      hmac: '密钥至少 32 个字符。上游需支持 RFC 9421 和内容摘要，校验 60 秒有效期及随机数。',
      oauth2: '由服务端换取令牌，到期前按需重新获取。401 会清除缓存，不自动重复业务请求。',
    }
    info.textContent = [details[kind], managed && (rule ? '支持 ' + rule.connectors.join('、') + ' · ' + rule.baseURL : '该来源已撤销，请重新选择。'),
      available && '有匹配的 DSH 授权，可在凭据来源中选择并核对。',
      demo && '演示只核对配置，不交换令牌或发送业务请求。'].filter(Boolean).join(' ')
    info.hidden = !info.textContent
  }
  function onDocument(doc, method, route) {
    suggestion.hidden = !doc
    suggestion.replaceChildren()
    if (!doc) return
    const found = recommendations(doc, securityFor(doc, method, route), base.value.trim(), trusted())
    suggestion.append(node('small', '', found.length ? 'OpenAPI 认证建议 · 应用后清空未保存的密钥，请核对整条流程。'
      : '文档未指定可直接匹配的认证方式，请核对接口认证。'))
    for (const item of found.slice(0, 6)) {
      suggestion.append(button('采用 ' + describe(item), () => {
        pristine = false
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
  id.addEventListener('input', sync)
  for (const el of [base, client, path, scope, username, key, mode])
    el.addEventListener('input', () => { secret.value = ''; sync() })
  load(config)
  sync()
  function read() {
    if (!choice.value) throw Error('请核对整条流程的认证要求，手动选择认证方式或已有的 DSH 凭据。')
    const p = profile()
    if (p?.kind === 'basic' && (!/^[!-~]{1,128}$/.test(p.username) || p.username.includes(':'))) throw Error('请填写不含空格和冒号的 Basic 用户名。')
    if (p?.kind === 'hmac' && !/^[\w-][\w.-]{0,127}$/.test(p.keyId)) throw Error('请填写有效的签名密钥 ID。')
    if (p?.kind === 'oauth2') {
      if (!/^[!-~]{1,256}$/.test(p.clientId)) throw Error('请填写有效的 Client ID。')
      if (!validPath(p.path) && !trusted().includes(p.path)) throw Error('请填写同源路径（如 /oauth/token）或选择已许可的独立令牌地址。')
      if (p.scope && !p.scope.split(' ').every(validScope)) throw Error('Scope 请用空格分隔，不能包含引号和反斜杠。')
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
  return { fields, read, onDocument, applyRecommendation, focus() { fields.scrollIntoView({ block: 'center' }); choice.focus({ preventScroll: true }) } }
}
