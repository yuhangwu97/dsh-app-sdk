import { useState, useEffect, useMemo, useRef } from 'react'

export const modes = { search: '知识检索', ask: '知识问答', run: '智能体' }
export const historyLimit = 30

const icons = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  usage: 'M3 3v18h18M8 16v-5m5 5V5m5 11V8',
  list: 'M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9',
  panel: 'M3 4h18v16H3zM15 4v16',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M9 5l7 7-7 7',
  arrow: 'M5 19 19 5M6 5h13v13',
  back: 'M20 12H4m7-7-7 7 7 7',
  refresh: 'M4 10a8 8 0 0 1 14-4l2 3m0-6v6h-6M20 14a8 8 0 0 1-14 4l-2-3m0 6v-6h6',
  spark: 'M10 4Q9 13 2 13q7 0 8 9 1-9 8-9-7 0-8-9ZM19 2v6M16 5h6',
  ticket:'M4 4h16v6a2 2 0 0 0 0 4v6H4v-6a2 2 0 0 0 0-4zM14 4v3m0 4v2m0 4v3',
  calc:'M5 2h14v20H5zM9 6h6M9 11h1m4 0h1M9 15h1m4 0h1M9 18h1m4 0h1',
  calendar:'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4m-8 8h2m4 0h2',
  wallet:'M3 6h18v14H3zM4 6l12-4v4m5 5h-7v5h7M17 13.5h.2',
  screen:'M3 4h18v13H3zM12 17v4m-5 0h10',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 6 0 0 1 16 0',
  logout:'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  plug:'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  key:'M14 12a6 6 0 1 0-2-2l-9 9v3h4v-3h3z',
  menu: 'M3 5h18v14H3z M9 5v14',
  add: 'M12 5v14M5 12h14',
  send: 'M12 20V4M5 11l7-7 7 7',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0M15 15l6 6',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  chat: 'M21 13a6 6 0 0 1-6 6H9l-5 3v-5a6 6 0 0 1-2-4V9a6 6 0 0 1 6-6h7a6 6 0 0 1 6 6z',
  stop: 'M6 6h12v12H6z',
}
export function Icon({ name }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>
}
export function Mark() {
  return <svg className="mark" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M6 7h16a17 17 0 0 1 0 34H6l8-9h8a8 8 0 0 0 0-16h-8z" fill="currentColor"/>
    <path d="M6 17l12 7-12 7z" fill="#74acff"/>
  </svg>
}

// The stacked planes echo the SDK mark and the layers of the host application.
export function Visual() {
  return <svg className="visual" viewBox="0 0 288 162" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="plane" x2=".86" y2="1"><stop stopColor="#96d5ff"/><stop offset=".5" stopColor="#477eff"/><stop offset="1" stopColor="#2845eb"/></linearGradient>
      <linearGradient id="edge"><stop stopColor="#527bff"/><stop offset=".52" stopColor="#1234db"/><stop offset="1" stopColor="#659fff"/></linearGradient>
      <radialGradient id="shine"><stop stopColor="#70a8ff" stopOpacity=".54"/><stop offset="1" stopColor="#7bb4ff" stopOpacity="0"/></radialGradient>
      <path id="facet" d="M85 60Q78 56 85 52L147 19Q154 15 161 19L223 52Q230 56 223 60L161 93Q154 97 147 93Z"/>
      <pattern id="iso" width="52" height="28" patternUnits="userSpaceOnUse"><path d="M0 0 52 28M0 28 52 0" stroke="#99b7fc" strokeWidth=".6" opacity=".55"/></pattern>
    </defs>
    <ellipse cx="155" cy="103" rx="134" ry="57" fill="url(#shine)"/>
    <path d="M0 92 153 10l135 72v30l-95 50H89L0 115Z" fill="url(#iso)"/>
    {[45,24,0].map((y,i) => <g key={y} transform={'translate(0 '+y+')'} opacity={[.48,.77,1][i]}>
      <path d="M81.5 56v10q0 2 4 5l61 33q8 4 15 0l62-33q4-2 4-5V56" fill="url(#edge)"/>
      <use href="#facet" fill={i===2?'url(#plane)':'#c7e5ff'} stroke="#fff" strokeWidth="1.5"/>
      <use href="#facet" transform="translate(15.4 5.6) scale(.9)" stroke="white" opacity=".35"/>
    </g>)}
    <g transform="matrix(1.18 -.63 1.18 .63 95 56)" fill="white">
      <path d="M6 7h16a17 17 0 0 1 0 34H6l8-9h8a8 8 0 0 0 0-16h-8zM6 17l12 7-12 7z"/>
    </g>
    {[[43,86],[251,55],[73,123],[238,119]].map(([x,y],i) =>
      <g key={x} transform={'translate('+x+' '+y+') scale('+(i<2?1:.6)+')'}>
        <path d="M0 1v-34" stroke="#85adff" strokeDasharray="3 3"/>
        <ellipse rx="8" ry="4" fill="#8dafff" opacity=".6"/>
        <path d="M-8-35l8-4 8 4v10l-8 4-8-4z" fill="url(#plane)"/>
        <path d="M-8-35l8-4 8 4-8 4z" fill="#b6d6ff"/>
      </g>)}
  </svg>
}

export function Dialog({ title, close, children }) {
  const ref = useRef()
  useEffect(() => { ref.current.showModal() }, [])
  return <dialog ref={ref} onCancel={close} aria-label={title}>
    <div className="between"><h2>{title}</h2><button className="square" aria-label="关闭" onClick={close}><Icon name="close"/></button></div>
    {children}
  </dialog>
}

export function Finder({ history, open, close }) {
  const [term, find] = useState('')
  const matches = history.filter(h => h.items.some(i => i.query.toLowerCase().includes(term.toLowerCase().trim())))
  return <Dialog title="搜索对话" close={close}>
    <input autoFocus aria-label="搜索对话记录" placeholder="输入问题中的关键词…" value={term} onChange={e => find(e.target.value)}/>
    <div className="matches">{matches.map(h =>
      <button key={h.id} onClick={() => { open(h.id); close() }}><Icon name="chat"/>{h.items[0].query}</button>)}
      {!matches.length && <p>{history.length ? '没有匹配的对话' : '在这里搜索当前页面的对话记录。'}</p>}
    </div>
  </Dialog>
}

const shortcuts = {
  '差旅报销': ['wallet', '查看发票提交时限'], '休假申请': ['calendar', '了解请假办理流程'],
  '办公设备': ['screen', '查询设备申领要求'], '远程办公': ['screen', '查看远程办公规定'],
  '会议室预订': ['calendar', '查看预订步骤'], '采购流程': ['wallet', '了解采购审批条件'],
}
export function Tasks({ chapters, choose }) {
  const [offset, set] = useState(0)
  const entries = chapters?.length ? chapters.map(c => c.title) : Object.keys(shortcuts)
  return <div className="tasks">
    <div className="between"><h3>快捷任务</h3>
      {entries.length > 3 && <button onClick={() => set((offset + 3) % entries.length)}><Icon name="refresh"/>换一组</button>}
    </div>
    <div className="cards">{entries.slice(0,3).map((_,i) => {
      const title = entries[(i + offset) % entries.length]
      const [icon, sub] = shortcuts[title] ?? ['book', '检索手册相关内容']
      return <button key={i} onClick={() => choose(title)}>
        <span className="tile"><Icon name={icon}/></span><span><b>{title}</b><small>{sub}</small></span><Icon name="arrow"/>
      </button>
    })}</div>
  </div>
}

const tools = [
  ['search', 'book', '知识检索', '检索当前会话可见的手册原文，不调用模型。'],
  ['ask', 'spark', '知识问答', '根据检索片段生成带引用的回答。在服务端配置模型并设置 DSH_LIVE_MODEL=1。'],
  ['calc', 'calc', '计算器', '使用 dsh-calc-tool 计算表达式。审核插件并配置 DSH_TRUST_CALC=1。'],
  ['ticket_status', 'ticket', '工单查询', '查询已授权的工单。配置只读服务和 DSH_ENABLE_TICKETS=1。'],
  ['todo_write', 'list', '任务规划', '创建和更新本轮任务清单，下一轮不会保留。审核插件并设置 DSH_TRUST_TODO=1。'],
]

// Derive counts from retained successes only. A missing usage report has no token value.
function summarize(history) {
  const counts = { search: 0, ask: 0, run: 0 }
  const receipts = new Map()
  let calls = 0, reported = 0, input = 0, output = 0, total = 0
  for (const thread of history) {
    for (const { mode, result, error } of thread.items) {
      if (error || result == null) continue
      counts[mode]++
      if (mode !== 'run') continue
      calls += result.modelCalls
      for (const name of result.receipts) receipts.set(name, (receipts.get(name) ?? 0) + 1)
      if (result.usage) {
        reported++
        input += result.usage.inputTokens
        output += result.usage.outputTokens
        total += result.usage.totalTokens
      }
    }
  }
  return { counts, calls, receipts, reported, input, output, total }
}

const number = new Intl.NumberFormat('zh-CN')
function Usage({ history, useMode }) {
  const { counts, calls, receipts, reported, input, output, total } = useMemo(() => summarize(history), [history])
  const requests = counts.search + counts.ask + counts.run
  if (!requests) return <div className="locked"><Icon name="usage"/><b>暂无用量记录</b>
    <p>完成一次检索、问答或智能体请求后，在这里查看统计。</p>
    <button onClick={() => useMode('search')}>切换到知识检索 <Icon name="arrow"/></button></div>
  return <div className="usage">
    <div className="usage-summary">
      <div className="between"><h3><Icon name="usage"/>成功请求</h3><b>{number.format(requests)} 次</b></div>
      <svg viewBox={'0 0 ' + requests + ' 1'} preserveAspectRatio="none" aria-hidden="true">
        <rect className="search" width={counts.search} height="1"/>
        <rect className="ask" x={counts.search} width={counts.ask} height="1"/>
        <rect className="run" x={counts.search + counts.ask} width={counts.run} height="1"/>
      </svg>
      <dl>{Object.entries(modes).map(([key, label]) => <div className="between" key={key}>
        <dt><i className={key}/>{label}</dt><dd>{number.format(counts[key])} 次</dd>
      </div>)}</dl>
    </div>
    {counts.run > 0 && <>
      <h3>智能体用量</h3>
      <dl>
        <div className="between"><dt>模型调用</dt><dd>{number.format(calls)} 次</dd></div>
        {reported > 0 && <>
          <div className="between"><dt>输入</dt><dd>{number.format(input)} tokens</dd></div>
          <div className="between"><dt>输出</dt><dd>{number.format(output)} tokens</dd></div>
        </>}
        <div className="between"><dt>已报告总量</dt><dd>{reported ? number.format(total) + ' tokens' : '未统计'}</dd></div>
      </dl>
      {reported < counts.run && <p>有 {counts.run - reported} 次智能体请求未返回 Token 用量。</p>}
    </>}
    {counts.ask > 0 && <p>知识问答未返回模型调用次数和 Token 用量，未计入模型统计。</p>}
    {counts.run > 0 && <>
      <h3>业务工具回执</h3>
      {receipts.size ? <dl>{Array.from(receipts, ([name, count]) =>
        <div className="between" key={name}><dt>{name}</dt><dd>{number.format(count)} 次</dd></div>)}</dl>
        : <p>暂无业务工具回执。</p>}
    </>}
    <p>仅统计本次连接在当前页面保留的最近 {historyLimit} 个对话。刷新或断开后清空。</p>
  </div>
}

export function Context({ session, history, tab, switchTab, close, detail, inspect, login, choose, useMode }) {
  const [filter, setFilter] = useState('')
  const chapters = session?.chapters ?? []
  const show = chapters.filter(c => (c.title + c.text).toLowerCase().includes(filter.trim().toLowerCase()))
  return <div className="context">
    <div className="between context-head"><h3><Icon name="layers"/>工作上下文</h3>
      <button className="square" aria-label="收起工作上下文" onClick={close}><Icon name="close"/></button>
    </div>
    <div className="tabs">{['知识库', '工具', '用量'].map(name =>
      <button key={name} aria-pressed={tab === name} onClick={() => switchTab(name)}>{name}</button>)}</div>
    <div className="context-scroll" key={tab}>
      {tab === '知识库' && (detail ? <>
        <button className="return" onClick={() => inspect(null)}><Icon name="back"/>返回资料目录</button>
        <div className="source"><span className="tile"><Icon name="file"/></span><h3>{detail.title || detail.id}</h3>
          {detail.text ? <p>{detail.text}</p> : <p>该引用仅返回标识与版本，请在知识库中核对原文。</p>}
          {detail.revision && <details><summary>引用版本</summary><small>{detail.revision}</small></details>}
          {detail.title && <button className="primary" onClick={() => choose(detail.title)}><Icon name="search"/>检索相关内容</button>}
        </div>
      </> : <>
        <div className="folder"><div className="folder-art"/><div><b>企业手册</b><small>handbook.md</small></div></div>
        {!session ? <div className="locked"><Icon name="lock"/><b>连接后查看资料</b><p>使用本地会话令牌，访问授权范围内的手册与引用。</p>
          <button onClick={login}>连接工作台 <Icon name="arrow"/></button></div> : <>
          <input aria-label="搜索资料" placeholder="筛选手册内容…" value={filter} onChange={e => setFilter(e.target.value)}/>
          <div className="label">手册目录 · {show.length}</div>
          {show.map((chapter,i) => <button className="chapter" key={i} onClick={() => inspect(chapter)}>
            <Icon name="file"/><span>{chapter.title}</span><Icon name="next"/></button>)}
          {!show.length && <p>{chapters.length ? '没有符合条件的资料。' : '暂无章节预览，可使用关键词检索。'}</p>}
        </>}
      </>)}
      {tab === '工具' && <div className="tool-list">
        {tools.map(([key, icon, name, info]) => {
          const enabled = session?.modes.includes(key) || session?.tools.includes(key)
          return <details key={key}><summary><span className="tile"><Icon name={icon}/></span>{name}
            <small className={enabled ? 'enabled' : ''}>{!session ? '未连接' : enabled ? '已启用' : '未启用'}</small></summary>
            <p>{info}</p>{enabled && <button onClick={() => useMode(key === 'ask' || key === 'search' ? key : 'run')}>切换到对应模式 <Icon name="arrow"/></button>}
          </details>
        })}
        <p>此处显示服务端配置。实际调用请查看每轮结果。</p>
        {session?.skills?.length > 0 && <section className="skills">
          <h3>已启用的指令技能</h3>
          <ul>{session.skills.map(name => <li key={name}>{name}</li>)}</ul>
          <p>技能提供任务说明，不授予工具权限。</p>
        </section>}
      </div>}
      {tab === '用量' && (session ? <Usage history={history} useMode={useMode}/> :
        <div className="locked"><Icon name="usage"/><b>连接后查看用量</b>
          <p>查看成功请求、智能体用量和业务工具回执。</p>
          <button onClick={login}>连接工作台 <Icon name="arrow"/></button></div>)}
    </div>
    <div className="context-foot"><Icon name="lock"/>{session ? '当前会话 · 本地存储已关闭' : '等待连接 · 仅限本机'}</div>
  </div>
}
