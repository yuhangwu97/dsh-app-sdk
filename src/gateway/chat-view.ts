import type { ChatCard } from './app-events.js'
import type { Chat, ChatMessage, ChatProps } from './chat.js'

export type ElementFactory<Node> = (
  tag: string, attrs: Record<string, unknown>, ...children: (string | NoInfer<Node>)[]
) => Node

const styles = `
[data-dsh-chat] {
  --ink:#172c32; --accent:#006958; --muted:#566e72; --line:#dbe5e4;
  width:100%; height:var(--dsh-chat-height,min(640px,85dvh)); min-height:260px;
  display:flex; flex-direction:column; overflow:hidden; text-align:left;
  color:var(--ink); background:#fff; border:1px solid var(--line); border-radius:20px;
  font:15px/1.6 system-ui,sans-serif; overflow-wrap:anywhere; color-scheme:light;
}
[data-dsh-chat], [data-dsh-chat] * { box-sizing:border-box }
[data-dsh-chat] button { font:inherit; font-size:14px; border:0; cursor:pointer; background:none; color:var(--accent); padding:6px 10px; border-radius:10px }
[data-dsh-chat] button:disabled { opacity:.5; cursor:default }
[data-dsh-chat] button:enabled:hover { background:#e5f5f0 }
[data-dsh-chat] button:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
[data-dsh-chat] [data-bar] { display:flex; align-items:center; gap:10px; padding:14px 18px; border-bottom:1px solid var(--line) }
[data-dsh-chat] [data-bar] strong { flex:1; font-size:16px }
[data-dsh-chat] [data-mark] { border-radius:11px; background:var(--accent); padding:7px; color:white; display:flex }
[data-dsh-chat] [role=log] { flex:1; overflow:auto; padding:20px; overscroll-behavior:contain; scrollbar-width:thin }
[data-dsh-chat] [data-empty] { display:flex; flex-direction:column; justify-content:center; align-items:flex-start; gap:12px; min-height:100%; max-width:380px; margin:auto }
[data-dsh-chat] [data-empty] strong { font-size:clamp(20px,4vw,26px); line-height:1.4; margin-bottom:6px }
[data-dsh-chat] [data-empty] button { width:100%; display:flex; justify-content:space-between; text-align:left; padding:12px 15px; border:1px solid var(--line) }
[data-dsh-chat] [data-message] { display:flex; flex-direction:column; align-items:flex-start; gap:5px; margin-bottom:18px; white-space:pre-wrap }
[data-dsh-chat] [data-message=user] { align-items:flex-end }
[data-dsh-chat] [data-message=user] div { max-width:90%; background:#e6f4f0; border-radius:14px 14px 3px 14px; padding:9px 14px }
[data-dsh-chat] small { color:var(--muted); font:12px/1.55 system-ui,sans-serif }
[data-dsh-chat] [data-citation] { background:#f1f5f5; padding:3px 8px; border-radius:6px }
[data-dsh-chat] [data-status=pending_approval] { border-left:3px solid #d79217; padding-left:12px }
[data-dsh-chat] [data-status=error] { color:#992e25 }
[data-dsh-chat] form { display:flex; align-items:flex-end; gap:8px; margin:0 14px 14px; padding:10px; border:1px solid #b8ceca; border-radius:16px }
[data-dsh-chat] form:focus-within { border-color:var(--accent); box-shadow:0 0 0 3px #00776412 }
[data-dsh-chat] textarea { min-width:0; flex:1; background:none; resize:none; color:inherit; padding:5px; font:16px/1.5 system-ui,sans-serif; border:0; outline:none }
[data-dsh-chat] form button { color:white; background:var(--accent); padding:9px 16px; font-weight:600 }
[data-dsh-chat] form button:enabled:hover { background:#004f42 }
`

const progress = {
  processing: '正在处理…',
  'knowledge.search': '正在查询资料…',
  'tool.start': '正在调用工具',
  'tool.result': '工具已返回',
  'text.delta': '正在生成预览…',
}

function message<Node>(h: ElementFactory<Node>, item: ChatMessage, components: ChatProps['components']) {
  const attrs = { key: item.id, 'data-message': item.role }
  if (item.role === 'user') return h('div', attrs, h('div', {}, item.text))
  const parts = [h('small', {}, '助手')]
  switch (item.status) {
    case 'completed':
      parts.push(h('div', {}, item.text))
      if (components) item.cards?.forEach(({ tool, data }, i) => {
        if (!Object.hasOwn(components, tool)) return
        const component = components[tool]
        if (typeof component !== 'function') return
        // Let the framework mount a local component (including hooks). Never treat a server string as a tag.
        const mount = h as unknown as (type: typeof component, props: ChatCard & { key: string }) => Node
        parts.push(mount(component, { key: 'card-' + i, tool, data }))
      })
      item.citations.forEach(({ id, revision }, i) => {
        parts.push(h('small', { key: i, 'data-citation': '' }, `来源 · ${id} · 版本 ${revision}`))
      })
      break
    case 'pending_approval':
      parts.push(h('strong', {}, '待审批'), h('div', {}, item.text),
        h('small', {}, `${item.result.approval.tool} · 申请号 ${item.result.runId}`),
        h('small', {}, '请在业务系统中查看审批进度。'))
      break
    case 'streaming':
      if (item.text) parts.push(h('div', {}, item.text))
      parts.push(h('small', {}, progress[item.progress] + (item.tool ? ' · ' + item.tool : '')))
      break
    case 'error':
      parts.push(h('div', { role: 'alert' }, '未收到有效答复 · ' + item.code),
        h('small', {}, '涉及业务操作时，请先查原单再决定是否重试。'))
      if (item.requestId) parts.push(h('small', {}, '请求号 ' + item.requestId))
      break
    case 'stopped':
      parts.push(h('small', {}, '已停止接收。已提交的业务操作不会随之撤销。'))
      break
  }
  return h('div', { ...attrs, 'data-status': item.status }, ...parts)
}

export function renderChat<Node>(
  h: ElementFactory<Node>, props: ChatProps, chat: Chat, ref: unknown, inputEvent: 'onChange' | 'onInput',
) {
  const title = props.title ?? '对话助手'
  const content = chat.messages.length
    ? chat.messages.map(item => message(h, item, props.components))
    : [h('div', { 'data-empty': '' },
        h('strong', {}, props.welcome ?? '今天有什么可以帮你？'),
        ...(props.suggestions ?? []).map((text, i) =>
          h('button', { key: i, type: 'button', onClick: () => chat.send(text) },
            text, h('span', { 'aria-hidden': 'true' }, '↗'))))]
  return h('section', { 'data-dsh-chat': '', 'aria-label': title },
    h('style', { nonce: props.nonce }, styles),
    h('div', { 'data-bar': '' },
      h('span', { 'data-mark': '', 'aria-hidden': 'true' },
        h('svg', { width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none' },
          h('path', { stroke: 'currentColor', d: 'M3 4h14v10H9l-4 3v-3H3zM6 8h8M6 11h5' }))),
      h('strong', {}, title),
      h('button', {
        type: 'button', disabled: chat.isLoading || (!chat.messages.length && !chat.input),
        onClick: chat.clear, title: '仅清除当前页面的消息与草稿',
      }, '清空显示')),
    h('div', { ref, role: 'log', 'aria-label': '对话记录', 'aria-live': 'polite' }, ...content),
    h('form', { onSubmit: (event: Event) => { event.preventDefault(); chat.send() } },
      h('textarea', {
        rows: 2, value: chat.input, 'aria-label': '消息', placeholder: props.placeholder ?? '输入消息…',
        [inputEvent]: (event: Event) => chat.setInput((event.currentTarget as HTMLTextAreaElement).value),
        [inputEvent === 'onChange' ? 'onKeyDown' : 'onKeydown']: (event: KeyboardEvent & { nativeEvent?: KeyboardEvent }) => {
          if (event.key !== 'Enter' || event.shiftKey || (event.nativeEvent ?? event).isComposing || event.keyCode === 229) return
          event.preventDefault()
          chat.send()
        },
      }),
      chat.isLoading
        ? h('button', { key: 'stop', type: 'button', onClick: chat.stop }, '停止')
        : h('button', { key: 'send', type: 'submit', disabled: !chat.input.trim() }, '发送')))
}
