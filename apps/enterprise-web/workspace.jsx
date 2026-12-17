import { useEffect, useMemo, useRef, useState } from 'react'
import { formatMessageClock } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/message-chrome.ts'

const ICONS = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  layers: 'M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 6v6l4 2',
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

export function Mark({ className = '' }) {
  return (
    <svg className={className ? `wb-mark ${className}` : 'wb-mark'} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <path d="M7 8h15a16 16 0 0 1 0 32H7l7.5-8.5H22a7.5 7.5 0 0 0 0-15h-7.5z" fill="currentColor" />
      <path d="M7 17.5 18 24 7 30.5z" fill="currentColor" opacity="0.58" />
    </svg>
  )
}

export const MODE_META = {
  search: { short: '检索', label: '知识检索', icon: 'search', tagClass: '' },
  ask: { short: '问答', label: '知识问答', icon: 'book', tagClass: 'wb-mode-tag-ask' },
  run: { short: '执行', label: '智能体执行', icon: 'spark', tagClass: 'wb-mode-tag-run' },
}

export function shortRevision(revision) {
  if (!revision || typeof revision !== 'string') return ''
  return revision.length > 10 ? revision.slice(0, 10) : revision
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

function CopyButton({ text, label = '复制', copiedLabel = '已复制', className = '' }) {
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
      // Clipboard API unavailable in restricted contexts; ignore silently.
    }
  }

  return (
    <button
      type="button"
      className={`wb-btn wb-btn-ghost wb-btn-sm ${className}`}
      onClick={handleCopy}
      aria-label={copied ? copiedLabel : label}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      <span>{copied ? copiedLabel : label}</span>
    </button>
  )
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
              {icon && <Icon name={icon} />}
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
  '差旅报销': ['wallet', 'wb-tile', '查看发票提交时限与报销说明'],
  '休假申请': ['calendar', 'wb-tile wb-tile-violet', '了解提前申请周期与审批人'],
  '办公设备': ['screen', 'wb-tile wb-tile-teal', '查询显示器、外设申领与报修'],
  '远程办公': ['screen', 'wb-tile wb-tile-amber', '查看申请截止时间与 VPN 规范'],
  '会议室预订': ['calendar', 'wb-tile wb-tile-green', '了解预订步骤与视频会议要求'],
  '采购流程': ['wallet', 'wb-tile wb-tile-violet', '查询报价门槛与采购下单流程'],
}

export function StarterTasks({ chapters, choose }) {
  const [offset, setOffset] = useState(0)
  const entries = useMemo(
    () => (chapters?.length ? chapters.map(c => c.title) : Object.keys(STARTER_META)),
    [chapters],
  )
  const count = Math.min(3, entries.length)

  return (
    <section className="wb-tasks" aria-label="快捷示例">
      <div className="wb-tasks-head">
        <span className="wb-tasks-title">快捷示例 · 企业手册主题</span>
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
          const title = entries[(idx + offset) % entries.length]
          const [icon, tileClass, desc] = STARTER_META[title] ?? ['book', 'wb-tile', '一键检索手册相关章节原文']
          return (
            <button type="button" key={title} className="wb-card" onClick={() => choose(title)}>
              <span className={tileClass}>
                <Icon name={icon} />
              </span>
              <span className="wb-card-body">
                <span className="wb-card-title">{title}</span>
                <span className="wb-card-desc">{desc}</span>
              </span>
              <Icon name="arrow" className="wb-card-arrow" />
            </button>
          )
        })}
      </div>
    </section>
  )
}

function CitationChip({ hit, chapters, inspect }) {
  const resolved = resolveCitationChapter(hit, chapters)
  const shortRev = shortRevision(hit.revision)
  const shortId = hit.id?.includes('#') ? '#' + hit.id.split('#').pop() : hit.id

  return (
    <button
      type="button"
      className="wb-citation-btn"
      title={hit.revision ? `${hit.id} · 版本 ${hit.revision}` : hit.id}
      onClick={() => inspect(resolved)}
    >
      <Icon name="file" />
      <span className="wb-mono">{shortId || '引用'}</span>
      {resolved?.title && resolved.title !== hit.id && <span>{resolved.title}</span>}
      {shortRev && <span className="wb-citation-rev">{shortRev}</span>}
      <Icon name="next" />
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

export function TurnCard({ item, chapters, inspect, onRetry }) {
  const { mode, query, time, elapsedMs, result, error } = item
  const meta = MODE_META[mode] ?? MODE_META.search
  const clock = formatMessageClock(time, (_, d) => [d.y, d.m, d.d].join('/'))
  const latency = formatLatency(elapsedMs)
  const copyable = copyTextForTurn(item)
  const loadingCopy =
    mode === 'search'
      ? '正在检索企业手册可见段落…'
      : mode === 'ask'
        ? '正在检索引用并生成回答…'
        : '正在执行智能体与已授权工具…'

  return (
    <article className="wb-turn">
      <div className="wb-user-row">
        <div className="wb-user-bubble">{query}</div>
        <div className="wb-user-meta">
          <span>{meta.short}</span>
          <span>·</span>
          <span className="wb-num">{clock}</span>
        </div>
      </div>

      <div className="wb-assistant-card">
        <div className="wb-assistant-head">
          <div className="wb-assistant-id">
            <Mark />
            <span className={`wb-mode-tag ${meta.tagClass}`}>{meta.label}</span>
            <span className="wb-meta-text">{clock}</span>
            {latency && <span className="wb-meta-text">· {latency}</span>}
          </div>
          {copyable && <CopyButton text={copyable} label="复制" copiedLabel="已复制" />}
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
            <div className="wb-loading-label">
              <span className="wb-dot wb-dot-pulse" />
              <span>{loadingCopy}</span>
            </div>
            <div className="wb-skel-line wb-skel-w100" />
            <div className="wb-skel-line wb-skel-w84" />
            <div className="wb-skel-line wb-skel-w60" />
          </div>
        ) : mode === 'search' ? (
          result.length ? (
            <>
              <div className="wb-passages-meta">命中 {result.length} 条授权可见段落，点击引用查看手册上下文</div>
              <div className="wb-passages">
                {result.map((hit, idx) => {
                  const parsed = parsePassageText(hit.text)
                  return (
                    <section key={`${hit.id}:${hit.revision}`} className="wb-passage-card">
                      <div className="wb-passage-head">
                        <div className="wb-passage-title-group">
                          <span className="wb-passage-index">{String(idx + 1).padStart(2, '0')}</span>
                          <span className="wb-passage-heading">{parsed.heading || hit.id}</span>
                          {parsed.subtitle && <span className="wb-passage-sub">{parsed.subtitle}</span>}
                        </div>
                        <CitationChip hit={hit} chapters={chapters} inspect={inspect} />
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
              <div className="wb-citations-wrap">
                <span className="wb-citations-label">引用来源 ({result.citations.length})</span>
                <div className="wb-citations-row">
                  {result.citations.map(hit => (
                    <CitationChip
                      key={`${hit.id}:${hit.revision}`}
                      hit={hit}
                      chapters={chapters}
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
            <div className="wb-receipts-bar">
              {Array.isArray(result.executedTools) && result.executedTools.length > 0 ? (
                result.executedTools.map(tool => (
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
              {Array.isArray(result.receipts) &&
                result.receipts.map(receipt => (
                  <span key={`rcpt:${receipt}`} className="wb-chip wb-chip-receipt">
                    <Icon name="check" />
                    <span>回执 · {receipt}</span>
                  </span>
                ))}
              <span className="wb-chip wb-num">模型调用 {result.modelCalls} 次</span>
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
]

export function EvidenceInspector({
  session,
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
          <span>能力与工具</span>
          {session && <span className="wb-tab-badge">{enabledCapCount}</span>}
        </button>
      </div>

      <div className="wb-inspector-scroll" role="tabpanel">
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
                      <Icon name="hash" />
                      <span>命中引用 · {detail.id || 'handbook'}</span>
                    </span>
                    {detail.revision && (
                      <span className="wb-citation-rev">{shortRevision(detail.revision)}</span>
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
                    <div className="wb-evidence-rev-full">{detail.revision}</div>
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
                    handbook.md · {session ? `${chapters.length} 章节` : '等待连接'}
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
                    <span className="wb-num">{filteredChapters.length} / {chapters.length}</span>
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
        ) : (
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

            <p className="wb-cap-note">
              能力开关由服务端环境变量控制。每次工具调用的真实执行结果，请以对话卡片底部的回执为准。
            </p>
          </>
        )}
      </div>

      <div className="wb-inspector-foot">
        <Icon name="shield" />
        <span>{session ? '令牌仅驻留内存 · 对话不落盘' : '本机回环 · 仅限当前页面会话'}</span>
      </div>
    </div>
  )
}
