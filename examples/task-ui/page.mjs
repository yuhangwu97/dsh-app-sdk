import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { createTaskClient, createReactChat } from '@yuhangwu97/dsh-app-sdk/client'

const tasks = createTaskClient({ baseURL: location.origin, token: () => 'demo' })
const { useDshTask } = createReactChat(React)
const h = React.createElement
const labels = { queued: '排队中', running: '正在查询', completed: '已完成',
  cancelled: '已取消', failed: '查询失败', pending_approval: '待审批' }

function Progress({ taskId }) {
  const { state, text, error, reconnect, cancel } = useDshTask({ tasks, taskId, readResult: true })
  const [warning, notify] = React.useState('')
  const active = state && ['queued', 'running'].includes(state.status)
  return h(React.Fragment, null,
    h('small', null, '任务号 · ' + taskId),
    h('p', null, h('strong', null, error || (state ? labels[state.status] : '正在读取状态…'))),
    text && h('p', null, text),
    warning && h('p', null, warning),
    error && h('button', { onClick: reconnect }, '重新查询'),
    active && h('button', { onClick: () => location.reload() }, '刷新并继续查看'),
    active && h('button', { onClick: () => cancel().catch(() => notify('取消未确认，请刷新查看。')) }, '取消任务'),
    !active && h('a', { href: '/' }, '返回首页'))
}

function Page() {
  const [id, show] = React.useState(location.hash.slice(1))
  const [sending, lock] = React.useState(false)
  const [error, notify] = React.useState('')
  if (id) return h(Progress, { taskId: id })
  async function start() {
    lock(true)
    const taskId = crypto.randomUUID()
    history.replaceState(null, '', '#' + taskId)
    try {
      await tasks.start({ taskId, input: '订单 A41 适用哪条退货政策？' })
      show(taskId)
    } catch {
      notify('未确认提交结果，请刷新按原任务号查询。')
    }
  }
  return h(React.Fragment, null, h('p', null, error || '任务在后台运行。页面刷新不会重新提交。'),
    h('button', { disabled: sending, onClick: start }, '开始查询'))
}
createRoot(document.querySelector('#task')).render(h(Page))
