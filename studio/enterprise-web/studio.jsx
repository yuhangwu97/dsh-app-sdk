import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from './workspace.jsx'

/* ==========================================================================
   Studio Console HTTP API Client (/api/info, /api/state, /api/action, /api/capabilities*)
   ========================================================================== */

const ROLE_LABELS = {
  admin: '管理员',
  reviewer: '审批员',
  auditor: '审计员',
  member: '成员',
}

const ACTION_LABELS = {
  approve: '通过审批',
  signoff: '完成前置审批',
  reject: '驳回审批',
  submit: '提交审批',
  reserve: '预占预算',
  settle: '结算费用',
  app: '更新应用配置',
  member: '更新成员权限',
  bootstrap: '初始化租户',
  pause: '暂停企业业务',
  resume: '恢复企业业务',
  capabilityPolicy: '更新能力策略',
  capabilityNotify: '发送通知测试',
  report: '导入验收报告',
  provider: '切换默认模型',
  publish: '发布应用编排',
  install: '安装应用',
}

export function formatYuan(microunits) {
  const n = Number(microunits)
  if (!Number.isFinite(n)) return '¥0.00'
  return '¥' + (n / 1_000_000).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatStamp(iso) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return String(iso)
  }
}

export async function probeStudioInfo(signal) {
  try {
    const response = await fetch('/api/info', {
      method: 'GET',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000),
    })
    if (!response.ok) return null
    const data = await response.json().catch(() => null)
    if (data && typeof data.demo === 'boolean') return { demo: data.demo }
    return null
  } catch {
    return null
  }
}

export async function fetchStudioState(token, signal) {
  const response = await fetch('/api/state', {
    method: 'GET',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const err = new Error(payload?.code || 'UNAUTHORIZED')
    err.status = response.status
    err.code = payload?.code || ''
    throw err
  }
  return await response.json()
}

export async function postStudioAction(token, tenant, payload) {
  const response = await fetch('/api/action', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(tenant ? { 'X-Console-Tenant': tenant } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    return { ok: false, status: response.status, code: data?.code || '', message: data?.message || '' }
  }
  return { ok: true, data }
}

export async function fetchStudioCapabilities(token) {
  const headers = { Authorization: 'Bearer ' + token }
  const get = path =>
    fetch(path, { method: 'GET', redirect: 'error', headers, signal: AbortSignal.timeout(12000) })
      .then(async r => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => null) }))
      .catch(() => ({ ok: false, status: 0, data: null }))

  const [caps, policy, audit, notifications] = await Promise.all([
    get('/api/capabilities'),
    get('/api/capabilities/policy'),
    get('/api/capabilities/audit?limit=50'),
    get('/api/capabilities/notifications'),
  ])
  return { caps, policy, audit, notifications }
}

export async function saveStudioPolicy(token, tenant, expectedRevision, policy) {
  const response = await fetch('/api/capabilities/policy', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'X-Console-Tenant': tenant,
    },
    body: JSON.stringify({ expectedRevision, policy }),
    signal: AbortSignal.timeout(15000),
  })
  const data = await response.json().catch(() => null)
  return { ok: response.ok, status: response.status, data }
}

export async function sendStudioTestNotify(token, tenant) {
  const response = await fetch('/api/capabilities/notifications/test', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'X-Console-Tenant': tenant,
    },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(15000),
  })
  const data = await response.json().catch(() => null)
  return { ok: response.ok, status: response.status, data }
}

/** Map Studio Console state.approvals into the unified ApprovalInboxView / ApprovalInspector item schema. */
export function mapStudioApprovals(studioState) {
  if (!studioState || !Array.isArray(studioState.approvals)) return []
  const memberName = id => studioState.members?.find(m => m.id === id)?.name || id
  const appName = id => studioState.apps?.find(a => a.id === id)?.name || id
  const role = studioState.role

  return studioState.approvals.map(a => {
    const status =
      a.status === 'pending'
        ? 'pending_approval'
        : a.status === 'approved'
          ? 'completed'
          : a.status === 'rejected'
            ? 'rejected'
            : a.status
    const reviewers = [
      ...(a.signoffs ?? []).map(s => memberName(s.user)),
      ...(a.reviewer ? [memberName(a.reviewer)] : []),
    ]
    const history = [
      ...(a.signoffs ?? []).map(s => ({
        user: memberName(s.user),
        action: 'signoff',
        at: Date.parse(s.at || '') || Date.now(),
      })),
      ...(a.reviewer
        ? [
            {
              user: memberName(a.reviewer),
              action: a.status === 'rejected' ? 'reject' : 'approve',
              at: Date.parse(a.reviewedAt || '') || Date.now(),
            },
          ]
        : []),
    ]
    const canAct = (role === 'admin' || role === 'reviewer') && a.applicant !== studioState.actor
    return {
      runId: a.id,
      tool: a.flow?.connector || a.app,
      owner: a.applicant,
      ownerName: memberName(a.applicant),
      summary: a.summary,
      amountLabel: a.flow ? `${a.flow.count} 条` : formatYuan(a.amount),
      stage: reviewers.length ? reviewers.join(' → ') : a.flow ? '两级审批' : '独立审批人',
      routeLabel: reviewers.length ? reviewers.join(' → ') : 'reviewer / admin',
      status,
      revision: `v${studioState.version}`,
      idempotencyKey: `sha256:${studioState.tenant}:${a.app}:${a.id.toLowerCase()}`,
      args: {
        tenant: studioState.tenantName || studioState.tenant,
        app: `${appName(a.app)} (${a.app})`,
        applicant: `${memberName(a.applicant)} (${a.applicant})`,
        amount: a.flow ? `${a.flow.count} 条批量写操作` : formatYuan(a.amount),
      },
      reference: a.status === 'approved' ? a.id : undefined,
      createdAt: Date.parse(a.createdAt || '') || Date.now(),
      history,
      selfOwned: !canAct && a.status === 'pending',
    }
  })
}

/* ==========================================================================
   Studio Governance View 1: Applications & Budget (应用与预算)
   ========================================================================== */

export function StudioAppsView({ studioState, busy, onToggleApp, onRefresh }) {
  const apps = studioState?.apps ?? []
  const totalBudget = apps.reduce((s, a) => s + (a.budget || 0), 0)
  const totalSpent = apps.reduce((s, a) => s + (a.spent || 0), 0)
  const totalHeld = apps.reduce((s, a) => s + (a.held || 0), 0)
  const isAdmin = studioState?.role === 'admin'

  return (
    <main className="wb-main wb-inbox-main">
      <div className="wb-inbox-shell wb-studio-shell">
        <div className="wb-inbox-head">
          <div>
            <div className="wb-inbox-kicker">
              <span className="wb-dot wb-dot-green" />
              <span>Studio Governance · {studioState?.tenantName || studioState?.tenant}</span>
            </div>
            <h1 className="wb-inbox-title">应用与预算</h1>
            <p className="wb-inbox-sub">
              统一管理租户下的企业智能体应用启停状态、已用费用与审批预占额度，预算超限自动拦截。
            </p>
          </div>
          <button type="button" className="wb-btn wb-btn-ghost wb-btn-sm" disabled={busy} onClick={onRefresh}>
            <Icon name="refresh" />
            <span>刷新</span>
          </button>
        </div>

        <div className="wb-inbox-stats">
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label"><span className="wb-dot wb-dot-pulse-accent" /><span>总预算配额</span></span>
            <strong>{formatYuan(totalBudget)}</strong>
            <span className="wb-inbox-stat-hint">共 {apps.length} 个企业应用</span>
          </div>
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label"><span className="wb-dot wb-dot-green" /><span>已结算费用</span></span>
            <strong>{formatYuan(totalSpent)}</strong>
            <span className="wb-inbox-stat-hint">已核销实际调用成本</span>
          </div>
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label"><span className="wb-dot wb-dot-amber" /><span>审批预占额度</span></span>
            <strong>{formatYuan(totalHeld)}</strong>
            <span className="wb-inbox-stat-hint">待审批 / 运行中锁定</span>
          </div>
        </div>

        <div className="wb-studio-card-grid">
          {apps.map(app => {
            const used = (app.spent || 0) + (app.held || 0)
            const ratio = app.budget > 0 ? Math.min(100, Math.round((used / app.budget) * 100)) : 0
            return (
              <div key={app.id} className="wb-studio-app-card">
                <div className="wb-inbox-card-top">
                  <div className="wb-inbox-card-badges">
                    <span className="wb-inbox-tool-chip">{app.id}</span>
                    <span className={app.enabled ? 'wb-inbox-pill wb-inbox-pill-approved' : 'wb-inbox-pill'}>
                      {app.enabled ? '已启用' : '已停用'}
                    </span>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      className="wb-btn wb-btn-ghost wb-btn-sm"
                      disabled={busy}
                      onClick={() => onToggleApp(app)}
                    >
                      <span>{app.enabled ? '停用' : '启用'}</span>
                    </button>
                  )}
                </div>

                <div className="wb-inbox-card-title">{app.name}</div>

                <div className="wb-studio-meter">
                  <div className="wb-studio-meter-labels">
                    <span>已用 {formatYuan(app.spent)} · 预占 {formatYuan(app.held)}</span>
                    <strong>{ratio}% / {formatYuan(app.budget)}</strong>
                  </div>
                  <progress className="wb-studio-progress" value={used} max={Math.max(1, app.budget)} />
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </main>
  )
}

/* ==========================================================================
   Studio Governance View 2: Operations Audit Log (操作审计)
   ========================================================================== */

export function StudioAuditView({ studioState, busy, onRefresh }) {
  const [query, setQuery] = useState('')
  const [actionFilter, setActionFilter] = useState('all')

  const memberName = useCallback(
    id => studioState?.members?.find(m => m.id === id)?.name || id,
    [studioState],
  )

  const events = useMemo(() => {
    const raw = Array.isArray(studioState?.events)
      ? [...studioState.events].sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0))
      : []
    const q = query.trim().toLowerCase()
    return raw.filter(e => {
      if (actionFilter !== 'all' && e.action !== actionFilter) return false
      if (!q) return true
      return [e.actor, memberName(e.actor), e.action, ACTION_LABELS[e.action], e.target, e.requestId]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [studioState, query, actionFilter, memberName])

  const actionTypes = useMemo(() => {
    const set = new Set((studioState?.events ?? []).map(e => e.action))
    return [...set]
  }, [studioState])

  return (
    <main className="wb-main wb-inbox-main">
      <div className="wb-inbox-shell wb-studio-shell">
        <div className="wb-inbox-head">
          <div>
            <div className="wb-inbox-kicker">
              <span className="wb-dot wb-dot-green" />
              <span>Immutable Redacted Audit · {events.length} 条记录</span>
            </div>
            <h1 className="wb-inbox-title">操作审计</h1>
            <p className="wb-inbox-sub">
              按发生时间倒序记录所有审批决策、预算预占、费用结算与策略变更，不含原始凭据与敏感正文。
            </p>
          </div>
          <button type="button" className="wb-btn wb-btn-ghost wb-btn-sm" disabled={busy} onClick={onRefresh}>
            <Icon name="refresh" />
            <span>刷新</span>
          </button>
        </div>

        <div className="wb-inbox-toolbar">
          <div className="wb-inbox-search">
            <Icon name="search" />
            <input
              type="search"
              placeholder="搜索操作人、动作、目标单号或请求 ID…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          <select
            className="wb-studio-select"
            aria-label="按动作筛选"
            value={actionFilter}
            onChange={e => setActionFilter(e.target.value)}
          >
            <option value="all">全部动作</option>
            {actionTypes.map(t => (
              <option key={t} value={t}>
                {ACTION_LABELS[t] || t}
              </option>
            ))}
          </select>
        </div>

        <div className="wb-studio-table-card">
          <table className="wb-studio-table">
            <thead>
              <tr>
                <th>操作时间</th>
                <th>操作人</th>
                <th>动作</th>
                <th>对象</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e, idx) => (
                <tr key={`${e.at}-${e.action}-${idx}`}>
                  <td className="wb-studio-mono">{formatStamp(e.at)}</td>
                  <td>
                    <strong>{memberName(e.actor)}</strong>
                    <span className="wb-studio-sub"> {e.actor}</span>
                  </td>
                  <td>
                    <span
                      className={
                        e.action === 'approve'
                          ? 'wb-inbox-pill wb-inbox-pill-approved'
                          : e.action === 'reject'
                            ? 'wb-inbox-pill wb-inbox-pill-rejected'
                            : e.action === 'submit'
                              ? 'wb-inbox-pill wb-inbox-pill-pending'
                              : 'wb-inbox-pill'
                      }
                    >
                      {ACTION_LABELS[e.action] || e.action}
                    </span>
                  </td>
                  <td>
                    <code className="wb-inbox-code">{e.target}</code>
                  </td>
                </tr>
              ))}
              {events.length === 0 && (
                <tr>
                  <td colSpan={4} className="wb-studio-empty">暂无匹配的审计记录</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  )
}

/* ==========================================================================
   Studio Governance View 3: Capabilities & Policy Editor (能力与策略)
   ========================================================================== */

export function StudioCapabilitiesView({ token, studioState }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [policyText, setPolicyText] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState(null)

  const reload = useCallback(async () => {
    if (!token) return
    setLoading(true)
    const res = await fetchStudioCapabilities(token)
    setData(res)
    if (res.policy?.ok && res.policy.data?.policy) {
      setPolicyText(JSON.stringify(res.policy.data.policy, null, 2))
    }
    setLoading(false)
  }, [token])

  useEffect(() => {
    reload()
  }, [reload])

  async function handleSavePolicy() {
    if (!token || !studioState || saving) return
    let parsed
    try {
      parsed = JSON.parse(policyText)
    } catch {
      setNotice({ error: true, text: 'JSON 格式错误，请检查括号与逗号后再保存。' })
      return
    }
    setSaving(true)
    setNotice(null)
    const res = await saveStudioPolicy(token, studioState.tenant, data?.policy?.data?.revision ?? null, parsed)
    setSaving(false)
    if (res.ok) {
      setNotice({ error: false, text: '策略已通过 CAS 原子写入保存（0600 权限）。' })
      reload()
    } else {
      setNotice({
        error: true,
        text: res.data?.code === 'REVISION_CONFLICT'
          ? '策略文件版本已变更（REVISION_CONFLICT），请刷新后核对再保存。'
          : `保存失败（${res.data?.code || res.status}）。`,
      })
    }
  }

  async function handleTestNotify() {
    if (!token || !studioState || saving) return
    setSaving(true)
    setNotice(null)
    const res = await sendStudioTestNotify(token, studioState.tenant)
    setSaving(false)
    if (res.ok) {
      setNotice({ error: false, text: '测试通知已发送并写入能力审计日志。' })
      reload()
    } else {
      setNotice({ error: true, text: `未配置通知通道或发送失败（${res.data?.code || res.status}）。` })
    }
  }

  const providers = data?.caps?.data?.providers ?? []
  const tools = data?.caps?.data?.tools ?? []
  const allowed = tools.filter(t => t.allowed).length
  const blocked = data?.caps?.data?.blocked?.length ?? 0

  return (
    <main className="wb-main wb-inbox-main">
      <div className="wb-inbox-shell wb-studio-shell">
        <div className="wb-inbox-head">
          <div>
            <div className="wb-inbox-kicker">
              <span className="wb-dot wb-dot-green" />
              <span>@yuhangwu97/dsh-app-sdk/capabilities · CAS Policy</span>
            </div>
            <h1 className="wb-inbox-title">能力与策略</h1>
            <p className="wb-inbox-sub">
              统一治理原生只读 Web、出站通知与 DSH 插件工具的 allow / deny / approval 策略边界。
            </p>
          </div>
          <div className="wb-studio-head-actions">
            <button type="button" className="wb-btn wb-btn-ghost wb-btn-sm" disabled={saving || loading} onClick={handleTestNotify}>
              <Icon name="send" />
              <span>测试通知</span>
            </button>
            <button type="button" className="wb-btn wb-btn-ghost wb-btn-sm" disabled={loading} onClick={reload}>
              <Icon name="refresh" />
              <span>刷新</span>
            </button>
          </div>
        </div>

        <div className="wb-inbox-stats">
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label"><span className="wb-dot wb-dot-pulse-accent" /><span>能力提供方</span></span>
            <strong>{providers.length}</strong>
            <span className="wb-inbox-stat-hint">Native + DSH Plugins</span>
          </div>
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label"><span className="wb-dot wb-dot-green" /><span>已授权工具</span></span>
            <strong>{allowed} / {tools.length}</strong>
            <span className="wb-inbox-stat-hint">默认 fail-closed 白名单</span>
          </div>
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label"><span className="wb-dot wb-dot-amber" /><span>拦截工具</span></span>
            <strong>{blocked}</strong>
            <span className="wb-inbox-stat-hint">未通过 schema 或审批校验</span>
          </div>
        </div>

        {notice && (
          <div className={notice.error ? 'wb-gi-feedback wb-gi-feedback-err' : 'wb-gi-feedback'} role="status">
            <Icon name={notice.error ? 'alert' : 'check'} />
            <span>{notice.text}</span>
          </div>
        )}

        <div className="wb-studio-policy-card">
          <div className="wb-gi-section-title">
            <span>dsh.capabilities.json 策略编辑器</span>
            <code className="wb-inbox-code wb-gi-rev-chip">
              rev {data?.policy?.data?.revision ? String(data.policy.data.revision).slice(0, 12) : 'empty'}
            </code>
          </div>
          <textarea
            className="wb-studio-textarea"
            rows={10}
            spellCheck={false}
            value={policyText}
            onChange={e => setPolicyText(e.target.value)}
            disabled={loading || !data?.policy?.ok}
          />
          <div className="wb-studio-policy-foot">
            <span>保存时携带 expectedRevision 乐观锁，防止并发覆盖策略文件。</span>
            <button
              type="button"
              className="wb-btn wb-btn-primary wb-btn-sm"
              disabled={saving || loading || !data?.policy?.ok}
              onClick={handleSavePolicy}
            >
              <Icon name="check" />
              <span>{saving ? '保存中…' : '保存策略'}</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  )
}

/* ==========================================================================
   Studio Governance View 4: Members & RBAC (成员与权限)
   ========================================================================== */

export function StudioMembersView({ studioState, onRefresh }) {
  const members = studioState?.members ?? []
  return (
    <main className="wb-main wb-inbox-main">
      <div className="wb-inbox-shell wb-studio-shell">
        <div className="wb-inbox-head">
          <div>
            <div className="wb-inbox-kicker">
              <span className="wb-dot wb-dot-green" />
              <span>RBAC &amp; Separation of Duties · {members.length} 位成员</span>
            </div>
            <h1 className="wb-inbox-title">成员与权限</h1>
            <p className="wb-inbox-sub">
              组织成员角色决定审批与治理边界；离职或停用成员会在请求与审批前被实时复核并拦截。
            </p>
          </div>
          <button type="button" className="wb-btn wb-btn-ghost wb-btn-sm" onClick={onRefresh}>
            <Icon name="refresh" />
            <span>刷新</span>
          </button>
        </div>

        <div className="wb-studio-table-card">
          <table className="wb-studio-table">
            <thead>
              <tr>
                <th>成员</th>
                <th>部门</th>
                <th>角色</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {members.map(m => (
                <tr key={m.id}>
                  <td>
                    <strong>{m.name}</strong>
                    <span className="wb-studio-sub"> {m.id}</span>
                  </td>
                  <td>{m.department}</td>
                  <td><span className="wb-inbox-tool-chip">{ROLE_LABELS[m.role] || m.role}</span></td>
                  <td>
                    <span className={m.active ? 'wb-inbox-pill wb-inbox-pill-approved' : 'wb-inbox-pill wb-inbox-pill-rejected'}>
                      {m.active ? '正常' : '已停用'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  )
}
