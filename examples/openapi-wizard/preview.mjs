// Run demo.mjs --ui after selecting listOrders:id,status with --ui. No browser or payment service.
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createReactUI, createVueUI } from '../../orders-ui/ui.mjs'

export async function preview(rows) {
  const options = {
    labels: { id: '订单号', status: '状态', actions: '操作' },
    actions: {
      listOrders: {
        label: '查看申请', confirm: '提交申请',
        onConfirm: row => console.log('Preview only', row.id),
      },
    },
  }
  const { tables } = createReactUI(React, options)
  const { forms } = createVueUI(Vue, options)
  console.log('React:', renderToStaticMarkup(React.createElement(tables.listOrders, { rows })))
  if (rows.length) console.log('Vue:', await renderToString(Vue.h(forms.listOrders, { data: rows[0] })))
}
