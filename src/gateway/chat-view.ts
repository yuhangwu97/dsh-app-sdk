import type { ConversationAnswers, ConversationQuestion, ConversationTurn, QuestionField } from './conversation-types.js'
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
[data-dsh-chat] [data-question] { display:grid; width:min(100%,440px); gap:12px; margin:6px 0; padding:16px; background:#f8fbfa }
[data-dsh-chat] [data-question] label { display:grid; gap:4px; min-width:0; font:14px/1.5 system-ui,sans-serif }
[data-dsh-chat] [data-question] [data-confirm] { display:flex; align-items:center; gap:8px }
[data-dsh-chat] [data-question] :is(select,textarea,input:not([type=checkbox])) { font:inherit; padding:8px; border-radius:8px; border:1px solid #b8ceca; min-width:0; width:100%; background:white; color:inherit }
[data-dsh-chat] [data-question] textarea:focus-visible { outline:2px solid var(--accent) }
[data-dsh-chat] [data-question] button[type=button] { margin-left:6px; background:transparent; color:var(--accent) }
[data-dsh-chat] [data-question] button[type=button]:enabled:hover { background:#e5f5f0 }
`

const progress = {
  processing: '正在处理…',
  'knowledge.search': '正在查询资料…',
  'tool.start': '正在调用工具',
  'tool.result': '工具已返回',
  'text.delta': '正在生成预览…',
}

function mountCards<Node>(h: ElementFactory<Node>, parts: Node[], components: ChatProps['components'], cards?: readonly ChatCard[]) {
  if (components) cards?.forEach(({ tool, data }, i) => {
    if (!Object.hasOwn(components, tool)) return
    const component = components[tool]
    if (typeof component !== 'function') return
    // Let the framework mount a local component (including hooks). Never treat a server string as a tag.
    const mount = h as unknown as (type: typeof component, props: ChatCard & { key: string }) => Node
    parts.push(mount(component, { key: 'card-' + i, tool, data }))
  })
}

function questionField<Node>(h: ElementFactory<Node>, field: QuestionField, canUpload: boolean) {
  const { type, label, required, options } = field
  // Prefix names to avoid collisions with native form properties and methods.
  const attrs = { name: 'field-' + field.name, required, 'aria-label': label }
  if (type === 'confirm')
    return h('label', { key: field.name, 'data-confirm': '' }, h('input', { ...attrs, type: 'checkbox', value: 'true' }), label)
  const caption = label + (required ? ' *' : '')
  if (type === 'file') {
    const control = h('input', { ...attrs, type, disabled: !canUpload })
    return canUpload ? h('label', { key: field.name }, caption, control)
      : h('label', { key: field.name }, caption, control, h('small', {}, '未配置附件上传，请联系业务系统管理员。'))
  }
  if (type === 'select' || type === 'multiselect') {
    const items = (options ?? []).map(o => h('option', { key: o.value, value: o.value }, o.label))
    if (type === 'select') items.unshift(h('option', { key: '', value: '' }, '请选择'))
    return h('label', { key: field.name }, caption, h('select', { ...attrs, multiple: type === 'multiselect' }, ...items))
  }
  return h('label', { key: field.name }, caption, type === 'textarea'
    ? h('textarea', { ...attrs, rows: 3, maxLength: 2048 })
    : h('input', { ...attrs, type, maxLength: 2048 }))
}

function questionForm<Node>(
  h: ElementFactory<Node>, chat: Chat, turnId: string, question: ConversationQuestion, uploadFile: ChatProps['uploadFile'],
) {
  const canUpload = typeof uploadFile === 'function'
  const missingUpload = !canUpload && question.fields.some(f => f.type === 'file' && f.required)
  const disabled = chat.isLoading || Boolean(chat.conversationError)
  function onSubmit(event: Event) {
    event.preventDefault()
    if (disabled || missingUpload) return
    const files = new Map<string, File>()
    const values = new FormData(event.currentTarget as HTMLFormElement)
    const answers: ConversationAnswers = Object.create(null)
    for (const field of question.fields) {
      const entries = values.getAll('field-' + field.name)
      if (field.type === 'file') {
        const file = entries[0]
        if (file && typeof file !== 'string' && file.name) files.set(field.name, file)
        continue
      }
      const list = entries.filter((value): value is string => typeof value === 'string' && value !== '')
      if (list.length) answers[field.name] = field.type === 'multiselect' ? list : list[0]
    }
    chat.answer?.(turnId, answers, question.id, canUpload && files.size ? { files, uploadFile } : undefined)
  }
  return h('form', { key: 'question-' + question.id, 'data-question': '', autoComplete: 'off', 'aria-label': question.title, onSubmit },
    h('strong', {}, question.title),
    ...question.fields.map(field => questionField(h, field, canUpload)),
    ...(chat.uploadError ? [h('small', { role: 'alert' }, '附件上传失败，回答尚未提交。请检查文件后重试。')] : []),
    h('div', {},
      h('button', { type: 'submit', disabled: disabled || missingUpload }, '提交回答'),
      h('button', { type: 'button', disabled, onClick: () => chat.cancelTurn?.(turnId) }, '取消填写')))
}

const statusLabels = {
  running: '正在处理…', pending_approval: '待审批', rejected: '审批未通过',
  cancelled: '已取消', failed: '处理失败', completed: '已完成', waiting_input: '请补充信息',
}

function persistentMessages<Node>(h: ElementFactory<Node>, chat: Chat, turn: ConversationTurn, props: ChatProps) {
  const { id, status, text, question } = turn
  const parts = [h('small', {}, '助手 · ' + statusLabels[status])]
  if (text && text !== question?.title && text !== statusLabels[status]) parts.push(h('div', {}, text))
  mountCards(h, parts, props.components, turn.cards)
  for (const { id, revision } of turn.citations ?? [])
    parts.push(h('small', { 'data-citation': '' }, `来源 · ${id} · 版本 ${revision}`))
  if (question) parts.push(questionForm(h, chat, id, question, props.uploadFile))
  if (status === 'pending_approval')
    parts.push(h('small', {}, '由有权限的审批人处理，审批进度将自动更新。'))
  if (status === 'running')
    parts.push(h('button', { type: 'button', disabled: chat.isLoading, onClick: () => chat.cancelTurn?.(id) }, '取消任务'))
  return [
    h('div', { key: 'user-' + id, 'data-message': 'user' }, h('div', {}, turn.input)),
    h('div', { key: 'assistant-' + id, 'data-message': 'assistant', 'data-status': status }, ...parts),
  ]
}

function message<Node>(h: ElementFactory<Node>, item: ChatMessage, components: ChatProps['components']) {
  const attrs = { key: item.id, 'data-message': item.role }
  if (item.role === 'user') return h('div', attrs, h('div', {}, item.text))
  const parts = [h('small', {}, '助手')]
  switch (item.status) {
    case 'completed':
      parts.push(h('div', {}, item.text))
      mountCards(h, parts, components, item.cards)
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
  const blocked = Boolean(chat.turns && (chat.isLoading || chat.conversationError ||
    chat.turns.some(t => ['running', 'pending_approval', 'waiting_input'].includes(t.status))))
  const rows = chat.turns
    ? chat.turns.flatMap(turn => persistentMessages(h, chat, turn, props))
    : chat.messages.map(item => message(h, item, props.components))
  if (chat.conversationError) rows.push(h('small', { key: 'error', role: 'alert' },
    '会话同步中断 · ' + chat.conversationError + '。请刷新进度查询原单，无需重发。'))
  if (chat.turns && chat.isLoading) rows.push(h('small', { key: 'busy', role: 'status' }, '正在同步…'))
  const content = rows.length ? rows : [h('div', { 'data-empty': '' },
    h('strong', {}, props.welcome ?? '今天有什么可以帮你？'),
    ...(props.suggestions ?? []).map((text, i) =>
      h('button', { key: i, type: 'button', disabled: blocked, onClick: () => chat.send(text) },
        text, h('span', { 'aria-hidden': 'true' }, '↗'))))]
  return h('section', { 'data-dsh-chat': '', 'aria-label': title },
    h('style', { nonce: props.nonce }, styles),
    h('div', { 'data-bar': '' },
      h('span', { 'data-mark': '', 'aria-hidden': 'true' },
        h('svg', { width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none' },
          h('path', { stroke: 'currentColor', d: 'M3 4h14v10H9l-4 3v-3H3zM6 8h8M6 11h5' }))),
      h('strong', {}, title),
      chat.turns
        ? h('button', { type: 'button', disabled: chat.isLoading, onClick: chat.refresh }, '刷新进度')
        : h('button', {
          type: 'button', disabled: chat.isLoading || (!chat.messages.length && !chat.input),
          onClick: chat.clear, title: '仅清除当前页面的消息与草稿',
        }, '清空显示')),
    h('div', { ref, role: 'log', 'aria-label': '对话记录', 'aria-live': 'polite' }, ...content),
    h('form', { onSubmit: (event: Event) => { event.preventDefault(); chat.send() } },
      h('textarea', {
        rows: 2, disabled: blocked, maxLength: chat.turns ? 4096 : undefined, value: chat.input, 'aria-label': '消息', placeholder: props.placeholder ?? '输入消息…',
        [inputEvent]: (event: Event) => chat.setInput((event.currentTarget as HTMLTextAreaElement).value),
        [inputEvent === 'onChange' ? 'onKeyDown' : 'onKeydown']: (event: KeyboardEvent & { nativeEvent?: KeyboardEvent }) => {
          if (event.key !== 'Enter' || event.shiftKey || (event.nativeEvent ?? event).isComposing || event.keyCode === 229) return
          event.preventDefault()
          chat.send()
        },
      }),
      chat.isLoading && !chat.turns
        ? h('button', { key: 'stop', type: 'button', onClick: chat.stop }, '停止')
        : h('button', { key: 'send', type: 'submit', disabled: blocked || !chat.input.trim() }, '发送')))
}
