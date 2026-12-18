import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

// Synthetic bearer accepted only by this loopback example.
export const props = {
  client: createClient({ mode: 'app', cards: true, baseURL: '/', token: () => 'offline-demo' }),
  thread: crypto.randomUUID(),
  query: '退货期限',
  title: '订单助手',
  welcome: '想了解订单 A41 的售后政策？',
  placeholder: '输入问题，或输入「申请退款」查看审批提示',
  suggestions: ['订单 A41 还能退货吗？', '为订单 A41 申请退款'],
}
