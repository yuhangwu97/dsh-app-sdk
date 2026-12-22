import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AppFrame } from '@deepseek-ai/dsh-client-ui-layout/src/client/AppFrame.tsx'
import { SIDEBAR_AUTO_COLLAPSE, SIDEBAR_MIN, SIDEBAR_MAX } from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts'
import hero from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/HeroShell.module.css'
import { observeControlRow } from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/control-row-layout.ts'
import {
  Dialog,
  EvidenceInspector,
  FinderDialog,
  HISTORY_LIMIT,
  Icon,
  MODE_META,
  Mark,
  StarterTasks,
  TurnCard,
} from './workspace.jsx'
import './theme.css'

/* ==========================================================================
   Theme Bootstrap (Zero-flash under strict CSP: no inline script required)
   Only non-sensitive UI theme preference ('light' | 'dark') is stored.
   ========================================================================== */

const THEME_STORAGE_KEY = 'dsh-workbench-theme'
const TOKEN_PATTERN = /^[A-Za-z0-9._~+/-]{32,512}=*$/

function readStoredTheme() {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

function applyThemePreference(pref) {
  const root = document.documentElement
  if (pref === 'light' || pref === 'dark') {
    root.dataset.theme = pref
  } else {
    delete root.dataset.theme
  }
}

applyThemePreference(readStoredTheme())

function useTheme() {
  const [pref, setPref] = useState(readStoredTheme)
  const [systemDark, setSystemDark] = useState(
    () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches,
  )

  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    applyThemePreference(pref)
    try {
      if (pref === 'light' || pref === 'dark') localStorage.setItem(THEME_STORAGE_KEY, pref)
      else localStorage.removeItem(THEME_STORAGE_KEY)
    } catch {
      // Storage disabled; theme remains active for current document.
    }
  }, [pref])

  const effective = pref === 'system' ? (systemDark ? 'dark' : 'light') : pref
  const toggleTheme = useCallback(() => {
    setPref(current => {
      const currentEffective = current === 'system' ? (systemDark ? 'dark' : 'light') : current
      return currentEffective === 'dark' ? 'light' : 'dark'
    })
  }, [systemDark])

  return { pref, effective, toggleTheme }
}

/* ==========================================================================
   Gateway Health Probe (/healthz) & Client Helpers
   ========================================================================== */

function useHealthz() {
  const [status, setStatus] = useState('checking')

  const check = useCallback(async () => {
    try {
      const response = await fetch('/healthz', {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      })
      if (response.ok) {
        const data = await response.json().catch(() => null)
        setStatus(data?.status === 'ok' ? 'ok' : 'unhealthy')
      } else {
        setStatus('unhealthy')
      }
    } catch {
      setStatus('offline')
    }
  }, [])

  useEffect(() => {
    check()
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') check()
    }, 30000)
    return () => clearInterval(id)
  }, [check])

  return { status, recheck: check }
}

function describeGatewayError(status, code) {
  switch (code) {
    case 'INSUFFICIENT_EVIDENCE':
      return {
        title: '证据不足，未能生成带引用回答',
        detail: '当前授权手册中未检索到足够支撑该问题的原文段落，请换用更具体的关键词。',
      }
    case 'DENIED':
      return {
        title: '当前会话无权执行此模式',
        detail: '请在服务端启用对应能力开关（例如 DSH_LIVE_MODEL=1）后重新连接。',
      }
    case 'TENANT_BUSY':
    case 'QUOTA_EXCEEDED':
      return {
        title: '网关并发或配额已达上限',
        detail: '请稍等片刻后点击重试，或检查服务端的配额配置。',
      }
    case 'MODEL_UNAVAILABLE':
    case 'TOOL_FAILED':
    case 'MISSING_RECEIPT':
      return {
        title: '上游模型或业务工具执行失败',
        detail: `网关返回 ${code}（HTTP ${status}），请检查模型配置或工具服务日志。`,
      }
    case 'NOT_CONFIGURED':
      return {
        title: '服务端尚未配置该能力',
        detail: '请确认启动环境变量（如 DSH_LIVE_MODEL=1 与 DEEPSEEK_API_KEY）已正确设置。',
      }
    case 'TIMEOUT':
    case 'ABORTED':
      return {
        title: '请求超时或已中止',
        detail: '可尝试缩短输入或稍后重试。',
      }
    default:
      return {
        title: `请求未能完成（HTTP ${status}）`,
        detail: code ? `错误码：${code}。请检查网关状态与配置。` : '请检查本机网关配置与终端输出。',
      }
  }
}

async function fetchSession(token, signal) {
  const response = await fetch('/session', {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  if (!response.ok) {
    const err = new Error('UNAUTHORIZED')
    err.status = response.status
    throw err
  }
  const { modes = ['search'], tools = [], chapters = [], skills = [] } = await response.json()
  return { token, modes, tools, chapters, skills }
}

async function callGateway(mode, query, token, signal) {
  const body =
    mode === 'run'
      ? { input: query }
      : mode === 'ask'
        ? { query, question: query }
        : { query }

  const response = await fetch('/v1/' + mode, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
  })

  if (response.ok) {
    return { ok: true, data: await response.json() }
  }

  const payload = await response.json().catch(() => null)
  const code = payload?.error?.code || ''
  return { ok: false, status: response.status, code }
}

/* ==========================================================================
   Harness Layout Frame Wrapper
   ========================================================================== */

function Frame({ sidebar, panel, children }) {
  const [layoutInfo, setLayoutInfo] = useState({
    viewportWidth: innerWidth,
    sidebar: 264,
    rightbar: 336,
    narrowExpanded: false,
  })

  const actions = useMemo(
    () => ({
      setViewportWidth: viewportWidth =>
        setLayoutInfo(s => (s.viewportWidth === viewportWidth ? s : { ...s, viewportWidth })),
      setSidebar: width =>
        setLayoutInfo(s => ({ ...s, sidebar: Math.max(SIDEBAR_MIN, Math.min(width, SIDEBAR_MAX)) })),
      setRightbar: width =>
        setLayoutInfo(s => ({
          ...s,
          rightbar: Math.max(300, Math.min(width, Math.floor(s.viewportWidth * 0.36))),
        })),
      toggleSidebar: () =>
        setLayoutInfo(s =>
          s.viewportWidth < SIDEBAR_AUTO_COLLAPSE
            ? { ...s, narrowExpanded: !s.narrowExpanded }
            : { ...s, sidebar: s.sidebar ? 0 : 264 },
        ),
    }),
    [],
  )

  const toggle = (
    <button type="button" className="wb-icon-btn" aria-label="切换侧边栏" onClick={actions.toggleSidebar}>
      <Icon name="menu" />
    </button>
  )

  return (
    <AppFrame
      actions={actions}
      useStore={select =>
        select({ layoutInfo: { ...layoutInfo, rightbarShown: !!panel, rightbarTrack: !!panel } })
      }
      useSessions={select => select({ byId: {} })}
      usePanelInfo={select => select({ activePanelId: null })}
      useFoldedLandscape={select => select(false)}
      t={() => '企业工作台'}
      renderSlot={(slot, info) => {
        if (slot === 'sidebar') {
          return sidebar(toggle, info.collapsed && !info.drawer, () => {
            if (info.drawer) actions.toggleSidebar()
          })
        }
        if (slot === 'rightbar') return panel
        if (slot === 'main') return children
        if (slot === 'shell.leading') return toggle
        return null
      }}
    />
  )
}

/* ==========================================================================
   Hardware-Key-Grade Session Unlock Dialog
   ========================================================================== */

function LoginDialog({ onConnect, onClose }) {
  const requestRef = useRef()
  const fieldRef = useRef()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reveal, setReveal] = useState(false)
  // Store only derived validation metadata — never hold raw token in React state.
  const [tokenCheck, setTokenCheck] = useState({ length: 0, valid: false })

  useEffect(() => {
    fieldRef.current?.focus()
    return () => requestRef.current?.abort()
  }, [])

  function handleInputChange(event) {
    const trimmed = event.currentTarget.value.trim()
    setTokenCheck({ length: trimmed.length, valid: TOKEN_PATTERN.test(trimmed) })
    if (error) setError('')
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (busy) return
    const inputEl = event.currentTarget.elements.session
    const token = inputEl.value.trim()
    inputEl.value = ''
    setReveal(false)
    setTokenCheck({ length: 0, valid: false })

    if (!TOKEN_PATTERN.test(token)) {
      setError('令牌格式不符，请粘贴启动服务时设置的 DSH_SESSION_TOKEN（至少 32 位安全字符）。')
      fieldRef.current?.focus()
      return
    }

    setError('')
    setBusy(true)
    requestRef.current = new AbortController()
    try {
      const nextSession = await fetchSession(token, requestRef.current.signal)
      onConnect(nextSession)
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        setError('连接未获授权，请核对 DSH_SESSION_TOKEN 后重试。')
      } else {
        setError('无法连接本机工作台服务，请检查终端运行状态。')
      }
      fieldRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title="零信任本地会话解锁" icon="shieldCheck" close={onClose}>
      <p className="wb-dialog-desc">
        请输入启动本机宿主网关时生成的 <span className="wb-mono">DSH_SESSION_TOKEN</span>，以在内存级隔离会话中解锁企业手册与受控能力。
      </p>
      <form className="wb-field" onSubmit={handleSubmit}>
        <div className="wb-field-label-row">
          <label className="wb-field-label" htmlFor="wb-session-token">
            会话令牌 (Bearer Token)
          </label>
          {tokenCheck.length > 0 ? (
            tokenCheck.valid ? (
              <span className="wb-format-badge wb-format-badge-ok">
                <Icon name="check" />
                <span>格式有效 · {tokenCheck.length} 位</span>
              </span>
            ) : (
              <span className="wb-format-badge wb-format-badge-warn">
                <span>{tokenCheck.length < 32 ? `至少 32 位（当前 ${tokenCheck.length}）` : '含非法字符'}</span>
              </span>
            )
          ) : (
            <span className="wb-format-badge">等待输入</span>
          )}
        </div>

        <div className="wb-password-wrap">
          <input
            ref={fieldRef}
            id="wb-session-token"
            name="session"
            className="wb-input wb-input-password"
            type={reveal ? 'text' : 'password'}
            required
            autoComplete="off"
            spellCheck={false}
            maxLength={512}
            placeholder="粘贴 32 位以上随机 Bearer 令牌…"
            onChange={handleInputChange}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'wb-login-error' : 'wb-login-note'}
          />
          <button
            type="button"
            className="wb-icon-btn wb-password-toggle"
            aria-label={reveal ? '隐藏令牌' : '显示令牌'}
            onClick={() => setReveal(v => !v)}
          >
            <Icon name={reveal ? 'eyeOff' : 'eye'} />
          </button>
        </div>

        {error && (
          <div id="wb-login-error" className="wb-field-error" role="alert">
            <Icon name="alert" />
            <span>{error}</span>
          </div>
        )}

        <div id="wb-login-note" className="wb-security-note">
          <Icon name="shieldCheck" />
          <span>令牌仅驻留于当前页面内存，绝不写入本地存储或 Cookie，刷新或点击「锁定」后立即销毁。请勿输入上游模型 API 密钥。</span>
        </div>

        <footer className="wb-dialog-foot">
          <button type="button" className="wb-btn wb-btn-ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="wb-btn wb-btn-primary" disabled={busy}>
            <Icon name={busy ? 'clock' : 'unlock'} />
            <span>{busy ? '正在核验…' : '核验并解锁'}</span>
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

/* ==========================================================================
   Frosted Glass Top Status Bar
   ========================================================================== */

function TopBar({
  session,
  health,
  onRecheckHealth,
  effectiveTheme,
  onToggleTheme,
  openPanel,
  onTogglePanel,
  onOpenTools,
  onLogin,
  onDisconnect,
}) {
  const liveEnabled = Boolean(session?.modes.includes('ask') || session?.modes.includes('run'))
  const toolCount = session?.tools.length ?? 0

  const healthLabel =
    health === 'ok' ? '网关正常' : health === 'checking' ? '检测中' : '网关离线'
  const healthDot =
    health === 'ok'
      ? 'wb-dot wb-dot-green'
      : health === 'checking'
        ? 'wb-dot wb-dot-pulse-accent'
        : 'wb-dot wb-dot-red'
  const healthPillClass =
    health === 'ok' || health === 'checking'
      ? 'wb-status-pill wb-status-pill-compact-mobile'
      : 'wb-status-pill wb-status-pill-error wb-status-pill-compact-mobile'

  return (
    <header className="wb-header">
      <div className="wb-header-left">
        <div className="wb-breadcrumb">
          <span className="wb-breadcrumb-root">
            <Icon name="grid" />
            <span>工作空间</span>
          </span>
          <Icon name="next" className="wb-breadcrumb-sep" />
          <span className="wb-breadcrumb-current">智能助手</span>
        </div>

        <span className="wb-header-divider" aria-hidden="true" />

        {session ? (
          <span
            className={
              liveEnabled
                ? 'wb-status-pill wb-status-pill-live wb-hide-mobile'
                : 'wb-status-pill wb-status-pill-local wb-hide-mobile'
            }
            title={liveEnabled ? '服务端已启用在线模型（检索 / 问答 / 执行）' : '当前处于离线本地检索模式'}
          >
            <span className={liveEnabled ? 'wb-dot wb-dot-green' : 'wb-dot wb-dot-amber'} />
            <span>{liveEnabled ? '在线模型' : '本地检索'}</span>
          </span>
        ) : (
          <span className="wb-status-pill wb-hide-mobile">
            <span className="wb-dot" />
            <span>未解锁</span>
          </span>
        )}

        <button
          type="button"
          className={healthPillClass}
          onClick={onRecheckHealth}
          title={`GET /healthz 状态：${healthLabel}（点击刷新）`}
          aria-label={`服务健康状态：${healthLabel}，点击重新检测`}
        >
          <span className={healthDot} />
          <span className="wb-pill-label">{healthLabel}</span>
        </button>
      </div>

      <div className="wb-header-right">
        {toolCount > 0 && (
          <button
            type="button"
            className="wb-status-pill wb-status-pill-tools wb-hide-tablet"
            onClick={onOpenTools}
            title={`已启用 ${toolCount} 个业务工具：${session.tools.join('、')}`}
          >
            <Icon name="plug" />
            <span>{toolCount} 个工具</span>
          </button>
        )}

        <button
          type="button"
          className="wb-icon-btn"
          onClick={onToggleTheme}
          title={effectiveTheme === 'dark' ? '切换到浅色外观' : '切换到深色外观'}
          aria-label={effectiveTheme === 'dark' ? '切换到浅色外观' : '切换到深色外观'}
        >
          <Icon name={effectiveTheme === 'dark' ? 'sun' : 'moon'} />
        </button>

        {session ? (
          <button
            type="button"
            className="wb-btn wb-btn-danger-ghost wb-btn-sm wb-btn-mobile-icon"
            onClick={onDisconnect}
            title="锁定工作台并清除内存中的会话令牌与对话记录"
            aria-label="锁定并断开会话"
          >
            <Icon name="lock" />
            <span className="wb-btn-label">锁定</span>
          </button>
        ) : (
          <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={onLogin}>
            <Icon name="key" />
            <span>连接工作台</span>
          </button>
        )}

        <button
          type="button"
          className="wb-icon-btn"
          title={openPanel ? '收起手册与证据检查器' : '展开手册与证据检查器'}
          aria-label="手册与证据检查器"
          aria-expanded={openPanel}
          onClick={onTogglePanel}
        >
          <Icon name="panel" />
        </button>
      </div>
    </header>
  )
}

/* ==========================================================================
   Sidebar Navigation & Recent Conversations
   ========================================================================== */

function Sidebar({
  toggle,
  rail,
  closeDrawer,
  session,
  history,
  activeThreadId,
  onNewThread,
  onOpenThread,
  onOpenFinder,
  onOpenTab,
  onLogin,
  onDisconnect,
}) {
  const liveEnabled = Boolean(session?.modes.includes('ask') || session?.modes.includes('run'))
  const enabledCapCount = session
    ? ['search', 'ask', 'calc', 'ticket_status', 'todo_write'].filter(
        k => session.modes.includes(k) || session.tools.includes(k),
      ).length
    : 0

  return (
    <aside className={rail ? 'wb-sidebar wb-sidebar-rail' : 'wb-sidebar'}>
      <div className="wb-brand-row">
        {!rail && (
          <>
            <span className="wb-brand-badge">
              <Mark tone="mono" />
            </span>
            <span className="wb-brand-text">
              <span className="wb-brand-name">DSH Workspace</span>
              <span className="wb-brand-sub">Enterprise Workbench</span>
            </span>
          </>
        )}
        {toggle}
      </div>

      <button
        type="button"
        className="wb-btn wb-btn-primary wb-new-chat"
        aria-label="新建对话"
        title="新建对话"
        onClick={() => onNewThread(closeDrawer)}
      >
        <Icon name="add" />
        {!rail && <span>新建对话</span>}
      </button>

      <div className="wb-nav-group">
        <button
          type="button"
          className="wb-nav-item"
          title="搜索对话 (⌘K)"
          aria-label="搜索对话"
          onClick={() => {
            closeDrawer()
            onOpenFinder()
          }}
        >
          <Icon name="search" />
          {!rail && (
            <>
              <span className="wb-nav-item-label">搜索对话</span>
              <kbd className="wb-kbd">⌘K</kbd>
            </>
          )}
        </button>

        <button
          type="button"
          className="wb-nav-item"
          title="企业手册知识库"
          aria-label="企业手册知识库"
          onClick={() => {
            closeDrawer()
            onOpenTab('知识库')
          }}
        >
          <Icon name="book" />
          {!rail && (
            <>
              <span className="wb-nav-item-label">企业知识库</span>
              {session && <span className="wb-nav-count">{session.chapters.length}</span>}
            </>
          )}
        </button>

        <button
          type="button"
          className="wb-nav-item"
          title="能力与工具中心"
          aria-label="能力与工具中心"
          onClick={() => {
            closeDrawer()
            onOpenTab('工具')
          }}
        >
          <Icon name="plug" />
          {!rail && (
            <>
              <span className="wb-nav-item-label">能力与工具</span>
              {session && <span className="wb-nav-count">{enabledCapCount}</span>}
            </>
          )}
        </button>

        <button
          type="button"
          className="wb-nav-item"
          title="会话用量统计"
          aria-label="会话用量统计"
          onClick={() => {
            closeDrawer()
            onOpenTab('用量')
          }}
        >
          <Icon name="usage" />
          {!rail && <span className="wb-nav-item-label">用量统计</span>}
        </button>
      </div>

      {!rail && (
        <>
          <div className="wb-section-heading">
            <span>最近对话</span>
            {history.length > 0 && <span className="wb-num">{history.length}</span>}
          </div>

          <nav className="wb-history" aria-label="最近对话">
            {history.map(thread => {
              const first = thread.items[0]
              const dotClass =
                first?.mode === 'run'
                  ? 'wb-dot wb-dot-green'
                  : first?.mode === 'ask'
                    ? 'wb-dot wb-dot-amber'
                    : 'wb-dot'
              return (
                <button
                  type="button"
                  key={thread.id}
                  className="wb-thread-btn"
                  aria-current={thread.id === activeThreadId ? 'true' : undefined}
                  onClick={() => onOpenThread(thread.id, closeDrawer)}
                >
                  <span className={dotClass} aria-hidden="true" />
                  <span className="wb-thread-title">{first?.query}</span>
                  {thread.items.length > 1 && (
                    <span className="wb-thread-count">{thread.items.length}</span>
                  )}
                </button>
              )
            })}
            {!history.length && <p className="wb-history-empty">当前会话尚无对话记录</p>}
          </nav>

          <div className="wb-sidebar-foot">
            <a className="wb-notice-link" href="/NOTICE.txt" target="_blank" rel="noreferrer">
              <span>DeepSeek Harness · 许可声明</span>
              <Icon name="arrow" />
            </a>

            <button
              type="button"
              className="wb-operator-card"
              onClick={() => {
                closeDrawer()
                session ? onDisconnect() : onLogin()
              }}
            >
              <span
                className={
                  session ? 'wb-operator-avatar wb-operator-avatar-live' : 'wb-operator-avatar'
                }
              >
                <Icon name="user" />
              </span>
              <span className="wb-operator-meta">
                <span className="wb-operator-name">{session ? '本地操作者' : '未连接工作台'}</span>
                <span className="wb-operator-sub">
                  {session
                    ? liveEnabled
                      ? '已解锁 · 在线模型可用'
                      : '已解锁 · 仅本地检索'
                    : '点击输入会话令牌'}
                </span>
              </span>
              <Icon name={session ? 'logout' : 'next'} className="wb-operator-action" />
            </button>
          </div>
        </>
      )}
    </aside>
  )
}

/* ==========================================================================
   Floating Command Composer
   ========================================================================== */

function Composer({
  inputRef,
  rowRef,
  mode,
  session,
  draft,
  busy,
  onChangeDraft,
  onSelectMode,
  onSend,
  onAbort,
}) {
  const compositionEnd = useRef(0)

  const placeholder =
    mode === 'search'
      ? '输入关键词检索企业手册原文（如：差旅报销、远程办公、采购流程）…'
      : mode === 'ask'
        ? '输入问题，基于授权手册生成带可核验引用的回答…'
        : '输入业务任务，调用已授权工具执行并生成回执…'

  return (
    <>
      <div className="wb-composer">
        <textarea
          ref={inputRef}
          className="wb-composer-input"
          aria-label="输入检索关键词或问题"
          maxLength={4000}
          rows="2"
          placeholder={placeholder}
          value={draft}
          onChange={e => onChangeDraft(e.target.value)}
          onCompositionEnd={() => {
            compositionEnd.current = performance.now()
          }}
          onKeyDown={e => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229 &&
              performance.now() - compositionEnd.current > 20
            ) {
              e.preventDefault()
              onSend()
            }
          }}
        />

        <div className="wb-composer-controls" ref={rowRef}>
          <div className="wb-modes" role="group" aria-label="工作模式">
            {Object.entries(MODE_META).map(([key, meta]) => {
              const locked = key !== 'search' && !session?.modes.includes(key)
              return (
                <button
                  type="button"
                  key={key}
                  className="wb-mode-btn"
                  aria-pressed={key === mode}
                  title={
                    locked
                      ? `${meta.label}需在服务端设置 DSH_LIVE_MODEL=1`
                      : meta.label
                  }
                  onClick={() => onSelectMode(key)}
                >
                  <Icon name={meta.icon} className="wb-mode-icon" />
                  <span>{meta.short}</span>
                  {locked && <Icon name="lock" className="wb-mode-lock" />}
                </button>
              )
            })}
          </div>

          <div className="wb-composer-actions">
            <button
              type="button"
              className={
                busy
                  ? 'wb-btn wb-send-btn wb-send-btn-stop'
                  : 'wb-btn wb-btn-primary wb-send-btn'
              }
              aria-label={busy ? '停止等待' : '发送'}
              title={busy ? '停止当前请求' : '发送（Enter）'}
              disabled={!busy && !draft.trim()}
              onClick={() => (busy ? onAbort() : onSend())}
            >
              <Icon name={busy ? 'stop' : 'send'} />
            </button>
          </div>
        </div>
      </div>

      <div className="wb-composer-hint">
        <span className="wb-composer-hint-left">
          <Icon name={mode === 'search' ? 'shieldCheck' : 'spark'} />
          <span>
            {mode === 'search'
              ? '本地授权检索 · 不调用在线模型'
              : mode === 'ask'
                ? '知识问答 · 强制返回可核验引用（在线模型可能计费）'
                : '智能体执行 · 工具调用与回执受网关权限约束'}
          </span>
        </span>
        <span className="wb-composer-hint-right">
          <span>Enter 发送</span>
          <span>·</span>
          <span>Shift+Enter 换行</span>
          <span>·</span>
          <span>/ 聚焦</span>
          <span>·</span>
          <span>⌘K 搜索</span>
        </span>
      </div>
    </>
  )
}

/* ==========================================================================
   Root Workbench Application
   ========================================================================== */

function Workbench() {
  const { effective: effectiveTheme, toggleTheme } = useTheme()
  const { status: healthStatus, recheck: recheckHealth } = useHealthz()

  const [session, setSession] = useState(null)
  const [loginOpen, setLoginOpen] = useState(false)
  const [mode, setMode] = useState('search')
  const [modeNotice, setModeNotice] = useState('')
  const [draft, setDraft] = useState('')
  const [history, setHistory] = useState([])
  const [activeThreadId, setActiveThreadId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [wide, setWide] = useState(() => innerWidth >= 1140)
  const [openPanel, setOpenPanel] = useState(() => innerWidth >= 1140)
  const [tab, setTab] = useState('知识库')
  const [detail, setDetail] = useState(null)
  const [finderOpen, setFinderOpen] = useState(false)

  const activeRequest = useRef(null)
  const inputRef = useRef(null)
  const controlRowRef = useRef(null)
  const logRef = useRef(null)

  const currentThread = useMemo(
    () => history.find(thread => thread.id === activeThreadId) ?? null,
    [history, activeThreadId],
  )

  useEffect(() => {
    if (!controlRowRef.current) return
    return observeControlRow(controlRowRef.current)
  }, [])

  useEffect(() => {
    const mq = matchMedia('(min-width: 1140px)')
    function handleResize() {
      setWide(mq.matches)
      setOpenPanel(mq.matches)
    }
    function handleKeyDown(event) {
      if (document.querySelector('dialog[open]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setFinderOpen(true)
        return
      }
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const active = document.activeElement
        const tag = active?.tagName?.toLowerCase()
        if (tag !== 'input' && tag !== 'textarea' && !active?.isContentEditable) {
          event.preventDefault()
          inputRef.current?.focus()
        }
      }
    }
    mq.addEventListener('change', handleResize)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      mq.removeEventListener('change', handleResize)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [currentThread])

  const disconnect = useCallback(() => {
    activeRequest.current?.abort()
    activeRequest.current = null
    setBusy(false)
    setDetail(null)
    setFinderOpen(false)
    setSession(null)
    setHistory([])
    setActiveThreadId(null)
    setDraft('')
    setMode('search')
    setModeNotice('')
  }, [])

  function openThread(id, closeDrawer = () => {}) {
    setDetail(null)
    setActiveThreadId(id)
    setDraft('')
    setModeNotice('')
    closeDrawer()
    inputRef.current?.focus()
  }

  function openInspector(nextTab, nextDetail = null) {
    setTab(nextTab)
    setDetail(nextDetail)
    setOpenPanel(true)
  }

  function selectWorkMode(nextMode) {
    if (nextMode !== 'search' && !session) {
      setLoginOpen(true)
      return
    }
    if (nextMode !== 'search' && !session.modes.includes(nextMode)) {
      setModeNotice(
        `${MODE_META[nextMode].label}需要服务端开启在线模型。启动时请配置 DSH_LIVE_MODEL=1 与 DEEPSEEK_API_KEY。`,
      )
      openInspector('工具')
      return
    }
    setModeNotice('')
    setMode(nextMode)
    if (!wide) setOpenPanel(false)
    inputRef.current?.focus()
  }

  async function send(rawValue = draft, selectedMode = mode) {
    const query = rawValue.trim()
    if (!query || activeRequest.current) return
    if (!session) {
      setLoginOpen(true)
      return
    }

    setModeNotice('')
    const threadId = activeThreadId ?? crypto.randomUUID()
    const turnId = crypto.randomUUID()
    const startedAt = performance.now()
    const turn = { id: turnId, query, mode: selectedMode, time: Date.now(), startedAt }

    setHistory(previous => {
      const existing = previous.find(t => t.id === threadId)
      const updated = { id: threadId, items: [...(existing?.items ?? []), turn] }
      return [updated, ...previous.filter(t => t.id !== threadId)].slice(0, HISTORY_LIMIT)
    })
    setActiveThreadId(threadId)
    setDraft('')
    setBusy(true)

    const controller = new AbortController()
    activeRequest.current = controller

    function updateTurn(patch) {
      setHistory(previous =>
        previous.map(thread =>
          thread.id !== threadId
            ? thread
            : {
                ...thread,
                items: thread.items.map(item => (item.id === turnId ? { ...item, ...patch } : item)),
              },
        ),
      )
    }

    try {
      const outcome = await callGateway(selectedMode, query, session.token, controller.signal)
      if (activeRequest.current !== controller) return
      const elapsedMs = performance.now() - startedAt

      if (outcome.ok) {
        updateTurn({ result: outcome.data, elapsedMs })
        return
      }

      if (outcome.status === 401 || (outcome.status === 403 && outcome.code !== 'DENIED')) {
        disconnect()
        setLoginOpen(true)
        return
      }

      updateTurn({ error: describeGatewayError(outcome.status, outcome.code), elapsedMs })
    } catch {
      if (activeRequest.current !== controller) return
      const elapsedMs = performance.now() - startedAt
      updateTurn({
        elapsedMs,
        error: controller.signal.aborted
          ? { title: '已停止等待', detail: '请求已被手动中止，可点击重试重新发送。' }
          : { title: '未收到网关响应', detail: '请检查本机服务终端是否仍在运行。' },
      })
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null
        setBusy(false)
      }
    }
  }

  function chooseTopic(title) {
    setMode('search')
    setModeNotice('')
    setDraft(title)
    if (!wide) setOpenPanel(false)
    if (!session) {
      setLoginOpen(true)
    } else if (!activeRequest.current) {
      send(title, 'search')
    }
  }

  const inspectorNode = openPanel && (
    <EvidenceInspector
      key={session ? 'connected' : 'offline'}
      session={session}
      history={history}
      tab={tab}
      switchTab={nextTab => openInspector(nextTab)}
      close={() => setOpenPanel(false)}
      detail={detail}
      inspect={setDetail}
      login={() => setLoginOpen(true)}
      choose={chooseTopic}
      useMode={selectWorkMode}
    />
  )

  const heroSubtitle =
    mode === 'search'
      ? '基于本地授权范围秒级检索企业手册，点击编号证据源即可在右侧检查器高亮核对原文。'
      : mode === 'ask'
        ? '基于授权手册片段生成结构化回答，每条结论均强制附带可追溯的章节引用与版本哈希。'
        : '调用经审核的企业业务工具与插件，所有执行步骤与回执均在遥测栏中清晰呈现。'

  const activeDetailId = openPanel && tab === '知识库' ? detail?.id ?? null : null

  return (
    <Frame
      sidebar={(toggle, rail, closeDrawer) => (
        <Sidebar
          toggle={toggle}
          rail={rail}
          closeDrawer={closeDrawer}
          session={session}
          history={history}
          activeThreadId={activeThreadId}
          onNewThread={close => openThread(null, close)}
          onOpenThread={openThread}
          onOpenFinder={() => setFinderOpen(true)}
          onOpenTab={name => openInspector(name)}
          onLogin={() => setLoginOpen(true)}
          onDisconnect={disconnect}
        />
      )}
      panel={wide && inspectorNode}
    >
      <TopBar
        session={session}
        health={healthStatus}
        onRecheckHealth={recheckHealth}
        effectiveTheme={effectiveTheme}
        onToggleTheme={toggleTheme}
        openPanel={openPanel}
        onTogglePanel={() => setOpenPanel(prev => !prev)}
        onOpenTools={() => openInspector('工具')}
        onLogin={() => setLoginOpen(true)}
        onDisconnect={disconnect}
      />

      <main className={currentThread ? 'wb-main wb-main-conversation' : `${hero.root} wb-main wb-main-welcome`}>
        {currentThread && (
          <div className="wb-log" role="log" aria-live="polite" ref={logRef}>
            <div className="wb-log-inner">
              {currentThread.items.map(item => (
                <TurnCard
                  key={item.id}
                  item={item}
                  chapters={session?.chapters}
                  activeDetailId={activeDetailId}
                  inspect={resolved => openInspector('知识库', resolved)}
                  onRetry={(q, m) => send(q, m)}
                />
              ))}
            </div>
          </div>
        )}

        <div className={hero.stack}>
          {!currentThread && (
            <div className="wb-hero">
              <div className="wb-hero-pill">
                <span className={healthStatus === 'ok' ? 'wb-dot wb-dot-pulse' : 'wb-dot wb-dot-amber'} />
                <span>Zero-Trust Host Gateway</span>
                <span className="wb-hero-pill-sep">·</span>
                <span>内存级会话隔离</span>
              </div>
              <h1 className={`${hero.headline} wb-hero-title`}>企业知识检索与受控智能体</h1>
              <p className="wb-hero-sub">{heroSubtitle}</p>
            </div>
          )}

          {!session && !currentThread && (
            <div className="wb-unlock-banner">
              <div className="wb-unlock-info">
                <Icon name="shieldCheck" />
                <span>输入本地会话令牌，解锁企业手册目录、检索与引用核对。</span>
              </div>
              <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={() => setLoginOpen(true)}>
                <Icon name="key" />
                <span>输入令牌</span>
              </button>
            </div>
          )}

          {modeNotice && (
            <div className="wb-mode-callout" role="status">
              <div className="wb-mode-callout-body">
                <Icon name="lock" />
                <span>{modeNotice}</span>
              </div>
              <button
                type="button"
                className="wb-icon-btn"
                aria-label="关闭提示"
                onClick={() => setModeNotice('')}
              >
                <Icon name="close" />
              </button>
            </div>
          )}

          <Composer
            inputRef={inputRef}
            rowRef={controlRowRef}
            mode={mode}
            session={session}
            draft={draft}
            busy={busy}
            onChangeDraft={setDraft}
            onSelectMode={selectWorkMode}
            onSend={() => send()}
            onAbort={() => activeRequest.current?.abort()}
          />

          {!currentThread && (
            <StarterTasks
              key={session ? 'connected' : 'starter'}
              chapters={session?.chapters}
              choose={chooseTopic}
            />
          )}
        </div>
      </main>

      {openPanel && !wide && (
        <Dialog title="手册与证据检查器" close={() => setOpenPanel(false)} sheet>
          {inspectorNode}
        </Dialog>
      )}

      {finderOpen && (
        <FinderDialog
          history={history}
          open={id => openThread(id)}
          close={() => setFinderOpen(false)}
        />
      )}

      {loginOpen && (
        <LoginDialog
          onConnect={nextSession => {
            setSession(nextSession)
            setLoginOpen(false)
            setModeNotice('')
            inputRef.current?.focus()
          }}
          onClose={() => setLoginOpen(false)}
        />
      )}
    </Frame>
  )
}

createRoot(document.getElementById('root')).render(<Workbench />)
