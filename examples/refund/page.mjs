import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { createClient, createReactChat } from '@yuhangwu97/dsh-app-sdk/client'
import { createReactUI } from './generated/ui.mjs'

const manager = location.pathname === '/review'
const token = () => manager ? 'demo-manager' : 'demo-customer'
const client = createClient({ mode: 'app', baseURL: location.origin, token, cards: true })
const thread = 'returns'
const root = createRoot(document.querySelector('#app'))
const h = React.createElement
const link = document.querySelector('#switch')
link.href = manager ? '/' : '/review'
link.textContent = manager ? '返回顾客会话 →' : '进入主管审批 →'
document.querySelector('h1').textContent = manager ? '退款审核' : '订单退款'
document.querySelector('#intro').textContent = manager
  ? '请核对金额和原因。提交结果不明时，核对原单即可，无须重复审批。'
  : '选择订单、填写原因，待主管审批后即可在本页查看回执。'

if (!manager) {
  const { DshChat } = createReactChat(React)
  let revision = 0
  const { components } = createReactUI(React, {
    labels: { id: '订单号', status: '订单状态' },
    actions: { getOrder: {
      label: '申请退款', confirm: '填写退款信息',
      async onConfirm(row) {
        await client.conversations.send(thread, '申请退款 ' + row.id)
        render()
      },
    } },
  })
  function render() {
    root.render(h(DshChat, { key: ++revision, client, components, thread, persist: true, intervalMs: 500,
      title: '顾客 · 林女士', welcome: '需要退哪一笔订单？', suggestions: ['帮我申请退款'] }))
  }
  render()
} else {
  function Request({ row }) {
    const [state, setState] = React.useState('')
    async function decide(decision) {
      setState('正在处理…')
      try {
        await client.conversations.review(thread, row.turnId, decision, { owner: 'lin' })
        setState('已处理，请返回顾客会话核对结果。')
      } catch { setState('未确认，请刷新顾客会话核对原单状态。') }
    }
    return h('article', { className: 'review' },
      h('header', {}, h('strong', {}, '订单 ' + row.id), h('strong', {}, '¥' + row.amount)),
      h('p', {}, '申请人 林女士 · ' + row.reason),
      h('button', { disabled: !!state, onClick: () => decide('approve') }, '通过退款'),
      h('button', { disabled: !!state, 'data-secondary': '', onClick: () => decide('reject') }, '拒绝申请'),
      h('button', { disabled: state === '正在处理…', 'data-secondary': '', onClick: () => decide('reconcile') }, '核对原单'),
      h('small', { role: 'status' }, state))
  }
  const response = await fetch('/inbox', { headers: { Authorization: 'Bearer ' + token() } })
  const rows = await response.json()
  root.render(rows.length
    ? rows.map(row => h(Request, { key: row.turnId, row }))
    : h('p', { className: 'review' }, '暂无申请。请在顾客会话显示等待审批后刷新本页。'))
}
