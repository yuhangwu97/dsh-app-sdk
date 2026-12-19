import type { InboxDecision, InboxEvent, InboxItem, InboxView } from '../contracts/inbox.js'
import { ClientError } from './chat-client.js'
import type { ElementFactory } from './chat-view.js'
import { isInboxRevision, type InboxClient } from './inbox-client.js'

export type InboxProps = {
  client: { inbox: InboxClient }
  /** Change this when switching accounts on a shared client. Never supply a bearer token. */
  userKey?: string
  title?: string
  nonce?: string
}

const labels = {
  pending_approval: '待审批', running: '待核对', completed: '已完成',
  failed: '未完成', rejected: '已拒绝', withdrawn: '已撤回',
}
const actions = { approve: '同意', reject: '拒绝', reconcile: '核对回执', assign: '转交', withdraw: '撤回' }

type View = {
  view: InboxView
  items: InboxItem[]
  cursor?: string
  busy: boolean
  error?: string
  notice?: string
}

/** A fresh store per principal. Reads may be refreshed manually. Decisions are never retried. */
export function inboxController(inbox: InboxClient, initial: 'pending' | 'mine') {
  let state: View = { view: initial, items: [], busy: true }
  const listeners = new Set<() => void>()
  let current: AbortController | undefined
  function emit(next: View) {
    state = next
    for (const listener of listeners) listener()
  }

  async function load(view: InboxView, cursor?: string, notice?: string) {
    if (!listeners.size || current) return
    const { signal } = current = new AbortController()
    emit({ view, items: [], busy: true, notice })
    try {
      const page = await inbox.list({ view, cursor, limit: 20 }, { signal })
      if (!signal.aborted) emit({ ...page, view, busy: false, notice })
    } catch {
      if (!signal.aborted) emit({ view, items: [], busy: false, notice, error: '暂时无法读取，请核对权限后刷新。' })
    } finally {
      if (!signal.aborted) current = undefined
    }
  }

  async function decide(item: InboxItem, decision: InboxEvent['action'], value: string) {
    const view = decision === 'withdraw' ? 'mine' : 'pending'
    if (!listeners.size || current || state.view !== view || !state.items.includes(item)) return
    const { signal } = current = new AbortController()
    emit({ ...state, busy: true, notice: '正在提交…' })
    try {
      const { revision } = item
      if (revision !== undefined && !isInboxRevision(revision)) throw new ClientError('INVALID_RESPONSE')
      const revisionOptions = revision === undefined ? {} : { expectedRevision: revision }
      const writeOptions = { signal, ...revisionOptions }
      const result = decision === 'withdraw' ? await inbox.withdraw(item.runId, writeOptions)
        : decision === 'assign' ? await inbox.assign(item.runId, value.trim(), writeOptions)
        : await inbox.review(item.runId, { decision, comment: value.trim() || undefined, ...revisionOptions }, { signal })
      if (signal.aborted) return
      current = undefined
      void load(view, undefined, [result.runId, decision === 'assign' ? '已转交给 ' + result.assignee : labels[result.status], result.reference].filter(Boolean).join(' · '))
    } catch {
      if (signal.aborted) return
      current = undefined
      emit({ view, items: [], busy: false, error: '操作结果未确认，请刷新并核对原单，避免重复提交。' })
    }
  }

  return {
    load, decide, snapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify)
      if (listeners.size === 1) void load(initial)
      return () => {
        listeners.delete(notify)
        if (!listeners.size) {
          current?.abort()
          current = undefined
        }
      }
    },
  }
}

const styles = `
[data-dsh-inbox] { border:1px solid #dbe5e4; border-radius:16px; color:#172c32; background:#fff; padding:16px; font:14px/1.55 system-ui,sans-serif; text-align:left; overflow-wrap:anywhere }
[data-dsh-inbox] :is(header,footer,form) { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
[data-dsh-inbox] header strong { flex:1; font-size:16px }
[data-dsh-inbox] article { display:grid; gap:6px; border-top:1px solid #dbe5e4; margin-top:12px; padding-top:12px }
[data-dsh-inbox] :is(button,textarea,input) { font:inherit; border:1px solid #b8ceca; border-radius:8px; padding:6px 10px; color:#006958; background:white }
[data-dsh-inbox] :is(textarea,input) { box-sizing:border-box; width:100%; resize:vertical; color:inherit }
[data-dsh-inbox] button, [data-dsh-inbox] summary { cursor:pointer }
[data-dsh-inbox] button:is([aria-pressed=true],[data-primary]) { background:#006958; border-color:#006958; color:white }
[data-dsh-inbox] button:disabled { cursor:default; opacity:.55 }
[data-dsh-inbox] :is(button,summary,textarea):focus-visible { outline:2px solid #006958; outline-offset:2px }
[data-dsh-inbox] small { color:#566e72; font-size:13px }
[data-dsh-inbox] [data-overdue], [data-dsh-inbox] [role=alert] { color:#992e25 }
[data-dsh-inbox] [role=status] { color:#006958 }
[data-dsh-inbox] footer { margin-top:12px }
`

function describe(event: InboxEvent) {
  return [new Date(event.at).toLocaleString(), event.user, event.role, actions[event.action], event.assignee, event.comment]
    .filter(Boolean).join(' · ')
}

export function renderInbox<Node>(
  h: ElementFactory<Node>, props: InboxProps, state: View, store: ReturnType<typeof inboxController>,
) {
  const { view, items, busy, error, notice, cursor } = state
  const mine = view === 'mine'
  const title = props.title ?? (mine ? '我的申请' : '审批中心')
  const tab = (target: InboxView, label: string) => h('button', {
    type: 'button', disabled: busy, 'aria-pressed': view === target, onClick: () => store.load(target),
  }, label)
  const row = (item: InboxItem) => {
    const button = (decision: InboxDecision['decision']) => h('button', {
      type: 'button', disabled: busy, 'data-primary': decision === 'reject' ? undefined : '',
      onClick: (event: Event) => {
        const form = (event.currentTarget as HTMLButtonElement).form!
        void store.decide(item, decision, String(new FormData(form).get('comment') ?? ''))
      },
    }, item.canResume && decision === 'approve' ? '继续执行' : actions[decision])
    const pending = item.status === 'pending_approval'
    return h('article', { key: item.runId },
      h('strong', {}, item.message),
      h('small', {}, [item.tool, '申请人 ' + item.owner, new Date(item.createdAt).toLocaleString()].join(' · ')),
      h('small', {}, '单号 ' + item.runId),
      h('div', { 'data-overdue': item.overdue ? '' : undefined },
        [item.canResume ? '已批准，待执行' : labels[item.status], item.stage, item.assignee, item.overdue && '已超时', item.reference && '回执 ' + item.reference]
          .filter(Boolean).join(' · ')),
      ...(item.history.length ? [h('details', {}, h('summary', {}, '处理记录'),
        ...item.history.map((event, key) => h('div', { key }, describe(event))))] : []),
      ...(pending && mine ? [h('details', {}, h('summary', {}, '撤回申请'),
        h('button', { type: 'button', disabled: busy, onClick: () => store.decide(item, 'withdraw', '') }, '确认撤回'))] : []),
      ...(pending && view === 'pending' ? [h('details', {}, h('summary', {}, '转交审批'),
        h('form', { onSubmit: (event: Event) => {
          event.preventDefault()
          const target = new FormData(event.currentTarget as HTMLFormElement).get('assignee')
          if (typeof target === 'string' && target.trim()) void store.decide(item, 'assign', target)
        } }, h('input', { name: 'assignee', required: true, maxLength: 256, disabled: busy,
          placeholder: '接收人账号', 'aria-label': '接收人账号' }),
        h('button', { type: 'submit', disabled: busy }, '确认转交')))] : []),
      ...(view === 'pending' && (pending || item.status === 'running')
        ? [h('form', { onSubmit: (event: Event) => event.preventDefault() },
            h('textarea', { name: 'comment', rows: 1, maxLength: 2048, disabled: busy,
              placeholder: '审批意见（选填）', 'aria-label': '审批意见' }),
            ...(pending ? [button('approve'), button('reject')] : [button(item.canResume ? 'approve' : 'reconcile')]))] : []))
  }
  return h('section', { 'data-dsh-inbox': '', 'aria-label': title, 'aria-busy': busy },
    h('style', { nonce: props.nonce }, styles),
    h('header', {}, h('strong', {}, title), ...(mine ? [] : [tab('pending', '待处理'), tab('handled', '已处理')]),
      h('button', { type: 'button', disabled: busy, onClick: () => store.load(view) }, '刷新')),
    ...(notice || busy ? [h('p', { role: 'status' }, notice ?? '读取中…')] : []),
    ...(error ? [h('p', { role: 'alert' }, error)] : []),
    ...items.map(row),
    ...(!busy && !error && !items.length ? [h('p', {}, cursor ? '本页没有可见记录' : '暂无记录')] : []),
    ...(cursor ? [h('footer', {}, h('button', { type: 'button', disabled: busy,
      onClick: () => store.load(view, cursor) }, '下一页'))] : []))
}
