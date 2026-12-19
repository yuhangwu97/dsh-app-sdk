// Only a browser-bound CSRF value enters JavaScript. The session ID stays in an HttpOnly cookie.
let csrf = ''
export const ssoToken = () => csrf
const byId = id => document.getElementById(id)

export async function signOutSso(token, clear) {
  if (!csrf || token !== csrf) return clear()
  clear('正在退出企业应用…')
  try {
    const response = await fetch('/sso/logout', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (response.status !== 204 && response.status !== 401) throw Error()
    csrf = ''
    location.reload()
  } catch {
    clear('未能确认退出，请重试。公共设备上请同时退出企业身份平台。')
  }
}

export function mountSso(info, load) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'primary'
  button.textContent = '通过企业账号登录 →'
  const employee = !load
  const app = employee ? '?app=' + encodeURIComponent(location.pathname.split('/').at(-1)) : ''
  const lookup = employee && new URLSearchParams(location.search).get('lookup')
  const field = /^(expense|order|record|single|http|listp?f?i?)$/.test(lookup) ? '&lookup=' + lookup : ''
  button.onclick = () => location.assign('/sso/login' + app + field)
  csrf = info.csrf || ''
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
  if (!employee) {
    byId('login').hidden = true
    byId('login').before(button)
    byId('login-hint').textContent = '使用企业统一身份认证访问管理控制台。'
    document.querySelector('.login-panel small').textContent = '退出控制台后，企业身份平台可能仍处于登录状态。'
    if (csrf) {
      button.textContent = '退出当前企业账号 · ' + info.user
      button.onclick = () => signOutSso(csrf, message => { byId('login-error').textContent = message })
      return load(csrf)
    }
    return
  }

  const token = byId('token')
  token.hidden = token.disabled = true
  token.previousElementSibling.hidden = true
  token.after(button)
  const tenant = byId('tenant')
  tenant.readOnly = true
  const mismatch = csrf && tenant.value && info.tenant !== tenant.value
  if (!csrf || mismatch) {
    byId('submit').disabled = byId('input').disabled = true
    byId('notice').textContent = mismatch
      ? '当前企业与应用链接不匹配，请核对应用地址。'
      : '登录后即可使用企业已授权的应用。'
    if (!csrf) {
      tenant.placeholder = '登录后自动识别'
      return
    }
  } else {
    tenant.value = info.tenant
    byId('notice').textContent = '当前使用企业账号 ' + info.user + '，仅运行已授权的应用。'
  }
  button.textContent = '退出当前企业账号 · ' + info.user
  button.onclick = () => signOutSso(csrf, message => {
    byId('submit').disabled = true
    byId('input').value = byId('lookup-id').value = byId('request-id').value = ''
    window.dispatchEvent(new Event('studio-employee-logout'))
    byId('list-inputs').replaceChildren()
    byId('citation-list').replaceChildren()
    byId('business-status').textContent = ''
    byId('business').hidden = byId('citations').hidden = true
    byId('trace').replaceChildren()
    for (const name of ['output', 'receipt', 'review', 'status']) byId(name).textContent = ''
    byId('notice').textContent = message
  })
}
