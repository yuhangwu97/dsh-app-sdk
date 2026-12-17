import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AppFrame } from '@deepseek-ai/dsh-client-ui-layout/src/client/AppFrame.tsx'
import { SIDEBAR_AUTO_COLLAPSE, SIDEBAR_MIN, SIDEBAR_MAX } from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts'
import hero from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/HeroShell.module.css'
import { observeControlRow } from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/control-row-layout.ts'
import { formatMessageClock } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/message-chrome.ts'
import './theme.css'

const modes = { search: '知识检索', ask: '知识问答', run: '智能体' }
const icons = {
  menu: 'M3 5h18v14H3z M9 5v14',
  add: 'M12 5v14M5 12h14',
  send: 'M12 20V4M5 11l7-7 7 7',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0M15 15l6 6',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  chat: 'M21 13a6 6 0 0 1-6 6H9l-5 3v-5a6 6 0 0 1-2-4V9a6 6 0 0 1 6-6h7a6 6 0 0 1 6 6z',
  stop: 'M6 6h12v12H6z',
}
function Icon({ name }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>
}
function Mark() {
  return <svg className="mark" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M6 7h16a17 17 0 0 1 0 34H6l8-9h8a8 8 0 0 0 0-16h-8z" fill="currentColor"/>
    <path d="M6 17l12 7-12 7z" fill="#74acff"/>
  </svg>
}

// Bind the Harness shell to this tab. Keep the native drawer, rail and resize handles.
function Frame({ sidebar, children }) {
  const [layoutInfo, set] = useState({ viewportWidth: innerWidth, sidebar: 268, narrowExpanded: false })
  const actions = useMemo(() => ({
    setViewportWidth: viewportWidth => set(s => s.viewportWidth === viewportWidth ? s : { ...s, viewportWidth }),
    setSidebar: width => set(s => ({ ...s, sidebar: Math.max(SIDEBAR_MIN, Math.min(width, SIDEBAR_MAX)) })),
    toggleSidebar: () => set(s => s.viewportWidth < SIDEBAR_AUTO_COLLAPSE
      ? { ...s, narrowExpanded: !s.narrowExpanded }
      : { ...s, sidebar: s.sidebar ? 0 : 268 }),
  }), [])
  const toggle = <button className="square" aria-label="切换侧栏" onClick={actions.toggleSidebar}><Icon name="menu"/></button>
  return <AppFrame actions={actions} useStore={select => select({ layoutInfo })}
    useSessions={select => select({ byId: {} })} usePanelInfo={select => select({ activePanelId: null })}
    useFoldedLandscape={select => select(false)} t={() => '企业工作台'}
    renderSlot={(slot, info) => {
      if (slot === 'sidebar') return sidebar(toggle, info.collapsed && !info.drawer,
        () => { if (info.drawer) actions.toggleSidebar() })
      if (slot === 'main') return children
      if (slot === 'shell.leading') return toggle
      return null
    }}/>
}

function Login({ onConnect, onClose }) {
  const dialog = useRef()
  const request = useRef()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    dialog.current.showModal()
    return () => request.current?.abort()
  }, [])
  async function login(event) {
    event.preventDefault()
    if (busy) return
    const field = event.currentTarget.elements.session
    const token = field.value.trim()
    field.value = ''
    if (!/^[A-Za-z0-9._~+/-]{32,512}=*$/.test(token)) return setError('请检查启动服务时设置的会话令牌。')
    setBusy(true)
    request.current = new AbortController()
    try {
      const response = await fetch('/session', { headers: { Authorization: 'Bearer ' + token }, redirect: 'error',
        signal: AbortSignal.any([request.current.signal, AbortSignal.timeout(10000)]) })
      if (response.ok) return onConnect({ token, modes: (await response.json()).modes })
      setError('连接未获授权，请核对令牌后重试。')
    } catch { setError('无法连接本机服务，请检查终端。') }
    finally { setBusy(false) }
  }
  return <dialog ref={dialog} onCancel={onClose} aria-labelledby="login-title">
    <form onSubmit={login}>
      <h2 id="login-title">连接企业工作台</h2>
      <p>输入启动服务时设置的 DSH_SESSION_TOKEN。仅在当前页面内存中使用，请勿输入模型密钥。</p>
      <label>会话令牌<input name="session" required type="password" autoComplete="off" maxLength={512}/></label>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={onClose}>取消</button><button className="primary" disabled={busy}>连接</button></footer>
    </form>
  </dialog>
}

function Citation({ hit }) {
  return <details><summary>来源 · {hit.id}</summary><small>版本 · {hit.revision}</small></details>
}

function Result({ item }) {
  const { mode, query, time, result, error } = item
  const clock = formatMessageClock(time, (_, d) => [d.y, d.m, d.d].join('/'))
  return <article>
    <div className="bubble">{query}</div>
    <h3><Mark/>{modes[mode]}<small>{clock}</small></h3>
    {error ? <p role="alert">{error}</p> : !result ? <p>正在处理…</p> :
      mode === 'search' ? result.length ? result.map(hit =>
        <section key={hit.id + hit.revision}><p>{hit.text}</p><Citation hit={hit}/></section>
      ) : <p>没有找到可见的段落，试试更短的关键词。</p> :
      mode === 'ask' ? <><p>{result.answer}</p>{result.citations.map(hit =>
        <Citation key={hit.id + hit.revision} hit={hit}/>)}</> :
      <><p>{result.text}</p><small>模型调用 {result.modelCalls} 次 · 工具 {result.executedTools.join('、') || '无'}
        {result.usage && ' · ' + result.usage.totalTokens + ' tokens'}</small>
        {result.receipts.length > 0 && <small>回执 · {result.receipts.join('、')}</small>}</>}
  </article>
}

function Workbench() {
  const [session, connect] = useState(null)
  const [login, showLogin] = useState(false)
  const [mode, setMode] = useState('search')
  const [draft, write] = useState('')
  const [history, save] = useState([])
  const [thread, select] = useState(null)
  const [busy, setBusy] = useState(false)
  const active = useRef()
  const input = useRef()
  const row = useRef()
  const log = useRef()
  const compositionEnd = useRef(0)
  const current = history.find(h => h.id === thread)
  useEffect(() => observeControlRow(row.current), [])
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [current])
  function disconnect() {
    active.current?.abort()
    active.current = null
    setBusy(false)
    connect(null)
    save([])
    select(null)
    write('')
    setMode('search')
  }
  function open(id, close) {
    select(id)
    write('')
    close()
    input.current.focus()
  }
  async function send() {
    const query = draft.trim()
    if (!query || active.current) return
    if (!session) return showLogin(true)
    const id = thread ?? crypto.randomUUID()
    const item = { query, mode, time: Date.now() }
    const updated = { id, items: [...(current?.items ?? []), item] }
    save(previous => [updated, ...previous.filter(h => h.id !== id)].slice(0, 30))
    select(id)
    write('')
    setBusy(true)
    const controller = new AbortController()
    active.current = controller
    const body = mode === 'run' ? { input: query } : mode === 'ask' ? { query, question: query } : { query }
    function finish(change) {
      save(previous => previous.map(h => h.id !== id ? h :
        { id, items: h.items.map(i => i === item ? { ...i, ...change } : i) }))
    }
    try {
      const response = await fetch('/v1/' + mode, {
        method: 'POST', redirect: 'error',
        headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
      })
      if (active.current !== controller) return
      if ([401, 403].includes(response.status)) {
        disconnect()
        return showLogin(true)
      }
      if (!response.ok) return finish({ error: '服务未能完成请求，请检查网关配置。HTTP ' + response.status })
      finish({ result: await response.json() })
    } catch {
      finish({ error: controller.signal.aborted ? '已停止等待。' : '未收到结果，请检查服务状态。' })
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false) }
    }
  }

  const sidebar = (toggle, rail, close) => <aside className={rail ? 'rail' : ''}>
    <div className="brand">{!rail && <><Mark/>DSH <span>工作台</span></>}{toggle}</div>
    <button className="new" aria-label="新建对话" onClick={() => open(null, close)}><Icon name="add"/>{!rail && '新建对话'}</button>
    {!rail && <>
      <small>最近对话</small>
      <nav>{history.map(h => <button key={h.id} aria-current={h.id === thread} onClick={() => open(h.id, close)}>
        <Icon name="chat"/><span>{h.items[0].query}</span>
      </button>)}
      {!history.length && <p>对话仅保留在当前页面</p>}</nav>
      <a href="/NOTICE.txt" target="_blank" rel="noreferrer">基于 DeepSeek Harness ↗</a>
    </>}
  </aside>
  return <Frame sidebar={sidebar}>
    <header><b>企业知识助手</b>
      <button className={session ? 'online' : 'connect'} onClick={() => session ? disconnect() : showLogin(true)}>
        {session ? '断开连接' : '连接工作台'}
      </button>
    </header>
    <main className={current ? 'conversation' : hero.root + ' welcome'}>
      {current && <div className="log" role="log" ref={log}>{current.items.map((item, i) => <Result key={i} item={item}/>)}</div>}
      <div className={hero.stack}>
        {!current && <div className="intro">
          <h1 className={hero.headline}><Mark/>今天想了解什么？</h1>
          <p>{mode === 'search' ? '从企业手册中查找制度、流程和原文依据' : mode === 'ask' ? '让模型根据可见资料回答，并列出引用' : '通过 DeepSeek Harness 调用已授权的业务工具'}</p>
        </div>}
        <div className="composer">
          <textarea ref={input} aria-label="问题" maxLength={4000} rows="2" placeholder={mode === 'search' ? '输入关键词，例如「报销」' : '输入你的问题'}
            value={draft} onChange={e => write(e.target.value)} onCompositionEnd={() => { compositionEnd.current = performance.now() }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && performance.now() - compositionEnd.current > 20) {
                e.preventDefault()
                send()
              }
            }}/>
          <div className="controls" ref={row}>
            <label><Icon name="search"/><select aria-label="工作模式" value={mode} onChange={e => setMode(e.target.value)}>
              {Object.entries(modes).map(([key, name]) => <option key={key} value={key} disabled={!(session?.modes ?? ['search']).includes(key)}>{name}</option>)}
            </select></label>
            <div><small>{mode === 'search' ? '本地检索' : '调用在线模型 · 可能计费'}</small>
              <button className="primary square" aria-label={busy ? '停止等待' : '发送'} disabled={!busy && !draft.trim()}
                onClick={() => busy ? active.current?.abort() : send()}><Icon name={busy ? 'stop' : 'send'}/></button>
            </div>
          </div>
        </div>
        {!current && mode !== 'run' && <div className="tips">{['差旅报销', '休假申请'].map(q =>
          <button key={q} onClick={() => { write(q); input.current.focus() }}><Icon name="book"/>{q}</button>)}</div>}
      </div>
    </main>
    <div className="hint">{mode === 'search' ? '仅检索当前账号可见的资料' : '每次独立请求，请核实模型输出'} · Shift + Enter 换行</div>
    {login && <Login onConnect={s => { connect(s); showLogin(false); input.current.focus() }} onClose={() => showLogin(false)}/>}
  </Frame>
}
createRoot(document.getElementById('root')).render(<Workbench/>)
