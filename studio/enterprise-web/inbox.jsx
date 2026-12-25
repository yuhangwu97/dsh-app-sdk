import { useMemo, useState } from 'react'
import { Icon } from './workspace.jsx'

/* ==========================================================================
   /v1/inbox Client Helper (standard DSH App SDK Approval Inbox contract)
   ========================================================================== */

export async function callInbox(body, token, signal) {
  const response = await fetch('/v1/inbox', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  })
  if (response.ok) {
    return { ok: true, data: await response.json() }
  }
  const payload = await response.json().catch(() => null)
  return {
    ok: false,
    status: response.status,
    code: payload?.error?.code || '',
    message: payload?.error?.message || '',
  }
}

const STATUS_META = {
  pending_approval: { label: '待审批', cls: 'wb-inbox-pill wb-inbox-pill-pending' },
  running: { label: '待核对回执', cls: 'wb-inbox-pill wb-inbox-pill-running' },
  completed: { label: '已通过 · 已出回执', cls: 'wb-inbox-pill wb-inbox-pill-approved' },
  rejected: { label: '已驳回', cls: 'wb-inbox-pill wb-inbox-pill-rejected' },
}

function statusMeta(status) {
  return STATUS_META[status] ?? { label: status || '未知状态', cls: 'wb-inbox-pill' }
}

function formatTime(ms) {
  if (!Number.isFinite(ms)) return ''
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

/* ==========================================================================
   Center Column: Write-Guardrail Approval Inbox
   ========================================================================== */

export function ApprovalInboxView({
  session,
  items,
  loading,
  error,
  filter,
  onChangeFilter,
  selectedId,
  onSelect,
  onRefresh,
  onLogin,
}) {
  const [query, setQuery] = useState('')

  const counts = useMemo(() => {
    const pending = items.filter(i => i.status === 'pending_approval' || i.status === 'running').length
    const completed = items.filter(i => i.status === 'completed').length
    const rejected = items.filter(i => i.status === 'rejected').length
    return { all: items.length, pending, completed, rejected }
  }, [items])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter(item => {
      if (filter === 'pending' && item.status !== 'pending_approval' && item.status !== 'running') return false
      if (filter === 'completed' && item.status !== 'completed') return false
      if (filter === 'rejected' && item.status !== 'rejected') return false
      if (!q) return true
      return [item.runId, item.tool, item.summary, item.message, item.owner, item.ownerName, item.reference, item.stage]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [items, filter, query])

  if (!session) {
    return (
      <main className="wb-main wb-inbox-main">
        <div className="wb-inbox-shell">
          <div className="wb-inbox-empty-card">
            <span className="wb-inbox-empty-icon">
              <Icon name="shieldCheck" />
            </span>
            <h2>审批收件箱 · Write-Guardrail Inbox</h2>
            <p>输入本地会话令牌以查看受控写操作审批队列、校验双人复核（SoD）与回执对账状态。</p>
            <button type="button" className="wb-btn wb-btn-primary" onClick={onLogin}>
              <Icon name="key" />
              <span>连接工作台</span>
            </button>
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className="wb-main wb-inbox-main">
      <div className="wb-inbox-shell">
        <div className="wb-inbox-head">
          <div>
            <div className="wb-inbox-kicker">
              <span className="wb-dot wb-dot-green" />
              <span>Write-Guardrail Inbox · CAS Checkpoint</span>
            </div>
            <h1 className="wb-inbox-title">审批收件箱</h1>
            <p className="wb-inbox-sub">
              Agent 发起的高风险写操作会在此挂起；经独立审批人确认后按幂等键执行一次，断线只查回执不盲目重试。
            </p>
          </div>
          <button
            type="button"
            className="wb-btn wb-btn-ghost wb-btn-sm"
            disabled={loading}
            onClick={onRefresh}
            title="刷新审批收件箱"
          >
            <Icon name="refresh" />
            <span>{loading ? '刷新中…' : '刷新'}</span>
          </button>
        </div>

        <div className="wb-inbox-stats">
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label">
              <span className="wb-dot wb-dot-amber" />
              <span>待审批写操作</span>
            </span>
            <strong>{counts.pending}</strong>
            <span className="wb-inbox-stat-hint">挂起检查点 · 未写入</span>
          </div>
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label">
              <span className="wb-dot wb-dot-green" />
              <span>已通过 · 已回执</span>
            </span>
            <strong>{counts.completed}</strong>
            <span className="wb-inbox-stat-hint">仅写一次 · 审计归档</span>
          </div>
          <div className="wb-inbox-stat">
            <span className="wb-inbox-stat-label">
              <span className="wb-dot wb-dot-pulse-accent" />
              <span>双人复核 (SoD)</span>
            </span>
            <strong>强制开启</strong>
            <span className="wb-inbox-stat-hint">申请人不可自审自批</span>
          </div>
        </div>

        <div className="wb-inbox-toolbar">
          <div className="wb-inbox-tabs" role="tablist" aria-label="按审批状态筛选">
            {[
              ['all', `全部 ${counts.all}`],
              ['pending', `待审批 ${counts.pending}`],
              ['completed', `已通过 ${counts.completed}`],
              ['rejected', `已驳回 ${counts.rejected}`],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={filter === key ? 'wb-inbox-tab wb-inbox-tab-active' : 'wb-inbox-tab'}
                onClick={() => onChangeFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="wb-inbox-search">
            <Icon name="search" />
            <input
              type="search"
              placeholder="筛选工具名、单号、申请人或摘要…"
              aria-label="筛选审批项"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div className="wb-mode-callout" role="alert">
            <div className="wb-mode-callout-body">
              <Icon name="alert" />
              <span>{error}</span>
            </div>
          </div>
        )}

        <div className="wb-inbox-list" role="listbox" aria-label="审批写操作列表">
          {filtered.map(item => {
            const meta = statusMeta(item.status)
            const active = item.runId === selectedId
            return (
              <button
                key={item.runId}
                type="button"
                role="option"
                aria-selected={active}
                className={active ? 'wb-inbox-card wb-inbox-card-active' : 'wb-inbox-card'}
                onClick={() => onSelect(item.runId)}
              >
                <div className="wb-inbox-card-top">
                  <div className="wb-inbox-card-badges">
                    <span className="wb-inbox-tool-chip">{item.tool}</span>
                    <span className={meta.cls}>{meta.label}</span>
                  </div>
                  <span className="wb-inbox-amount">{item.amountLabel || item.reference || ''}</span>
                </div>

                <div className="wb-inbox-card-title">{item.summary || item.message}</div>

                <div className="wb-inbox-card-meta">
                  <span>
                    <code className="wb-inbox-code">{item.runId}</code>
                    {' · '}
                    {item.ownerName || item.owner}
                    {item.reference ? ` · 回执 ${item.reference}` : item.stage ? ` · 节点 ${item.stage}` : ''}
                  </span>
                  <span>{formatTime(item.createdAt)}</span>
                </div>
              </button>
            )
          })}

          {!loading && filtered.length === 0 && (
            <div className="wb-inbox-empty-inline">
              <Icon name="check" />
              <span>当前筛选条件下没有审批记录</span>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}

/* ==========================================================================
   Right Column (AppFrame Inspector Slot): Write-Guardrail Inspector
   ========================================================================== */

export function ApprovalInspector({ item, busy, feedback, onDecision, close }) {
  const [comment, setComment] = useState('')

  if (!item) {
    return (
      <aside className="wb-inspector" aria-label="写操作护栏检查器">
        <div className="wb-inspector-head">
          <div className="wb-inspector-title">
            <Icon name="shieldCheck" />
            <span>写操作护栏检查器</span>
          </div>
          <button type="button" className="wb-icon-btn" aria-label="关闭检查器" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <div className="wb-inspector-body">
          <p className="wb-history-empty">从左侧队列选择一笔写操作，查看鉴权、SoD 双人复核、幂等键与回执详情。</p>
        </div>
      </aside>
    )
  }

  const meta = statusMeta(item.status)
  const isPending = item.status === 'pending_approval'
  const isRunning = item.status === 'running'
  const isCompleted = item.status === 'completed'
  const isRejected = item.status === 'rejected'
  const step2 = isPending ? 'active' : isCompleted ? 'done' : isRejected ? 'blocked' : 'done'
  const step3 = isCompleted ? 'done' : isRunning ? 'active' : isRejected ? 'blocked' : ''

  async function submit(decision) {
    const trimmed = comment.trim()
    const res = await onDecision(item, decision, trimmed || undefined)
    if (res === true || res?.ok) setComment('')
  }

  return (
    <aside className="wb-inspector" aria-label="写操作护栏检查器">
      <div className="wb-inspector-head">
        <div className="wb-inspector-title">
          <Icon name="shieldCheck" />
          <span>写操作护栏检查器</span>
        </div>
        <button type="button" className="wb-icon-btn" aria-label="关闭检查器" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div className="wb-inspector-body wb-gi-body">
        <div className="wb-gi-card wb-gi-hero">
          <div className="wb-gi-hero-top">
            <span className="wb-inbox-tool-chip">{item.tool}</span>
            <span className={meta.cls}>{meta.label}</span>
          </div>
          <h3 className="wb-gi-title">{item.summary || item.message}</h3>
          <div className="wb-gi-sub">
            <span>发起人：{item.ownerName || item.owner}</span>
            {item.amountLabel && <strong>{item.amountLabel}</strong>}
          </div>
        </div>

        <div className="wb-gi-checks">
          <div className="wb-gi-check wb-gi-check-ok">
            <Icon name="check" />
            <div>
              <strong>authorize 鉴权通过</strong>
              <span>{item.ownerName || item.owner} · 租户权限已复核</span>
            </div>
          </div>
          <div className={item.selfOwned ? 'wb-gi-check wb-gi-check-warn' : 'wb-gi-check wb-gi-check-ok'}>
            <Icon name={item.selfOwned ? 'alert' : 'shieldCheck'} />
            <div>
              <strong>{item.selfOwned ? 'SoD 拦截：本人申请' : 'SoD 双人复核通过'}</strong>
              <span>{item.selfOwned ? '发起人不可审批自己的写请求' : '审批人与发起人账号相互独立'}</span>
            </div>
          </div>
          <div className="wb-gi-check wb-gi-check-ok">
            <Icon name="hash" />
            <div>
              <strong>幂等键与 CAS 已锁定</strong>
              <code>{item.idempotencyKey || `sha256:${item.tool}:${item.runId}`}</code>
            </div>
          </div>
        </div>

        <div className="wb-gi-section">
          <div className="wb-gi-section-title">审批与回执链路</div>
          <div className="wb-gi-steps">
            <div className="wb-gi-step wb-gi-step-done">
              <span className="wb-gi-step-k">1 · 已挂起</span>
              <strong>保存检查点</strong>
              <span>{item.ownerName || item.owner}</span>
            </div>
            <div className={`wb-gi-step wb-gi-step-${step2}`}>
              <span className="wb-gi-step-k">
                {isPending ? '2 · 待审批' : isCompleted ? '2 · 已通过' : isRejected ? '2 · 已驳回' : '2 · 已批准'}
              </span>
              <strong>人工复核</strong>
              <span>{item.routeLabel || item.stage || '独立审批人'}</span>
            </div>
            <div className={`wb-gi-step${step3 ? ` wb-gi-step-${step3}` : ''}`}>
              <span className="wb-gi-step-k">
                {isCompleted ? '3 · 已出回执' : isRunning ? '3 · 对账中' : isRejected ? '3 · 零写入' : '3 · 待执行'}
              </span>
              <strong>幂等写入</strong>
              <span>{item.reference ? `回执 ${item.reference}` : isRejected ? '已安全拦截' : '仅执行一次'}</span>
            </div>
          </div>
        </div>

        <div className="wb-gi-section">
          <div className="wb-gi-section-title">
            <span>工具调用参数与护栏契约</span>
            <code className="wb-inbox-code wb-gi-rev-chip">{String(item.revision || 'v1')}</code>
          </div>
          <div className="wb-gi-kv">
            <div><span>runId</span><code>{item.runId}</code></div>
            <div><span>tool</span><code>{item.tool}</code></div>
            {item.args &&
              Object.entries(item.args).map(([k, v]) => (
                <div key={k}>
                  <span>{k}</span>
                  <code>{typeof v === 'string' ? v : JSON.stringify(v)}</code>
                </div>
              ))}
            <div><span>reconcile</span><code>receipt-only (no blind retry)</code></div>
            {item.reference && (
              <div><span>receipt</span><code className="wb-gi-receipt-code">{item.reference}</code></div>
            )}
          </div>
        </div>

        {Array.isArray(item.history) && item.history.length > 0 && (
          <div className="wb-gi-section">
            <div className="wb-gi-section-title">审批审计轨迹</div>
            <div className="wb-gi-history">
              {item.history.map((entry, idx) => (
                <div key={idx} className="wb-gi-history-row">
                  <span className="wb-dot wb-dot-green" />
                  <div>
                    <strong>
                      {entry.user} · {entry.action === 'approve' ? '通过审批' : entry.action === 'reject' ? '驳回申请' : entry.action}
                    </strong>
                    {entry.comment && <span>{entry.comment}</span>}
                  </div>
                  <time>{formatTime(entry.at)}</time>
                </div>
              ))}
            </div>
          </div>
        )}

        {feedback && (
          <div className={feedback.error ? 'wb-gi-feedback wb-gi-feedback-err' : 'wb-gi-feedback'} role="status">
            <Icon name={feedback.error ? 'alert' : 'check'} />
            <span>{feedback.text}</span>
          </div>
        )}

        {(isPending || isRunning) && !item.selfOwned && (
          <div className="wb-gi-actions">
            {isPending && (
              <input
                type="text"
                className="wb-gi-comment"
                maxLength={200}
                placeholder="审批意见（选填，将写入脱敏审计轨迹）"
                aria-label="审批意见"
                value={comment}
                onChange={e => setComment(e.target.value)}
                disabled={busy}
              />
            )}
            <div className="wb-gi-btn-row">
              {isPending && (
                <>
                  <button
                    type="button"
                    className="wb-btn wb-btn-danger-ghost"
                    disabled={busy}
                    onClick={() => submit('reject')}
                  >
                    <span>驳回申请</span>
                  </button>
                  <button
                    type="button"
                    className="wb-btn wb-btn-primary"
                    disabled={busy}
                    onClick={() => submit('approve')}
                  >
                    <Icon name="check" />
                    <span>{busy ? '提交中…' : '通过审批'}</span>
                  </button>
                </>
              )}
              {isRunning && (
                <button
                  type="button"
                  className="wb-btn wb-btn-primary"
                  disabled={busy}
                  onClick={() => submit('reconcile')}
                >
                  <Icon name="refresh" />
                  <span>{busy ? '核对中…' : '按原单核对回执'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {isCompleted && (
          <div className="wb-gi-receipt-banner">
            <Icon name="shieldCheck" />
            <span>已完成审批并写入一次 · 回执 {item.reference || item.runId}</span>
          </div>
        )}

        {isRejected && (
          <div className="wb-gi-rejected-banner">
            <Icon name="lock" />
            <span>已驳回该写操作请求 · 下游业务系统零写入</span>
          </div>
        )}
      </div>

      <div className="wb-inspector-foot">
        <Icon name="shield" />
        <span>审批决策附带 CAS expectedRevision，防并发重放</span>
      </div>
    </aside>
  )
}

/* ==========================================================================
   Chat-Driven Inline Approval Form Card (rendered inside TurnCard)
   ========================================================================== */

const INLINE_FORM_CONFIG = {
  purchase: {
    title: '采购审批表单',
    icon: 'wallet',
    fields: [
      { key: 'item', label: '采购物料', type: 'text' },
      { key: 'quantity', label: '采购数量', type: 'number', step: '1', min: '1' },
      { key: 'amountYuan', label: '预算金额 (¥)', type: 'number', step: '1', min: '1' },
      { key: 'costCenter', label: '成本中心 / 部门', type: 'text' },
      { key: 'quoteId', label: '供应商报价单号', type: 'text', placeholder: '选填（如 Q-2026-88）' },
      { key: 'reason', label: '采购事由', type: 'text', full: true, placeholder: '补充用途或紧急程度…' },
    ],
  },
  refund: {
    title: '售后退款审批表单',
    icon: 'wallet',
    fields: [
      { key: 'orderId', label: '退款订单号', type: 'text' },
      { key: 'amountYuan', label: '退款金额 (¥)', type: 'number', step: '0.01', min: '0.01' },
      { key: 'reason', label: '退款原因', type: 'text', full: true },
    ],
  },
  transfer: {
    title: '跨仓调拨审批表单',
    icon: 'layers',
    fields: [
      { key: 'sku', label: '物料 SKU', type: 'text' },
      { key: 'quantity', label: '调拨数量', type: 'number', step: '1', min: '1' },
      { key: 'fromWarehouse', label: '调出仓库', type: 'text' },
      { key: 'toWarehouse', label: '调入仓库', type: 'text' },
      { key: 'reason', label: '调拨事由', type: 'text', full: true, placeholder: '选填…' },
    ],
  },
}

function inferFormType(item) {
  if (item?.formType && INLINE_FORM_CONFIG[item.formType]) return item.formType
  if (item?.tool === 'request_purchase' || item?.tool === 'requestPurchase') return 'purchase'
  if (item?.tool === 'request_refund' || item?.tool === 'refundOrder') return 'refund'
  if (item?.tool === 'transfer_stock' || item?.tool === 'transferStock') return 'transfer'
  return 'purchase'
}

export function InlineApprovalFormCard({ item, busy, onDecision, onOpenInbox }) {
  const formType = inferFormType(item)
  const config = INLINE_FORM_CONFIG[formType]
  const [draftArgs, setDraftArgs] = useState(() => ({ ...(item?.args || {}) }))
  const [comment, setComment] = useState('')
  const [localError, setLocalError] = useState('')

  const meta = statusMeta(item.status)
  const isPending = item.status === 'pending_approval'
  const isCompleted = item.status === 'completed'
  const isRejected = item.status === 'rejected'

  const editedCount = useMemo(() => {
    if (!item?.args) return 0
    return config.fields.filter(f => String(draftArgs[f.key] ?? '') !== String(item.args[f.key] ?? '')).length
  }, [config.fields, draftArgs, item])

  function updateField(key, rawValue, type) {
    setLocalError('')
    setDraftArgs(prev => ({
      ...prev,
      [key]: type === 'number' ? (rawValue === '' ? '' : Number(rawValue)) : rawValue,
    }))
  }

  async function handleSubmit(decision) {
    setLocalError('')
    const editedPayload = decision === 'approve' && editedCount > 0 ? draftArgs : undefined
    const res = await onDecision(item, decision, comment.trim() || undefined, editedPayload)
    if (res === true || res?.ok) {
      setComment('')
    } else if (res?.message) {
      setLocalError(res.message)
    }
  }

  const latestAudit = Array.isArray(item.history) && item.history.length > 0 ? item.history[item.history.length - 1] : null

  return (
    <section
      className={
        isCompleted
          ? 'wb-inline-form wb-inline-form-approved'
          : isRejected
            ? 'wb-inline-form wb-inline-form-rejected'
            : 'wb-inline-form'
      }
      aria-label={config.title}
    >
      <div className="wb-inline-form-head">
        <div className="wb-inline-form-title-group">
          <span className="wb-inline-form-icon">
            <Icon name={config.icon} />
          </span>
          <div>
            <div className="wb-inline-form-title-row">
              <strong className="wb-inline-form-title">{config.title}</strong>
              <code className="wb-inbox-code">{item.runId}</code>
              <span className="wb-inbox-tool-chip">{item.tool}</span>
            </div>
            <div className="wb-inline-form-sub">{item.summary}</div>
          </div>
        </div>
        <div className="wb-inline-form-right">
          {item.amountLabel && <strong className="wb-inline-form-amount">{item.amountLabel}</strong>}
          <span className={meta.cls}>{meta.label}</span>
        </div>
      </div>

      <div className="wb-inline-form-guards">
        <span className="wb-inline-guard">
          <Icon name={isRejected ? 'lock' : 'shieldCheck'} />
          <span>
            {isCompleted
              ? '已按幂等键写入 · 审计归档'
              : isRejected
                ? '已安全拦截 · 下游零写入'
                : '写操作已挂起 · 未落库'}
          </span>
        </span>
        <span className="wb-inline-guard">
          <Icon name="check" />
          <span>审批链路：{item.routeLabel || item.stage || '独立审批人'}</span>
        </span>
        <span className="wb-inline-guard">
          <Icon name="hash" />
          <span className="wb-mono">{String(item.idempotencyKey || item.runId).slice(0, 26)}</span>
        </span>
      </div>

      <div className="wb-inline-form-grid">
        {config.fields.map(field => {
          const liveValue = isPending ? draftArgs[field.key] : item.args?.[field.key]
          const displayValue = liveValue === undefined || liveValue === null ? '' : String(liveValue)
          return (
            <label
              key={field.key}
              className={field.full ? 'wb-inline-field wb-inline-field-full' : 'wb-inline-field'}
            >
              <span className="wb-inline-field-label">{field.label}</span>
              {isPending ? (
                <input
                  type={field.type === 'number' ? 'number' : 'text'}
                  className="wb-inline-input"
                  step={field.step}
                  min={field.min}
                  placeholder={field.placeholder || ''}
                  value={displayValue}
                  disabled={busy}
                  onChange={e => updateField(field.key, e.target.value, field.type)}
                />
              ) : (
                <div className="wb-inline-readonly">{displayValue || '—'}</div>
              )}
            </label>
          )
        })}
      </div>

      {isPending && (
        <div className="wb-inline-form-footer">
          <div className="wb-inline-comment-row">
            <input
              type="text"
              className="wb-inline-input wb-inline-comment-input"
              maxLength={200}
              placeholder="填写审批意见（选填，将写入脱敏审计轨迹）"
              aria-label="审批意见"
              value={comment}
              disabled={busy}
              onChange={e => setComment(e.target.value)}
            />
            {editedCount > 0 && (
              <span className="wb-inline-dirty-badge">已修订 {editedCount} 项字段</span>
            )}
          </div>

          {localError && (
            <div className="wb-gi-feedback wb-gi-feedback-err" role="alert">
              <Icon name="alert" />
              <span>{localError}</span>
            </div>
          )}

          <div className="wb-inline-form-actions">
            <button
              type="button"
              className="wb-btn wb-btn-ghost wb-btn-sm"
              onClick={() => onOpenInbox(item.runId)}
            >
              <Icon name="shieldCheck" />
              <span>在审批收件箱查看</span>
            </button>
            <div className="wb-inline-form-cta">
              <button
                type="button"
                className="wb-btn wb-btn-danger-ghost wb-btn-sm"
                disabled={busy}
                onClick={() => handleSubmit('reject')}
              >
                <span>驳回申请</span>
              </button>
              <button
                type="button"
                className="wb-btn wb-btn-primary wb-btn-sm"
                disabled={busy}
                onClick={() => handleSubmit('approve')}
              >
                <Icon name="check" />
                <span>{busy ? '提交中…' : '通过审批并执行'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {isCompleted && (
        <div className="wb-inline-form-outcome">
          <div className="wb-gi-receipt-banner">
            <Icon name="shieldCheck" />
            <span>
              审批已通过 · 按幂等键执行一次 · 回执 {item.reference || item.runId}
              {latestAudit?.comment ? `（${latestAudit.comment}）` : ''}
            </span>
          </div>
          <button
            type="button"
            className="wb-btn wb-btn-ghost wb-btn-sm"
            onClick={() => onOpenInbox(item.runId)}
          >
            <span>查看收件箱审计</span>
            <Icon name="next" />
          </button>
        </div>
      )}

      {isRejected && (
        <div className="wb-inline-form-outcome">
          <div className="wb-gi-rejected-banner">
            <Icon name="lock" />
            <span>
              已驳回该写操作申请 · 下游系统零写入
              {latestAudit?.comment ? `（${latestAudit.comment}）` : ''}
            </span>
          </div>
          <button
            type="button"
            className="wb-btn wb-btn-ghost wb-btn-sm"
            onClick={() => onOpenInbox(item.runId)}
          >
            <span>查看收件箱记录</span>
            <Icon name="next" />
          </button>
        </div>
      )}
    </section>
  )
}
