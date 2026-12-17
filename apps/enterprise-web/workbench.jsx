import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AppFrame } from '@deepseek-ai/dsh-client-ui-layout/src/client/AppFrame.tsx'
import { SIDEBAR_AUTO_COLLAPSE, SIDEBAR_MIN, SIDEBAR_MAX } from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts'
import hero from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/HeroShell.module.css'
import { observeControlRow } from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/control-row-layout.ts'
import { formatMessageClock } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/message-chrome.ts'
import { Mark, Icon, Visual, Tasks, Context, Dialog, Finder, modes, historyLimit } from './workspace.jsx'
import './theme.css'

// Bind the Harness shell to this tab. Keep the native drawer, rail and resize handles.
function Frame({ sidebar, panel, children }) {
  const [layoutInfo, set] = useState({ viewportWidth: innerWidth, sidebar: 264, rightbar: 300, narrowExpanded: false })
  const actions = useMemo(() => ({
    setViewportWidth: viewportWidth => set(s => s.viewportWidth === viewportWidth ? s : { ...s, viewportWidth }),
    setSidebar: width => set(s => ({ ...s, sidebar: Math.max(SIDEBAR_MIN, Math.min(width, SIDEBAR_MAX)) })),
    setRightbar: width => set(s => ({ ...s, rightbar: Math.max(300, Math.min(width, s.viewportWidth * .36)) })),
    toggleSidebar: () => set(s => s.viewportWidth < SIDEBAR_AUTO_COLLAPSE
      ? { ...s, narrowExpanded: !s.narrowExpanded }
      : { ...s, sidebar: s.sidebar ? 0 : 264 }),
  }), [])
  const toggle = <button className="square" aria-label="切换侧栏" onClick={actions.toggleSidebar}><Icon name="menu"/></button>
  return <AppFrame actions={actions} useStore={select => select({ layoutInfo: { ...layoutInfo, rightbarShown: !!panel, rightbarTrack: !!panel } })}
    useSessions={select => select({ byId: {} })} usePanelInfo={select => select({ activePanelId: null })}
    useFoldedLandscape={select => select(false)} t={() => '企业工作台'}
    renderSlot={(slot, info) => {
      if (slot === 'sidebar') return sidebar(toggle, info.collapsed && !info.drawer,
        () => { if (info.drawer) actions.toggleSidebar() })
      if (slot === 'rightbar') return panel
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
      if (response.ok) {
        const { modes, tools = [], chapters = [], skills = [] } = await response.json()
        return onConnect({ token, modes, tools, chapters, skills })
      }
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

function Citation({ hit, inspect }) {
  return <button className="citation" onClick={() => inspect(hit)}><Icon name="file"/>来源 · {hit.id}<Icon name="next"/></button>
}

function Result({ item, inspect }) {
  const { mode, query, time, result, error } = item
  const clock = formatMessageClock(time, (_, d) => [d.y, d.m, d.d].join('/'))
  return <article>
    <div className="bubble">{query}</div>
    <h3><Mark/>{modes[mode]}<small>{clock}</small></h3>
    {error ? <p role="alert">{error}</p> : !result ? <p>正在处理…</p> :
      mode === 'search' ? result.length ? result.map(hit =>
        <section key={hit.id + hit.revision}><p>{hit.text}</p><Citation hit={hit} inspect={inspect}/></section>
      ) : <p>没有找到可见的段落，试试更短的关键词。</p> :
      mode === 'ask' ? <><p>{result.answer}</p>{result.citations.map(hit =>
        <Citation key={hit.id + hit.revision} hit={hit} inspect={inspect}/>)}</> :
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
  const [wide, setWide] = useState(innerWidth >= 1190)
  const [openPanel, setPanel] = useState(innerWidth >= 1190)
  const [tab, setTab] = useState('知识库')
  const [detail, inspect] = useState(null)
  const [finding, find] = useState(false)
  const active = useRef()
  const input = useRef()
  const row = useRef()
  const log = useRef()
  const compositionEnd = useRef(0)
  const current = history.find(h => h.id === thread)
  useEffect(() => observeControlRow(row.current), [])
  useEffect(() => {
    const width = matchMedia('(min-width:1190px)')
    function resize() { setWide(width.matches); setPanel(width.matches) }
    function key(e) {
      if (document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        find(true)
      }
    }
    width.addEventListener('change', resize)
    window.addEventListener('keydown', key)
    return () => {
      width.removeEventListener('change', resize)
      window.removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [current])
  function disconnect() {
    active.current?.abort()
    active.current = null
    setBusy(false)
    inspect(null)
    find(false)
    connect(null)
    save([])
    select(null)
    write('')
    setMode('search')
  }
  function open(id, close = () => {}) {
    inspect(null)
    select(id)
    write('')
    close()
    input.current.focus()
  }
  async function send(value = draft, selected = mode) {
    const query = value.trim()
    if (!query || active.current) return
    if (!session) return showLogin(true)
    const id = thread ?? crypto.randomUUID()
    const item = { query, mode: selected, time: Date.now() }
    const updated = { id, items: [...(current?.items ?? []), item] }
    save(previous => [updated, ...previous.filter(h => h.id !== id)].slice(0, historyLimit))
    select(id)
    write('')
    setBusy(true)
    const controller = new AbortController()
    active.current = controller
    const body = selected === 'run' ? { input: query } : selected === 'ask' ? { query, question: query } : { query }
    function finish(change) {
      save(previous => previous.map(h => h.id !== id ? h :
        { id, items: h.items.map(i => i === item ? { ...i, ...change } : i) }))
    }
    try {
      const response = await fetch('/v1/' + selected, {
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

  function view(name, hit = null) {
    setTab(name)
    inspect(hit)
    setPanel(true)
  }
  function setWorkMode(key) {
    if (key !== 'search' && !session) return showLogin(true)
    if (key !== 'search' && !session.modes.includes(key)) return view('工具')
    setMode(key)
    if (!wide) setPanel(false)
    input.current.focus()
  }
  function choose(title) {
    setWorkMode('search')
    write(title)
    if (!session) showLogin(true)
    else if (!active.current) send(title, 'search')
  }
  const panel = openPanel && <Context key={session ? 'connected' : 'offline'} session={session} tab={tab} history={history}
    switchTab={view} close={() => setPanel(false)} detail={detail} inspect={inspect}
    login={() => showLogin(true)} choose={choose} useMode={setWorkMode}/>
  const sidebar = (toggle, rail, close) => <aside className={rail ? 'rail' : ''}>
    <div className="brand">{!rail && <><span><Mark/></span>DSH <strong>Workspace</strong></>}{toggle}</div>
    <button className="new" aria-label="新建对话" onClick={() => open(null, close)}><Icon name="add"/>{!rail && '新建对话'}</button>
    <div className="navlinks">
      {[
        ['search', '搜索对话', () => find(true)],
        ['book', '知识库', () => view('知识库')],
        ['plug', '工具中心', () => view('工具')],
      ].map(([icon, name, action]) => <button key={name} title={name} aria-label={name} onClick={() => { close(); action() }}>
        <Icon name={icon}/>{!rail && <>{name}{icon === 'search' && <kbd>⌘ K</kbd>}</>}
      </button>)}
    </div>
    {!rail && <>
      <div className="label">最近对话</div>
      <nav>{history.map(h => <button key={h.id} aria-current={h.id === thread} onClick={() => open(h.id, close)}>
        <Icon name="chat"/><span>{h.items[0].query}</span>
      </button>)}
      {!history.length && <p>暂无对话记录</p>}</nav>
      <a href="/NOTICE.txt" target="_blank" rel="noreferrer">DeepSeek Harness <Icon name="arrow"/></a>
      <button className="account" onClick={() => { close(); session ? disconnect() : showLogin(true) }}>
        <span><Icon name="user"/></span><div>{session ? '本地操作者' : '连接工作台'}<small>{session ? '点击断开会话' : '本机工作空间'}</small></div><Icon name={session ? 'logout' : 'next'}/>
      </button>
    </>}
  </aside>

  return <Frame sidebar={sidebar} panel={wide && panel}>
    <header>
      <div><Icon name="grid"/><span>工作空间</span><Icon name="next"/><b>智能助手</b></div>
      <div>
        <button className={session ? 'online' : 'connect'} onClick={() => session ? disconnect() : showLogin(true)}>
          {session ? '断开连接' : '连接工作台'}
        </button>
        <button className="square" title="工作上下文" aria-label="工作上下文" aria-expanded={openPanel} onClick={() => setPanel(!openPanel)}><Icon name="panel"/></button>
      </div>
    </header>
    <main className={current ? 'conversation' : hero.root + ' welcome'}>
      {current && <div className="log" role="log" ref={log}>{current.items.map((item, i) =>
        <Result key={i} item={item} inspect={hit => view('知识库', hit)}/>)}</div>}
      <div className={hero.stack}>
        {!current && <div className="intro">
          <Visual/>
          <div className="eyebrow"><Icon name="spark"/>DEEPSEEK HARNESS</div>
          <h1 className={hero.headline}>今天想处理什么？</h1>
          <p>{mode === 'search' ? '查找企业资料，了解业务流程。' : mode === 'ask' ? '基于可见资料生成回答并列出引用。' : '调用已授权的业务工具。'}</p>
        </div>}
        <div className="composer">
          <textarea ref={input} aria-label="问题" maxLength={4000} rows="2" placeholder={mode === 'search' ? '输入关键词，搜索企业手册…' : '输入你的问题…'}
            value={draft} onChange={e => write(e.target.value)} onCompositionEnd={() => { compositionEnd.current = performance.now() }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && performance.now() - compositionEnd.current > 20) {
                e.preventDefault()
                send()
              }
            }}/>
          <div className="controls" ref={row}>
            <div className="modes" role="group" aria-label="工作模式">
              {Object.entries(modes).map(([key, name]) => {
                const locked = key !== 'search' && !session?.modes.includes(key)
                return <button key={key} aria-pressed={key === mode} onClick={() => setWorkMode(key)}
                  title={locked ? '连接工作台并在服务端开启在线模型' : name}>
                  <Icon name={{ search: 'search', ask: 'book', run: 'spark' }[key]}/>{name}{locked && <Icon name="lock"/>}
                </button>
              })}
            </div>
            <button className="primary square" aria-label={busy ? '停止等待' : '发送'} disabled={!busy && !draft.trim()}
              onClick={() => busy ? active.current?.abort() : send()}><Icon name={busy ? 'stop' : 'send'}/></button>
          </div>
        </div>
        <div className="hint"><span><Icon name="lock"/>{mode === 'search' ? '本地检索 · 不调用模型' : '独立请求 · 在线模型可能计费'}</span><span>Shift + Enter 换行</span></div>
        {!current && <Tasks key={session ? 'local' : 'starter'} chapters={session?.chapters} choose={choose}/>}
      </div>
    </main>
    {openPanel && !wide && <Dialog title="工作上下文" close={() => setPanel(false)}>{panel}</Dialog>}
    {finding && <Finder history={history} open={open} close={() => find(false)}/>}
    {login && <Login onConnect={s => { connect(s); showLogin(false); input.current.focus() }} onClose={() => showLogin(false)}/>}
  </Frame>
}
createRoot(document.getElementById('root')).render(<Workbench/>)
