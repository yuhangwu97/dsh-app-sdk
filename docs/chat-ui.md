# React 与 Vue 聊天组件

已有 [createClient](composed-app.md#createclient) 的页面可以直接挂载 `DshChat`，或用 `useDshChat` 自建消息列表和输入框。两个入口都从 `@yuhangwu97/dsh-app-sdk/client` 导入，传入宿主使用的框架。单独使用 HTTP 客户端无需安装 React 或 Vue。框架工厂从 [SDK v0.4.0](quickstart.zh-CN.md) 开始提供。

## 本地体验

在仓库根目录用 Node.js 24.9+ 执行以下命令。已有依赖时可以跳过第一步。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/chat-ui/server.mjs
```

打开 [React 示例](http://127.0.0.1:4318/react) 或 [Vue 示例](http://127.0.0.1:4318/vue)。端口占用时通过 `PORT` 修改。两个页面共用[本地服务](../examples/chat-ui/server.mjs)，使用合成会话和脚本模型，演示数据只在本机进程内保存。服务仅绑定回环地址，无需模型密钥。请勿输入真实资料。

| 操作 | 可观察结果 |
| --- | --- |
| 点选「订单 A41 还能退货吗？」 | 看到查询进度，随后显示剩余 4 天及来源 `returns#p1`、版本 7 |
| 继续询问退货期限 | 复用本页的 `thread`，回复会提到上次咨询。示例只保存固定的咨询摘要 |
| 查询期间点「停止」 | 本轮停止接收，下一次可继续发送 |
| 输入「申请退款」 | 看到待审批提示和申请号。示例未开放审批及实际付款 |
| 输入 `/error` | 服务拒绝斜杠命令，显示 `INVALID_INPUT` |

「清空显示」仅清除浏览器里当前组件的消息和草稿。示例刷新页面会生成新的 `thread`。停止服务按 Ctrl+C。

## DshChat

浏览器使用可信的同源网关和当前业务会话。以下两个片段假设服务端已配置 `memory`，宿主提供当前用户的 `thread` 与稳定的 `client`。若服务端未启用记忆，省略 `thread`。在浏览器入口创建客户端，`getSessionToken` 由宿主实现，每次调用读取当时有效的业务会话。

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
```

### React 18+

在组件函数外调用一次工厂。完整入口见 [react.mjs](../examples/chat-ui/react.mjs)。

```tsx
import * as React from 'react'
import { createReactChat, type ChatOptions } from '@yuhangwu97/dsh-app-sdk/client'

const { DshChat, useDshChat } = createReactChat(React)

export function Support({ client, thread }: ChatOptions) {
  return <DshChat client={client} thread={thread} title="订单助手"
    suggestions={['如何申请退货？', '退货需要准备哪些材料？']} />
}
```

### Vue 3

在 `setup` 中使用组合函数时，传入响应式对象或属性 getter，确保会话变更可被观察。完整入口见 [vue.mjs](../examples/chat-ui/vue.mjs)。

```vue
<script setup lang="ts">
import * as Vue from 'vue'
import { createVueChat, type ChatOptions } from '@yuhangwu97/dsh-app-sdk/client'

const props = defineProps<ChatOptions>()
const { DshChat, useDshChat } = createVueChat(Vue)
</script>

<template>
  <DshChat :client="props.client" :thread="props.thread" title="订单助手"
    :suggestions="['如何申请退货？', '退货需要准备哪些材料？']" />
</template>
```

两个组件都支持 `title`、`welcome`、`placeholder`、`suggestions` 和样式标签的 `nonce`。可在外层容器设置 CSS 变量 `--dsh-chat-height`。回车发送，Shift+回车换行。所有消息、引用和审批摘要都按纯文本渲染。

## useDshChat

在 React 组件或 Vue 的 `setup` 内调用 `const chat = useDshChat({ client, thread })`。每个调用、每个 `DshChat` 实例都持有独立状态。为同一个窗口选择一种方式即可。Vue 返回响应式对象，直接访问 `chat.messages` 等属性可保持响应性。

| 字段或方法 | 用法 |
| --- | --- |
| `chat.input`、`chat.setInput(text)` | 读取和更新本地草稿 |
| `chat.send()`、`chat.send(text)` | 发送草稿或指定文本。同步返回是否启动一轮，空白或有请求在途时返回 `false`。成功启动会清空草稿 |
| `chat.isLoading`、`chat.stop()` | 判断是否正在接收，取消本轮并丢弃未确认预览 |
| `chat.clear()` | 取消本轮并清空本地显示，服务端记忆仍由宿主管理 |
| `chat.messages` | 顺序展示 `id`、`role`、`text`。当 `role === 'assistant'` 时按下表处理 `status` |

| 助手消息状态 | 展示及业务处理 |
| --- | --- |
| `streaming` | 显示 `progress`、可选 `tool` 和临时文本。仅允许公开预览的应用可启用服务端 `publicText` |
| `completed` | 展示已确认文本和 `citations`。通过 `result` 读取当前模式支持的用量或工具回执。查看资料原文时再次验权 |
| `pending_approval` | 展示摘要与 `result.runId`，交给[宿主审批流程](tool-approval.md#appresume)。不代用户审批，不重复提交 |
| `error` | 展示 `code` 和可选 `requestId`，需要时按原单查询业务结果 |
| `stopped` | 已停止接收。取消和断线都不会撤销已发出的业务操作 |

`client`、`thread` 或 `query` 变化会切换到空白对话并停止旧请求，卸载也会取消接收。登录身份或租户切换时更换客户端实例，或使用独立的组件 `key` 重新挂载。仅更换令牌回调的返回值不会清除本地消息。浏览器只传当前问题和允许的选项，服务端决定保存哪些历史、授予哪些权限。不要把模型密钥、审批凭据或原始工具数据带到前端。

组合模式可在配置知识源时传入固定检索词 `query`。已有单操作客户端也可以接入，`chat` 必传 `thread`，`ask` 可传 `query`，`run`、`lookup` 均省略这两个字段。单操作接口只提供处理状态和最终结果，详细契约见[应用事件](runtime-events.md)。
