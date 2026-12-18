import type { AppEvent } from '../gateway/app-events.js'

// Self-contained so the debugger works offline without exposing any local asset paths.
function inspector(key: string) {
  const get = (id: string) => document.getElementById(id)!
  const input = get('input') as HTMLTextAreaElement
  const run = get('run') as HTMLButtonElement
  const stop = get('stop') as HTMLButtonElement
  let active: AbortController | undefined
  const set = (id: string, value: string | number) => { get(id).textContent = String(value) }
  const labels = {
    'run.start': '开始运行', 'knowledge.search': '检索知识', 'tool.start': '调用工具',
    'tool.result': '工具返回', 'text.delta': '收到文本', 'usage': '用量统计',
    'citation': '引用来源', 'run.finish': '运行完成', 'run.error': '运行失败',
    'approval.required': '等待审批',
  }
  function record(ms: number, event: AppEvent) {
    set('time', ms + ' ms')
    const list = get('events')
    const last = list.lastElementChild
    if (event.type === 'text.delta' && last?.getAttribute('data-kind') === event.type) {
      last.lastElementChild!.textContent = ms + ' ms'
    } else {
      const row = document.createElement('li')
      row.dataset.kind = event.type
      const detail = 'name' in event ? event.name : event.type === 'citation'
        ? event.citation.id + ' · v' + event.citation.revision : event.type
      for (const value of [labels[event.type], detail, ms + ' ms']) {
        const cell = document.createElement('span')
        cell.textContent = value
        row.append(cell)
      }
      list.append(row)
      if (list.children.length > 200) list.firstElementChild?.remove()
      list.scrollTop = list.scrollHeight
    }
    if (event.type === 'text.delta') get('answer').append(event.text)
    if (event.type === 'usage') {
      set('tokens', event.usage?.totalTokens ?? '—')
      set('calls', event.modelCalls)
    }
    if (event.type === 'run.finish') set('answer', event.result.text)
    if (event.type === 'run.error') set('answer', event.code)
    if (event.type === 'approval.required') set('answer', event.result.approval.message)
    const done = ['run.finish', 'approval.required', 'run.error'].includes(event.type)
    if (done) set('status', labels[event.type])
    return done
  }
  stop.onclick = () => active?.abort()
  get('form').onsubmit = async e => {
    e.preventDefault()
    if (active || !input.value.trim()) return
    const controller = active = new AbortController()
    run.disabled = input.disabled = true
    stop.disabled = false
    for (const id of ['time', 'calls', 'tokens']) set(id, '—')
    set('events', '')
    set('answer', '')
    set('status', '运行中')
    try {
      const res = await fetch('/run', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Debug-Key': key },
        body: JSON.stringify({ input: input.value }),
      })
      if (!res.ok || !res.body) {
        set('status', res.status === 409 ? '已有任务运行中' : '请求失败 · ' + res.status)
        return
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let pending = ''
      let terminal = false
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const lines = (pending + value).split('\n')
        pending = lines.pop()!
        for (const line of lines) {
          const { ms, event } = JSON.parse(line)
          terminal = record(ms, event)
        }
      }
      if (!terminal) throw Error()
    } catch {
      set('status', controller.signal.aborted ? '已停止' : '连接中断')
      set('answer', '')
    } finally {
      active = undefined
      run.disabled = input.disabled = false
      stop.disabled = true
    }
  }
}

export function debugPage(token: string, nonce: string, demo: boolean) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH · 本地调试器</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f4f6f5;color:#173331;font:15px/1.65 system-ui,sans-serif}
header{background:#102f30;color:white}nav,main{max-width:1110px;margin:auto;padding:0 5%}
nav,footer,h2{display:flex;align-items:center;justify-content:space-between;gap:12px}nav{height:64px}
nav b{font:700 19px monospace;letter-spacing:1px}nav span{color:#a2e5ce;font-size:13px}
h1{font-size:28px;letter-spacing:-.5px;margin:36px 0 4px}p{color:#556c6b;margin:0 0 22px}
article{display:grid;grid-template-columns: 1fr 1.23fr;gap:20px}
section{min-width:0;background:white;padding:24px;border:1px solid #dbe3e0;border-radius:16px}
h2,label{margin:0 0 14px;font-weight:650;font-size:16px;display:flex}h2 span{font-size:13px;color:#087058}
textarea{display:block;resize:vertical;width:100%;border:1px solid #c6d4d1;min-height:108px;border-radius:10px;padding:14px;font:inherit;color:inherit}
button{font:inherit;font-weight:600;border:0;background:#086956;color:white;cursor:pointer;border-radius:9px;padding:9px 21px}
button:hover{filter:brightness(1.1)}button:disabled{opacity:.45;cursor:default}#stop{background:#e8eeeb;color:#294440}
footer{justify-content:flex-end;margin:13px 0 22px}form{border-bottom:1px solid #e2e9e6;margin-bottom:20px}
#answer{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.9}#answer:empty:before,ol:empty:before{content:attr(data-empty);font-size:14px;color:#677b78}
aside{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}aside div{padding:12px;background:#eff6f3;border-radius:9px;color:#46655d;font-size:12px}
strong{display:block;font:600 17px/1.8 monospace;color:#163f36}ol{list-style:none;margin:13px 0 0;padding:0;max-height:52vh;overflow:auto}
li{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:12px;border-bottom:1px solid #eef2f1;padding:11px 0;font-size:14px}
li span:first-child:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:#189273;margin-right:9px}
li[data-kind="run.error"] span:before{background:#c24437}li span+span{color:#5d7472;font:12px monospace;overflow-wrap:anywhere}
@media(max-width:800px){article{grid-template-columns:1fr}section{padding:16px}main{padding-bottom:20px}h1{margin-top:18px}strong{font-size:14px}}
</style><header><nav><b>DSH / DEV</b><span>● &nbsp;${demo ? '离线示例' : '本地模块'}</span></nav></header>
<main><h1>本地调试器</h1><p>${demo ? '使用固定的订单 A41 和退货政策，查看工具调用、知识引用和模拟用量。' : '请求将交给本地模块执行，可能调用真实模型和业务工具。'}</p>
<article><section><form id="form"><label for="input">用户问题</label><textarea id="input" required maxlength="4096" placeholder="输入调试问题">${demo ? '订单 A41 还能退货吗？' : ''}</textarea>
<footer><button id="stop" type="button" disabled>停止</button><button id="run">运行应用</button></footer></form>
<h2>回复<span id="status" role="status">等待运行</span></h2><div id="answer" data-empty="运行后在这里查看回复"></div></section>
<section><h2>事件时间线</h2><aside><div>耗时<strong id="time">—</strong></div><div>模型调用<strong id="calls">—</strong></div><div>Tokens<strong id="tokens">—</strong></div></aside>
<ol id="events" data-empty="等待第一个运行事件"></ol></section></article></main>
<script nonce="${nonce}">(${inspector.toString()})("${token}")</script></html>`
}
