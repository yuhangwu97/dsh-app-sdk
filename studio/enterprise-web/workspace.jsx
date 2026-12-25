import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { formatMessageClock } from './message-clock.ts'

export const HISTORY_LIMIT = 30

const ICONS = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  layers: 'M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 6v6l4 2',
  usage: 'M3 3v18h18M8 16v-5m5 5V5m5 11V8',
  list: 'M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9',
  panel: 'M3 4h18v16H3zM15 4v16',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 7.5-2',
  close: 'M6 6l12 12M18 6 6 18',
  next: 'M9 6l6 6-6 6',
  arrow: 'M7 17 17 7M8 7h9v9',
  back: 'M19 12H5m6-7-6 7 6 7',
  refresh: 'M3 12a9 9 0 0 1 15-6.7L21 8m0-5v5h-5M21 12a9 9 0 0 1-15 6.7L3 16m0 5v-5h5',
  spark: 'M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3ZM19 3v4M17 5h4',
  ticket: 'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4zM14 6v3m0 6v3',
  calc: 'M5 2h14v20H5zM8 6h8M8 11h1m3 0h1m3 0h1M8 15h1m3 0h1m3 0h1M8 19h1m3 0h4',
  calendar: 'M3 6h18v15H3zM3 10h18M8 3v4m8-4v4',
  wallet: 'M3 7h18v13H3zM5 7l10-3v3m6 5h-6v4h6',
  screen: 'M3 4h18v12H3zM12 16v4m-5 0h10',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0',
  logout: 'M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4m5-4 4-4-4-4m4 4H9',
  plug: 'M9 3v5m6-5v5M5 8h14v2a7 7 0 0 1-14 0zM12 17v4',
  key: 'M15 9a5 5 0 1 0-4.9 6L4 21h4v-3h3v-3l1.3-1.3A5 5 0 0 0 15 9Z',
  menu: 'M3 5h18v14H3zM9 5v14',
  add: 'M12 5v14M5 12h14',
  send: 'M12 19V5m-6 6 6-6 6 6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4.2-4.2',
  book: 'M12 6C9.5 4.5 6 4 3 5v14c3-1 6.5-.5 9 1 2.5-1.5 6-2 9-1V5c-3-1-6.5-.5-9 1v14',
  chat: 'M21 12a8 8 0 0 1-8 8H6l-3 2 1-4a8 8 0 1 1 17-6Z',
  stop: 'M6 6h12v12H6z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4',
  moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z',
  copy: 'M9 9h10v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  check: 'M5 13l4 4L19 7',
  shield: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3Z',
  shieldCheck: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3ZM9 12l2 2 4-4',
  terminal: 'M4 17l6-5-6-5m8 11h8',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Zm10-2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  eyeOff: 'M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.4 3.4M9.4 5.3A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.3 4.2M6.1 6.1C3.6 7.8 2 12 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1',
  alert: 'M12 9v4m0 4h.01M10.3 4.2 2.4 18a1.8 1.8 0 0 0 1.6 2.7h16a1.8 1.8 0 0 0 1.6-2.7L13.7 4.2a1.8 1.8 0 0 0-3.4 0Z',
  hash: 'M9 4 7 20m10-16-2 16M4 9h16M3 15h16',
}

export function Icon({ name, className = '' }) {
  return (
    <svg
      className={className || undefined}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name] ?? ICONS.file} />
    </svg>
  )
}

/**
 * Bespoke geometric SVG brand emblem (100% inline SVG + linearGradient, CSP-safe).
 */
export function Mark({ className = '', tone = 'gradient' }) {
  const uid = useId()
  const primaryGrad = `dsh-p-${uid}`
  const prismGrad = `dsh-a-${uid}`
  const isMono = tone === 'mono'

  return (
    <svg className={className ? `wb-mark ${className}` : 'wb-mark'} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      {!isMono && (
        <defs>
          <linearGradient id={primaryGrad} x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3b82f6" />
            <stop offset="55%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#10b981" />
          </linearGradient>
          <linearGradient id={prismGrad} x1="6" y1="16" x2="22" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#93c5fd" />
            <stop offset="100%" stopColor="#34d399" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M8 8h14.5c9.665 0 17.5 7.163 17.5 16s-7.835 16-17.5 16H8l7.5-8.2h7c4.97 0 9-3.492 9-7.8s-4.03-7.8-9-7.8h-7L8 8Z"
        fill={isMono ? 'currentColor' : `url(#${primaryGrad})`}
      />
      <path
        d="M8 17.2 19.8 24 8 30.8V17.2Z"
        fill={isMono ? 'currentColor' : `url(#${prismGrad})`}
        opacity={isMono ? 0.72 : 0.95}
      />
    </svg>
  )
}

export const MODE_META = {
  search: { short: '知识检索', label: '知识检索', icon: 'search', tagClass: '' },
  ask: { short: '知识问答', label: '知识问答', icon: 'book', tagClass: 'wb-mode-tag-ask' },
  run: { short: '智能体', label: '智能体执行', icon: 'spark', tagClass: 'wb-mode-tag-run' },
}

export function shortRevision(revision) {
  if (!revision || typeof revision !== 'string') return ''
  return revision.length > 8 ? revision.slice(0, 8) : revision
}

export function formatLatency(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
}

export function parsePassageText(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { heading: '', subtitle: '', body: '' }
  const firstBreak = text.indexOf('\n')
  if (firstBreak < 0) return { heading: '', subtitle: '', body: text }
  const firstLine = text.slice(0, firstBreak).replace(/^#+\s*/, '').trim()
  const body = text.slice(firstBreak + 1).trim()
  const dotIndex = firstLine.indexOf('·')
  if (dotIndex > 0) {
    return {
      heading: firstLine.slice(0, dotIndex).trim(),
      subtitle: firstLine.slice(dotIndex + 1).trim(),
      body: body || text,
    }
  }
  return { heading: firstLine, subtitle: '', body: body || text }
}

/**
 * Resolve any citation (`handbook#pN` from `/v1/search` or `/v1/ask`) back to
 * the matching chapter in `session.chapters` so the Evidence Inspector always
 * displays highlighted chapter text rather than a dead-end placeholder.
 */
export function resolveCitationChapter(hit, chapters = []) {
  if (!hit) return null
  const list = Array.isArray(chapters) ? chapters : []
  let matched = null
  let paragraphIndex = null

  if (typeof hit.id === 'string') {
    const match = /#p(\d+)$/i.exec(hit.id)
    if (match) {
      paragraphIndex = Number(match[1])
      if (paragraphIndex >= 1 && paragraphIndex <= list.length) {
        matched = list[paragraphIndex - 1]
      }
    }
  }

  const parsed = parsePassageText(hit.text)
  if (!matched && parsed.heading) {
    const key = parsed.heading.toLowerCase()
    matched = list.find(c => c.title.toLowerCase() === key || c.title.toLowerCase().includes(key)) ?? null
    if (matched) paragraphIndex = list.indexOf(matched) + 1
  }

  return {
    id: hit.id || (paragraphIndex ? `handbook#p${paragraphIndex}` : ''),
    revision: hit.revision || '',
    title: matched?.title || parsed.heading || hit.title || hit.id || '引用段落',
    subtitle: parsed.subtitle || '',
    text: matched?.text || parsed.body || hit.text || '',
    paragraphIndex,
    fromCitation: Boolean(hit.id || hit.revision),
  }
}

export function CopyButton({ text, label = '复制', copiedLabel = '已复制', className = '' }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef()

  useEffect(() => () => clearTimeout(timer.current), [])

  async function handleCopy() {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      className={`wb-btn wb-btn-ghost wb-btn-sm ${copied ? 'wb-btn-copied' : ''} ${className}`}
      onClick={handleCopy}
      aria-label={copied ? copiedLabel : label}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      <span>{copied ? copiedLabel : label}</span>
    </button>
  )
}

function LiveTimer({ startedAt }) {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const base = typeof startedAt === 'number' ? startedAt : performance.now()
    const id = setInterval(() => {
      setElapsed(Math.max(0, performance.now() - base))
    }, 100)
    return () => clearInterval(id)
  }, [startedAt])

  return <span className="wb-loading-timer">{(elapsed / 1000).toFixed(1)}s</span>
}

export function Dialog({ title, icon, close, sheet = false, children }) {
  const ref = useRef()

  useEffect(() => {
    const el = ref.current
    if (el && !el.open) el.showModal()
  }, [])

  function handleCancel(event) {
    event.preventDefault()
    close()
  }

  function handleBackdropClick(event) {
    if (event.target === ref.current) close()
  }

  return (
    <dialog
      ref={ref}
      className={sheet ? 'wb-dialog wb-dialog-sheet' : 'wb-dialog'}
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      aria-label={title}
    >
      {sheet ? (
        children
      ) : (
        <div className="wb-dialog-inner">
          <div className="wb-dialog-head">
            <h2 className="wb-dialog-title">
              {icon && (
                <span className="wb-dialog-title-badge">
                  <Icon name={icon} />
                </span>
              )}
              <span>{title}</span>
            </h2>
            <button type="button" className="wb-icon-btn" aria-label="关闭窗口" onClick={close}>
              <Icon name="close" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  )
}

export function FinderDialog({ history, open, close }) {
  const [term, setTerm] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)

  const matches = useMemo(() => {
    const q = term.trim().toLowerCase()
    if (!q) return history
    return history.filter(thread =>
      thread.items.some(item => {
        if (item.query.toLowerCase().includes(q)) return true
        if (item.result?.answer?.toLowerCase().includes(q)) return true
        if (item.result?.text?.toLowerCase().includes(q)) return true
        return false
      }),
    )
  }, [history, term])

  useEffect(() => {
    setSelectedIndex(0)
  }, [term])

  function handleKeyDown(event) {
    if (!matches.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSelectedIndex(i => (i + 1) % matches.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSelectedIndex(i => (i - 1 + matches.length) % matches.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const target = matches[selectedIndex] ?? matches[0]
      if (target) {
        open(target.id)
        close()
      }
    }
  }

  return (
    <Dialog title="搜索当前会话对话" icon="search" close={close}>
      <div className="wb-search-wrap">
        <Icon name="search" className="wb-search-icon" />
        <input
          autoFocus
          className="wb-input wb-input-search"
          aria-label="搜索对话记录"
          placeholder="输入问题或回答中的关键词，回车直达…"
          value={term}
          onChange={e => setTerm(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        {term && (
          <button type="button" className="wb-input-clear" aria-label="清空搜索" onClick={() => setTerm('')}>
            <Icon name="close" />
          </button>
        )}
      </div>
      <div className="wb-finder-list" role="listbox" aria-label="匹配的对话">
        {matches.map((thread, index) => {
          const first = thread.items[0]
          const meta = MODE_META[first?.mode] ?? MODE_META.search
          return (
            <button
              type="button"
              key={thread.id}
              role="option"
              aria-selected={index === selectedIndex}
              data-selected={index === selectedIndex}
              className="wb-finder-item"
              onMouseEnter={() => setSelectedIndex(index)}
              onClick={() => {
                open(thread.id)
                close()
              }}
            >
              <Icon name="chat" />
              <span className="wb-finder-text">{first?.query}</span>
              <span className={`wb-mode-tag ${meta.tagClass}`}>{meta.short}</span>
              <span className="wb-meta-text">{thread.items.length} 轮</span>
            </button>
          )
        })}
        {!matches.length && (
          <p className="wb-finder-empty">
            {history.length ? '没有找到匹配的对话记录。' : '当前页面尚未产生对话记录。'}
          </p>
        )}
      </div>
    </Dialog>
  )
}

const STARTER_META = {
  '差旅报销': ['wallet', 'wb-tile', '查看发票提交时限与报销规范'],
  '休假申请': ['calendar', 'wb-tile wb-tile-violet', '了解提前申请周期与审批路径'],
  '办公设备': ['screen', 'wb-tile wb-tile-teal', '查询显示器、外设申领与报修'],
  '远程办公': ['screen', 'wb-tile wb-tile-amber', '查看申请截止时间与 VPN 规范'],
  '会议室预订': ['calendar', 'wb-tile wb-tile-green', '了解预订步骤与视频会议要求'],
  '采购流程': ['wallet', 'wb-tile wb-tile-violet', '查询报价门槛与采购下单流程'],
}

const APPROVAL_STARTERS = [
  {
    title: '发起采购审批表单',
    tag: 'request_purchase',
    icon: 'wallet',
    tileClass: 'wb-tile wb-tile-violet',
    desc: '帮我申请采购 5 台 MacBook Pro，成本中心研发部，总预算 65000 元，报价单 Q-2026-88',
  },
  {
    title: '发起售后退款审批',
    tag: 'request_refund',
    icon: 'shieldCheck',
    tileClass: 'wb-tile wb-tile-amber',
    desc: '请帮我提交订单 ORD-9021 的售后退款申请，金额 680 元，原因是客户七天无理由退货',
  },
  {
    title: '发起跨仓调拨审批',
    tag: 'transfer_stock',
    icon: 'layers',
    tileClass: 'wb-tile wb-tile-teal',
    desc: '帮我申请从 WEST 仓调拨 12 台 4K 显示器到 EAST 仓，用于新员工入职备货',
  },
]

export function StarterTasks({ chapters, mode, liveRunEnabled, choose, chooseApproval }) {
  const [offset, setOffset] = useState(0)
  const showApprovals = mode === 'run' || (liveRunEnabled && mode !== 'ask')
  const entries = useMemo(
    () => (chapters?.length ? chapters.map(c => c.title) : Object.keys(STARTER_META)),
    [chapters],
  )
  const count = Math.min(3, entries.length)

  if (mode === 'run' && chooseApproval) {
    return (
      <section className="wb-tasks" aria-label="对话驱动审批表单示例">
        <div className="wb-tasks-head">
          <span className="wb-tasks-title">对话驱动表单 · 点击直接触发写操作护栏审批卡</span>
        </div>
        <div className="wb-cards">
          {APPROVAL_STARTERS.map(card => (
            <button type="button" key={card.tag} className="wb-card" onClick={() => chooseApproval(card.desc)}>
              <div className="wb-card-top">
                <span className={card.tileClass}>
                  <Icon name={card.icon} />
                </span>
                <span className="wb-card-tag">{card.tag}</span>
              </div>
              <span className="wb-card-body">
                <span className="wb-card-title">{card.title}</span>
                <span className="wb-card-desc">{card.desc}</span>
              </span>
              <Icon name="arrow" className="wb-card-arrow" />
            </button>
          ))}
        </div>

        <div className="wb-trust-strip" aria-label="安全与能力概览">
          <span className="wb-trust-item">
            <Icon name="shieldCheck" />
            <span>写操作先挂起审批卡，绝不越权落库</span>
          </span>
          <span className="wb-trust-item">
            <Icon name="check" />
            <span>对话内直接修订字段、通过或驳回</span>
          </span>
          <span className="wb-trust-item">
            <Icon name="terminal" />
            <span>与审批收件箱实时同步并留存回执</span>
          </span>
        </div>
      </section>
    )
  }

  return (
    <section className="wb-tasks" aria-label="快捷示例">
      <div className="wb-tasks-head">
        <span className="wb-tasks-title">快捷示例 · 点击一键检索企业手册{showApprovals ? '或切换智能体发起审批' : ''}</span>
        {entries.length > 3 && (
          <button
            type="button"
            className="wb-btn wb-btn-ghost wb-btn-sm"
            onClick={() => setOffset(prev => (prev + 3) % entries.length)}
          >
            <Icon name="refresh" />
            <span>换一组</span>
          </button>
        )}
      </div>
      <div className="wb-cards">
        {Array.from({ length: count }, (_, idx) => {
          const itemIndex = (idx + offset) % entries.length
          const title = entries[itemIndex]
          const [icon, tileClass, desc] = STARTER_META[title] ?? ['book', 'wb-tile', '一键检索手册相关章节原文']
          return (
            <button type="button" key={title} className="wb-card" onClick={() => choose(title)}>
              <div className="wb-card-top">
                <span className={tileClass}>
                  <Icon name={icon} />
                </span>
                <span className="wb-card-tag">#p{itemIndex + 1}</span>
              </div>
              <span className="wb-card-body">
                <span className="wb-card-title">{title}</span>
                <span className="wb-card-desc">{desc}</span>
              </span>
              <Icon name="arrow" className="wb-card-arrow" />
            </button>
          )
        })}
      </div>

      {liveRunEnabled && chooseApproval && (
        <div className="wb-approval-quickbar">
          <span className="wb-approval-quickbar-label">
            <Icon name="spark" />
            <span>试试用对话直接生成审批表单：</span>
          </span>
          <div className="wb-approval-quickbar-chips">
            {APPROVAL_STARTERS.map(card => (
              <button
                key={card.tag}
                type="button"
                className="wb-btn wb-btn-soft wb-btn-sm"
                onClick={() => chooseApproval(card.desc)}
              >
                <span>{card.title}</span>
                <Icon name="arrow" />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="wb-trust-strip" aria-label="安全与能力概览">
        <span className="wb-trust-item">
          <Icon name="shieldCheck" />
          <span>本机回环鉴权 · 令牌仅驻留内存</span>
        </span>
        <span className="wb-trust-item">
          <Icon name="book" />
          <span>章节级可追溯引用与版本哈希</span>
        </span>
        <span className="wb-trust-item">
          <Icon name="terminal" />
          <span>受控工具调用与强制执行回执</span>
        </span>
      </div>
    </section>
  )
}

function SourceCard({ index, hit, chapters, activeId, inspect }) {
  const resolved = resolveCitationChapter(hit, chapters)
  const shortRev = shortRevision(hit.revision)
  const isActive = Boolean(activeId && resolved?.id && activeId === resolved.id)

  return (
    <button
      type="button"
      className="wb-source-card"
      data-active={isActive ? 'true' : undefined}
      title={hit.revision ? `${hit.id} · 完整版本 ${hit.revision}` : hit.id}
      onClick={() => inspect(resolved)}
    >
      <span className="wb-source-num">{index + 1}</span>
      {resolved?.title && resolved.title !== hit.id && (
        <span className="wb-source-title">{resolved.title}</span>
      )}
      <span className="wb-source-id">{hit.id || `#p${index + 1}`}</span>
      {shortRev && <span className="wb-citation-rev">rev {shortRev}</span>}
    </button>
  )
}

function copyTextForTurn(item) {
  if (!item.result) return ''
  if (item.mode === 'search') {
    return item.result.map(hit => `${hit.id}\n${hit.text}`).join('\n\n')
  }
  if (item.mode === 'ask') {
    const cites = (item.result.citations ?? []).map(c => c.id).join(', ')
    return cites ? `${item.result.answer}\n\n引用: ${cites}` : item.result.answer
  }
  return item.result.text || ''
}

export function TurnCard({ item, chapters, activeDetailId, inspect, onRetry, renderApprovals }) {
  const { mode, query, time, startedAt, elapsedMs, result, error } = item
  const meta = MODE_META[mode] ?? MODE_META.search
  const clock = formatMessageClock(time, (_, d) => [d.y, d.m, d.d].join('/'))
  const latency = formatLatency(elapsedMs)
  const copyable = copyTextForTurn(item)

  const loadingCopy =
    mode === 'search'
      ? '正在宿主鉴权并检索受控知识…'
      : mode === 'ask'
        ? '正在检索受控证据并生成带引用回答…'
        : '正在安全沙箱内调度已授权工具…'

  const hasVerifiedCitations =
    (mode === 'search' && Array.isArray(result) && result.length > 0) ||
    (mode === 'ask' && Array.isArray(result?.citations) && result.citations.length > 0)
  const hasVerifiedReceipts =
    mode === 'run' && Array.isArray(result?.receipts) && result.receipts.length > 0

  return (
    <article className="wb-turn">
      <div className="wb-user-row">
        <div className="wb-user-bubble">{query}</div>
        <div className="wb-user-meta">
          <span>{meta.label}</span>
          <span>·</span>
          <span className="wb-num">{clock}</span>
        </div>
      </div>

      <div className="wb-assistant-card">
        <div className="wb-assistant-head">
          <div className="wb-assistant-id">
            <Mark />
            <span className={`wb-mode-tag ${meta.tagClass}`}>{meta.label}</span>
            {hasVerifiedCitations && (
              <span className="wb-verified-badge">
                <Icon name="shieldCheck" />
                <span>引用已复核</span>
              </span>
            )}
            {hasVerifiedReceipts && (
              <span className="wb-verified-badge">
                <Icon name="shieldCheck" />
                <span>回执已验签</span>
              </span>
            )}
            <span className="wb-meta-text">{clock}</span>
            {latency && <span className="wb-meta-text">· {latency}</span>}
          </div>
          <div className="wb-assistant-actions">
            {copyable && <CopyButton text={copyable} label="复制" copiedLabel="已复制" />}
          </div>
        </div>

        {error ? (
          <div className="wb-error-banner" role="alert">
            <div className="wb-error-content">
              <Icon name="alert" />
              <div>
                <div className="wb-error-title">{error.title || '请求未能完成'}</div>
                {error.detail && <div className="wb-error-detail">{error.detail}</div>}
              </div>
            </div>
            {onRetry && (
              <button
                type="button"
                className="wb-btn wb-btn-subtle wb-btn-sm"
                onClick={() => onRetry(query, mode)}
              >
                <Icon name="refresh" />
                <span>重试</span>
              </button>
            )}
          </div>
        ) : !result ? (
          <div className="wb-loading" aria-live="polite">
            <div className="wb-loading-row">
              <div className="wb-loading-label">
                <span className="wb-dot wb-dot-pulse-accent" />
                <span>{loadingCopy}</span>
              </div>
              <LiveTimer startedAt={startedAt} />
            </div>
            <div className="wb-skel-line wb-skel-w100" />
            <div className="wb-skel-line wb-skel-w84" />
            <div className="wb-skel-line wb-skel-w60" />
          </div>
        ) : mode === 'search' ? (
          result.length ? (
            <>
              <div className="wb-sources-section">
                <div className="wb-sources-label">
                  <Icon name="layers" />
                  <span>命中 {result.length} 条受控证据源 · 点击定位右侧手册</span>
                </div>
                <div className="wb-source-strip">
                  {result.map((hit, idx) => (
                    <SourceCard
                      key={`src:${hit.id}:${hit.revision}`}
                      index={idx}
                      hit={hit}
                      chapters={chapters}
                      activeId={activeDetailId}
                      inspect={inspect}
                    />
                  ))}
                </div>
              </div>

              <div className="wb-passages">
                {result.map((hit, idx) => {
                  const parsed = parsePassageText(hit.text)
                  const resolved = resolveCitationChapter(hit, chapters)
                  const isActive = Boolean(activeDetailId && resolved?.id && activeDetailId === resolved.id)
                  return (
                    <section
                      key={`${hit.id}:${hit.revision}`}
                      className="wb-passage-card"
                      data-active={isActive ? 'true' : undefined}
                    >
                      <div className="wb-passage-head">
                        <div className="wb-passage-title-group">
                          <span className="wb-passage-index">{String(idx + 1).padStart(2, '0')}</span>
                          <span className="wb-passage-heading">{parsed.heading || hit.id}</span>
                          {parsed.subtitle && <span className="wb-passage-sub">{parsed.subtitle}</span>}
                        </div>
                        <button
                          type="button"
                          className="wb-btn wb-btn-soft wb-btn-sm"
                          onClick={() => inspect(resolved)}
                        >
                          <span>核对原文</span>
                          <Icon name="next" />
                        </button>
                      </div>
                      <p className="wb-passage-body">{parsed.body}</p>
                    </section>
                  )
                })}
              </div>
            </>
          ) : (
            <div className="wb-empty-result">没有找到可见的匹配段落，可以尝试更短或更具体的关键词。</div>
          )
        ) : mode === 'ask' ? (
          <>
            <p className="wb-answer-text">{result.answer}</p>
            {Array.isArray(result.citations) && result.citations.length > 0 && (
              <div className="wb-sources-section">
                <span className="wb-sources-label">
                  <Icon name="shieldCheck" />
                  <span>证据引用来源 ({result.citations.length})</span>
                </span>
                <div className="wb-source-strip">
                  {result.citations.map((hit, idx) => (
                    <SourceCard
                      key={`${hit.id}:${hit.revision}`}
                      index={idx}
                      hit={hit}
                      chapters={chapters}
                      activeId={activeDetailId}
                      inspect={inspect}
                    />
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="wb-answer-text">{result.text}</p>
            {renderApprovals && renderApprovals(item)}
            <div className="wb-telemetry-bar" aria-label="执行回执与调用遥测">
              {Array.isArray(result.receipts) &&
                result.receipts.map(receipt => (
                  <span key={`rcpt:${receipt}`} className="wb-chip wb-chip-receipt">
                    <Icon name="check" />
                    <span className="wb-mono">{receipt}</span>
                  </span>
                ))}
              {Array.isArray(result.executedTools) && result.executedTools.length > 0 ? (
                result.executedTools
                  .filter(tool => !(result.receipts ?? []).includes(tool))
                  .map(tool => (
                    <span key={`tool:${tool}`} className="wb-chip wb-chip-tool">
                      <Icon name="terminal" />
                      <span className="wb-mono">{tool}</span>
                    </span>
                  ))
              ) : (
                <span className="wb-chip">
                  <Icon name="terminal" />
                  <span>未调用外部工具</span>
                </span>
              )}
              <span className="wb-chip">{result.modelCalls} 次模型调用</span>
              {result.usage && (
                <span
                  className="wb-chip wb-mono"
                  title={`输入 ${result.usage.inputTokens} · 输出 ${result.usage.outputTokens}${
                    result.usage.cacheReadTokens != null ? ` · 缓存 ${result.usage.cacheReadTokens}` : ''
                  }`}
                >
                  {result.usage.totalTokens} tokens
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  )
}

const CAPABILITIES = [
  {
    key: 'search',
    mode: 'search',
    icon: 'search',
    tileClass: 'wb-tile',
    name: '知识检索',
    env: '默认本地启用',
    desc: '基于本地授权范围检索企业手册原文段落，不调用任何在线模型。',
  },
  {
    key: 'ask',
    mode: 'ask',
    icon: 'book',
    tileClass: 'wb-tile wb-tile-violet',
    name: '知识问答',
    env: 'DSH_LIVE_MODEL=1',
    desc: '基于检索命中的证据片段生成结构化回答，并强制附带可追溯引用。',
  },
  {
    key: 'request_purchase',
    mode: 'run',
    icon: 'wallet',
    tileClass: 'wb-tile wb-tile-violet',
    name: '采购审批表单',
    env: 'DSH_LIVE_MODEL=1',
    desc: '对话触发受控采购写操作：自动在对话内渲染可修订审批表单并挂起至收件箱。',
  },
  {
    key: 'request_refund',
    mode: 'run',
    icon: 'shieldCheck',
    tileClass: 'wb-tile wb-tile-amber',
    name: '退款审批表单',
    env: 'DSH_LIVE_MODEL=1',
    desc: '对话触发售后退款审批：强制经独立复核确认后再按幂等键生成退款回执。',
  },
  {
    key: 'transfer_stock',
    mode: 'run',
    icon: 'layers',
    tileClass: 'wb-tile wb-tile-teal',
    name: '跨仓调拨表单',
    env: 'DSH_LIVE_MODEL=1',
    desc: '对话触发跨仓补货调拨审批，审批通过后写入一次并同步至审计轨迹。',
  },
  {
    key: 'calc',
    mode: 'run',
    icon: 'calc',
    tileClass: 'wb-tile wb-tile-teal',
    name: '计算器插件',
    env: 'DSH_TRUST_CALC=1',
    desc: '使用已审核的 dsh-calc-tool 在智能体执行模式中完成数值计算并输出回执。',
  },
  {
    key: 'ticket_status',
    mode: 'run',
    icon: 'ticket',
    tileClass: 'wb-tile wb-tile-amber',
    name: '只读工单查询',
    env: 'DSH_ENABLE_TICKETS=1',
    desc: '在受限权限内查询已授权工单状态，执行后在对话回执栏明确标记。',
  },
  {
    key: 'todo_write',
    mode: 'run',
    icon: 'list',
    tileClass: 'wb-tile wb-tile-green',
    name: '任务规划',
    env: 'DSH_TRUST_TODO=1',
    desc: '创建和更新本轮任务清单，下一轮不会保留。审核插件并设置 DSH_TRUST_TODO=1。',
  },
]

const numberFormat = new Intl.NumberFormat('zh-CN')

// Derive counts from retained successes only. A missing usage report has no token value.
function summarizeHistory(history = []) {
  const counts = { search: 0, ask: 0, run: 0 }
  const receipts = new Map()
  let calls = 0
  let reported = 0
  let input = 0
  let output = 0
  let total = 0

  for (const thread of history) {
    for (const { mode, result, error } of thread.items) {
      if (error || result == null) continue
      if (mode in counts) counts[mode] += 1
      if (mode !== 'run') continue
      calls += result.modelCalls ?? 0
      for (const name of result.receipts ?? []) {
        receipts.set(name, (receipts.get(name) ?? 0) + 1)
      }
      if (result.usage) {
        reported += 1
        input += result.usage.inputTokens
        output += result.usage.outputTokens
        total += result.usage.totalTokens
      }
    }
  }
  return { counts, calls, receipts, reported, input, output, total }
}

function UsagePanel({ history, useMode }) {
  const { counts, calls, receipts, reported, input, output, total } = useMemo(
    () => summarizeHistory(history),
    [history],
  )
  const requests = counts.search + counts.ask + counts.run

  if (!requests) {
    return (
      <div className="wb-locked-box">
        <span className="wb-locked-box-icon">
          <Icon name="usage" />
        </span>
        <div className="wb-locked-box-title">暂无用量记录</div>
        <p className="wb-locked-box-desc">完成一次检索、问答或智能体请求后，在这里查看统计。</p>
        <button type="button" className="wb-btn wb-btn-soft wb-btn-sm" onClick={() => useMode('search')}>
          <span>切换到知识检索</span>
          <Icon name="arrow" />
        </button>
      </div>
    )
  }

  return (
    <div className="wb-usage">
      <div className="wb-usage-summary">
        <div className="wb-usage-summary-head">
          <span className="wb-usage-heading">
            <Icon name="usage" />
            <span>成功请求</span>
          </span>
          <span className="wb-usage-total">{numberFormat.format(requests)} 次</span>
        </div>

        <svg
          className="wb-usage-bar"
          viewBox={`0 0 ${requests} 1`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <rect className="wb-usage-seg-search" width={counts.search} height="1" />
          <rect className="wb-usage-seg-ask" x={counts.search} width={counts.ask} height="1" />
          <rect className="wb-usage-seg-run" x={counts.search + counts.ask} width={counts.run} height="1" />
        </svg>

        <dl className="wb-usage-dl">
          {Object.entries(MODE_META).map(([key, meta]) => (
            <div className="wb-usage-row" key={key}>
              <dt>
                <span className={`wb-usage-dot wb-usage-dot-${key}`} aria-hidden="true" />
                <span>{meta.short}</span>
              </dt>
              <dd>{numberFormat.format(counts[key])} 次</dd>
            </div>
          ))}
        </dl>
      </div>

      {counts.run > 0 && (
        <section className="wb-usage-card">
          <span className="wb-usage-heading">智能体用量</span>
          <dl className="wb-usage-dl">
            <div className="wb-usage-row">
              <dt>模型调用</dt>
              <dd>{numberFormat.format(calls)} 次</dd>
            </div>
            {reported > 0 && (
              <>
                <div className="wb-usage-row">
                  <dt>输入</dt>
                  <dd className="wb-mono">{numberFormat.format(input)} tokens</dd>
                </div>
                <div className="wb-usage-row">
                  <dt>输出</dt>
                  <dd className="wb-mono">{numberFormat.format(output)} tokens</dd>
                </div>
              </>
            )}
            <div className="wb-usage-row">
              <dt>已报告总量</dt>
              <dd className="wb-mono">
                {reported ? `${numberFormat.format(total)} tokens` : '未统计'}
              </dd>
            </div>
          </dl>
          {reported < counts.run && (
            <p className="wb-usage-note">
              有 {counts.run - reported} 次智能体请求未返回 Token 用量。
            </p>
          )}
        </section>
      )}

      {counts.ask > 0 && (
        <p className="wb-usage-note">知识问答未返回模型调用次数和 Token 用量，未计入模型统计。</p>
      )}

      {counts.run > 0 && (
        <section className="wb-usage-card">
          <span className="wb-usage-heading">业务工具回执</span>
          {receipts.size > 0 ? (
            <dl className="wb-usage-dl">
              {Array.from(receipts, ([name, count]) => (
                <div className="wb-usage-row" key={name}>
                  <dt className="wb-mono">{name}</dt>
                  <dd>{numberFormat.format(count)} 次</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="wb-usage-note">暂无业务工具回执。</p>
          )}
        </section>
      )}

      <p className="wb-usage-foot">
        仅统计本次连接在当前页面保留的最近 {HISTORY_LIMIT} 个对话。刷新或断开后清空。
      </p>
    </div>
  )
}

export function EvidenceInspector({
  session,
  history = [],
  tab,
  switchTab,
  close,
  detail,
  inspect,
  login,
  choose,
  useMode,
}) {
  const [filter, setFilter] = useState('')
  const chapters = session?.chapters ?? []
  const filteredChapters = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return chapters.map((chapter, idx) => ({ chapter, idx }))
    return chapters
      .map((chapter, idx) => ({ chapter, idx }))
      .filter(({ chapter }) => (chapter.title + '\n' + chapter.text).toLowerCase().includes(q))
  }, [chapters, filter])

  const enabledCapCount = useMemo(() => {
    if (!session) return 0
    return CAPABILITIES.filter(
      cap => session.modes.includes(cap.key) || session.tools.includes(cap.key),
    ).length
  }, [session])

  const liveEnabled = Boolean(session?.modes.includes('ask') || session?.modes.includes('run'))

  return (
    <div className="wb-inspector">
      <div className="wb-inspector-head">
        <h3 className="wb-inspector-title">
          <Icon name="layers" />
          <span>手册与证据检查器</span>
        </h3>
        <button type="button" className="wb-icon-btn" aria-label="收起检查器" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div className="wb-tabs" role="tablist" aria-label="检查器视图">
        <button
          type="button"
          role="tab"
          className="wb-tab"
          aria-selected={tab === '知识库'}
          onClick={() => switchTab('知识库')}
        >
          <span>知识库</span>
          {session && <span className="wb-tab-badge">{chapters.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          className="wb-tab"
          aria-selected={tab === '工具'}
          onClick={() => switchTab('工具')}
        >
          <span>工具</span>
          {session && <span className="wb-tab-badge">{enabledCapCount}</span>}
        </button>
        <button
          type="button"
          role="tab"
          className="wb-tab"
          aria-selected={tab === '用量'}
          onClick={() => switchTab('用量')}
        >
          <span>用量</span>
        </button>
      </div>

      <div className="wb-inspector-scroll" role="tabpanel" key={tab}>
        {tab === '知识库' ? (
          detail ? (
            <div className="wb-evidence-view">
              <button type="button" className="wb-btn wb-btn-ghost wb-btn-sm" onClick={() => inspect(null)}>
                <Icon name="back" />
                <span>返回手册目录</span>
              </button>

              {detail.fromCitation && (
                <div className="wb-evidence-banner">
                  <div className="wb-evidence-banner-top">
                    <span className="wb-evidence-tag">
                      <Icon name="shieldCheck" />
                      <span>命中引用 · {detail.id || 'handbook'}</span>
                    </span>
                    {detail.revision && (
                      <span className="wb-citation-rev">rev {shortRevision(detail.revision)}</span>
                    )}
                  </div>
                </div>
              )}

              <div className={detail.fromCitation ? 'wb-evidence-card wb-evidence-card-cited' : 'wb-evidence-card'}>
                <div>
                  <h4 className="wb-evidence-title">{detail.title}</h4>
                  {detail.subtitle && <div className="wb-handbook-sub">{detail.subtitle}</div>}
                </div>

                <p className="wb-evidence-body">
                  {detail.text || '该引用仅返回标识与版本，请在连接工作台后核对手册原文。'}
                </p>

                {detail.revision && (
                  <details className="wb-evidence-details">
                    <summary>查看完整引用版本哈希</summary>
                    <div className="wb-evidence-rev-row">
                      <div className="wb-evidence-rev-full">{detail.revision}</div>
                      <CopyButton text={detail.revision} label="复制" copiedLabel="已复制" />
                    </div>
                  </details>
                )}

                <div className="wb-evidence-actions">
                  {detail.title && (
                    <button
                      type="button"
                      className="wb-btn wb-btn-primary wb-btn-sm"
                      onClick={() => choose(detail.title)}
                    >
                      <Icon name="search" />
                      <span>以此主题检索</span>
                    </button>
                  )}
                  {detail.text && <CopyButton text={`${detail.title}\n${detail.text}`} label="复制原文" />}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="wb-handbook-card">
                <span className="wb-tile">
                  <Icon name="book" />
                </span>
                <div className="wb-handbook-meta">
                  <span className="wb-handbook-name">企业员工手册</span>
                  <span className="wb-handbook-sub wb-mono">
                    handbook.md · {session ? `${chapters.length} 章节` : '等待解锁'}
                  </span>
                </div>
              </div>

              {!session ? (
                <div className="wb-locked-box">
                  <span className="wb-locked-box-icon">
                    <Icon name="lock" />
                  </span>
                  <div className="wb-locked-box-title">连接工作台以浏览手册</div>
                  <p className="wb-locked-box-desc">
                    输入启动服务时配置的本地会话令牌，即可在当前内存会话中检索手册并核对引用原文。
                  </p>
                  <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={login}>
                    <Icon name="key" />
                    <span>输入令牌连接</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="wb-search-wrap">
                    <Icon name="search" className="wb-search-icon" />
                    <input
                      className="wb-input wb-input-search"
                      aria-label="筛选手册章节"
                      placeholder="筛选章节标题或正文…"
                      value={filter}
                      onChange={e => setFilter(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Escape' && filter) {
                          e.stopPropagation()
                          setFilter('')
                        }
                      }}
                    />
                    {filter && (
                      <button
                        type="button"
                        className="wb-input-clear"
                        aria-label="清空筛选"
                        onClick={() => setFilter('')}
                      >
                        <Icon name="close" />
                      </button>
                    )}
                  </div>

                  <div className="wb-section-heading">
                    <span>手册目录</span>
                    <span className="wb-num">
                      {filteredChapters.length} / {chapters.length}
                    </span>
                  </div>

                  <div className="wb-chapter-list">
                    {filteredChapters.map(({ chapter, idx }) => (
                      <button
                        type="button"
                        key={chapter.title}
                        className="wb-chapter-item"
                        onClick={() =>
                          inspect({
                            id: `handbook#p${idx + 1}`,
                            title: chapter.title,
                            text: chapter.text,
                            paragraphIndex: idx + 1,
                            fromCitation: false,
                          })
                        }
                      >
                        <span className="wb-chapter-num">{String(idx + 1).padStart(2, '0')}</span>
                        <span className="wb-chapter-copy">
                          <span className="wb-chapter-title">{chapter.title}</span>
                          <span className="wb-chapter-snippet">{chapter.text}</span>
                        </span>
                        <Icon name="next" className="wb-chapter-chevron" />
                      </button>
                    ))}
                    {!filteredChapters.length && (
                      <div className="wb-empty-result">
                        {chapters.length ? '没有匹配筛选条件的章节。' : '暂无章节预览，可直接使用关键词检索。'}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )
        ) : tab === '工具' ? (
          <>
            <div className="wb-mode-summary">
              <span>当前网关模式</span>
              <span
                className={
                  !session
                    ? 'wb-status-pill'
                    : liveEnabled
                      ? 'wb-status-pill wb-status-pill-live'
                      : 'wb-status-pill wb-status-pill-local'
                }
              >
                <span className={!session ? 'wb-dot' : liveEnabled ? 'wb-dot wb-dot-green' : 'wb-dot wb-dot-amber'} />
                <span>{!session ? '未连接' : liveEnabled ? '在线模型已启用' : '仅本地检索'}</span>
              </span>
            </div>

            <div className="wb-cap-list">
              {CAPABILITIES.map(cap => {
                const enabled = Boolean(
                  session && (session.modes.includes(cap.key) || session.tools.includes(cap.key)),
                )
                return (
                  <div key={cap.key} className="wb-cap-card">
                    <div className="wb-cap-head">
                      <span className={cap.tileClass}>
                        <Icon name={cap.icon} />
                      </span>
                      <div className="wb-cap-meta">
                        <span className="wb-cap-name">{cap.name}</span>
                        <span className="wb-cap-env">{cap.env}</span>
                      </div>
                      <span
                        className={
                          !session
                            ? 'wb-status-pill'
                            : enabled
                              ? 'wb-status-pill wb-status-pill-live'
                              : 'wb-status-pill'
                        }
                      >
                        <span className={enabled ? 'wb-dot wb-dot-green' : 'wb-dot'} />
                        <span>{!session ? '待连接' : enabled ? '已启用' : '未启用'}</span>
                      </span>
                    </div>
                    <p className="wb-cap-desc">{cap.desc}</p>
                    {enabled && (
                      <div>
                        <button
                          type="button"
                          className="wb-btn wb-btn-soft wb-btn-sm"
                          onClick={() => useMode(cap.mode)}
                        >
                          <span>切换到{MODE_META[cap.mode].label}</span>
                          <Icon name="arrow" />
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {session?.skills?.length > 0 && (
              <section className="wb-skills-card" aria-label="已启用的指令技能">
                <div className="wb-skills-head">
                  <span className="wb-skills-title">
                    <Icon name="spark" />
                    <span>已启用的指令技能</span>
                  </span>
                  <span className="wb-tab-badge">{session.skills.length}</span>
                </div>
                <ul className="wb-skill-list">
                  {session.skills.map(name => (
                    <li key={name} className="wb-skill-chip">
                      {name}
                    </li>
                  ))}
                </ul>
                <p className="wb-usage-note">技能提供任务说明，不授予工具权限。</p>
              </section>
            )}

            <p className="wb-cap-note">此处显示服务端配置。实际调用请查看每轮结果。</p>
          </>
        ) : session ? (
          <UsagePanel history={history} useMode={useMode} />
        ) : (
          <div className="wb-locked-box">
            <span className="wb-locked-box-icon">
              <Icon name="usage" />
            </span>
            <div className="wb-locked-box-title">连接后查看用量</div>
            <p className="wb-locked-box-desc">查看成功请求、智能体用量和业务工具回执。</p>
            <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={login}>
              <Icon name="key" />
              <span>连接工作台</span>
            </button>
          </div>
        )}
      </div>

      <div className="wb-inspector-foot">
        <Icon name="shieldCheck" />
        <span>{session ? '令牌仅驻留内存 · 对话不落盘' : '本机回环 · 仅限当前页面会话'}</span>
      </div>
    </div>
  )
}
