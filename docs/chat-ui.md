# React 与 Vue 聊天组件

使用[前端任务恢复和取消](task-client.md)，刷新后可用任务号查看进度。v0.6.0 新增 [followApproval](task-client.md#followapproval)，可在审批后继续查看原单结果。

已有 [createClient](composed-app.md#createclient) 的页面可以直接挂载 `DshChat`，或用 `useDshChat` 自建消息列表和输入框。从 `@yuhangwu97/dsh-app-sdk/client` 或[独立客户端](light-client.md)导入框架工厂，传入宿主使用的框架。单独使用 HTTP 客户端无需安装 React 或 Vue。框架工厂从 [SDK v0.4.0](quickstart.zh-CN.md) 开始提供。

## 本地体验

在 [`main` 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/main) 根目录用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）执行以下命令。已有依赖时可以跳过第一步。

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

## 会话恢复与动态表单

**v0.6.0 新增。** 网关和客户端均升级到 v0.8.0，可直接运行[订单退款示例](refund.md)。服务端在预设应用中配置 `conversations` 并挂载 `app.handler`。客户端将 `persist` 设为 `true`，传入当前用户可访问的稳定 `thread`，省略 `query`。若未开启持久模式，组件继续使用原来的流式请求和本地消息。

```ts
const client = createClient({
  mode: 'app', baseURL: '/ai', token: getSessionToken, cards: true,
})
const chatProps = { client, thread: 'returns-A41', persist: true, intervalMs: 1000 }
```

React 使用 `<DshChat {...chatProps} />`，Vue 使用 `<DshChat v-bind="chatProps" />`。要在填写阶段同时展示订单卡片，按下文的[业务卡片](#业务卡片)配置 `components`。挂载时组件按线程读取服务端历史，后续进度在原消息内更新。轮询间隔默认 1000 毫秒，允许 250 至 60000 毫秒。

| 阶段 | 组件行为 |
| --- | --- |
| `running` | 显示服务端已保存的进度或公开文本。点击「取消任务」向服务器提出取消请求 |
| `waiting_input` | 显示单行文本、多行文本、单选、多选、日期、确认框或单文件上传。提交时携带本次问题编号。刷新会丢弃尚未提交的草稿 |
| `pending_approval` | 等待另一位获权用户审批。原申请人可以刷新进度，不能在聊天窗口代为审批 |
| `completed`、`rejected`、`cancelled`、`failed` | 展示最新授权结果，停止轮询。业务写入以服务端回执为准 |

自定义界面调用 `useDshChat(chatProps)`，读取 `chat.turns` 中的原始轮次、问题、卡片、引用与状态。默认流式模式的 `chat.messages` 保持原类型。调用 `chat.answer?.(turn.id, answers, turn.question.id)` 回答当前问题，`chat.cancelTurn?.(turn.id)` 取消正在运行或等待填写的轮次，`chat.refresh?.()` 只读同步。网络失败时只重试读取，最多退避四次。若 `chat.conversationError` 仍有值，先查询原单，避免重复提交。

直接使用 `client.conversations` 的应用可预先生成 `turnId` 并交给 `send(thread, input, { turnId })`。发送与回答的确认都会重新读取当前已保存的轮次：`send` 可能在 Agent 完成前返回 `running`，客户端应继续用 `read(thread)` 轮询；`answer` 与逐轮 `authorize` 看到完整的当前轮次（已保存的问题、卡片、引用等），并发完成时确认返回最新存储状态。若回复丢失，用 `read(thread)` 查回同一轮。提交回答时调用 `answer(thread, turn.id, answers, { questionId: turn.question.id })`。多选值是字符串数组，勾选确认框传 `'true'`，空的可选字段省略。独立审批页面使用审批人自己的客户端，调用 `review(thread, turnId, decision, { owner })`，其中 `owner` 是申请人标识，决策为 `approve`、`reject` 或按回执核对的 `reconcile`。审批页不会收到申请人的会话历史。

可用 `const { threads } = await client.conversations.list()` 读取当前身份获权的最近 32 个会话标识。选择后传给 `thread`，只读恢复时无需调用 `send`。HTTP 请求与返回字段见[会话契约](conversations.openapi.json)。

### 业务附件

每个 `file` 字段只能选择一个文件。将下面的 `uploadFile` 传给 `DshChat`，由宿主的附件服务负责鉴权、文件类型和大小限制、上传与清理。点击「提交回答」时，组件先调用宿主服务，成功后只把返回的附件引用随回答提交给 SDK。引用须为非空字符串，最多 256 个字符。不要传文件内容、Base64、数据网址或访问凭据。业务服务在使用引用时必须再次检查附件归属及当前访问权限。

```ts
const uploadFile: ChatProps['uploadFile'] = async (file, ctx) => {
  const { thread, turnId, questionId, field, signal } = ctx
  const receipt = await attachments.upload(file, { thread, turnId, questionId, field, signal })
  return receipt.reference
}
```

`ChatProps` 从 SDK 的 `/client` 入口按类型导入，`attachments` 由宿主提供。未配置上传函数时文件框禁用，并显示提示。必填附件不可跳过。上传失败时不提交回答，页面保留表单供手动重试。宿主应按问题与字段识别重复上传并清理未采用的附件。

组件不向浏览器持久存储写入令牌、表单或历史。注销或切换账号时请卸载组件并更换客户端。页面关闭、`stop()` 和 `clear()` 仅停止本地同步，均不会撤销已提交的业务操作。跨进程重启恢复依赖服务端持久存储和有效的业务授权。会话历史和发送给模型的记忆分别管理。

## 业务卡片

业务卡片从 v0.5.0 开始提供。v0.4.0 客户端仍可显示文本和引用。按本页的本地体验启动服务，点击订单查询，展开「查看计算依据」。React 和 Vue 使用[同一个订单组件](../examples/chat-ui/order-card.mjs)，展示工具确认的签收天数和退货期限。申请退款时只有审批提示。

**服务端决定可以公开的字段。** 在[组合应用](composed-app.md)中按工具名声明白名单。下面的 `getOrder` 是已做授权、返回 `{ id, elapsed, period }` 的查询工具。宿主提供会话配置和 `canReadOrder`，返回前按当前用户和订单再次检查展示权限。

```ts
const app = await createApp({
  ...config, tools: [getOrder],
  cards: {
    getOrder: {
      fields: ['id', 'elapsed', 'period'],
      authorize: (who, data) => typeof data.id === 'string' && canReadOrder(who, data.id),
    },
  },
})
```

**客户端注册本地函数组件。** 用上文创建的 `DshChat`，并让组合客户端请求卡片。轻量版客户端也支持同一写法。

```tsx
import { createClient, type ChatCard } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken, cards: true })
const OrderCard = ({ data }: ChatCard) =>
  typeof data.id === 'string' ? <strong>订单 {data.id}</strong> : null

function Orders() {
  return <DshChat client={client} components={{ getOrder: OrderCard }} />
}
```

Vue 3 将 `OrderCard` 改为 `({ data }: ChatCard) => typeof data.id === 'string' ? Vue.h('strong', '订单 ' + data.id) : null`，在模板中传入 `:components="{ getOrder: OrderCard }"`。若启用记忆，同时传入 `thread`。自建视图可以在已完成的助手消息中读取 `message.cards`。

- 只允许注册已配置且无需审批的业务工具。工具输出必须是 JSON 对象。每张卡片选择 1 至 16 个不同的顶层字段，值限字符串（至多 1024 个 UTF-16 码元）、有限数字、布尔值或 `null`。名称以英文字母开头，仅含字母、数字、下划线，最多 64 字符，保留 `constructor`、`prototype`、`toJSON`。
- 每轮最多收集前 8 张有效候选卡片。需有当轮工具回执且 `authorize` 明确返回 `true` 才能展示。字段缺失、格式不符、权限回调拒绝或抛错时省略对应卡片。未注册本地组件时只显示原文本和引用。组件自身仍需核对字段类型。不要将数据拼成 HTML 或展开为 DOM 属性。
- 进程内 `app.run`、`app.generate` 与 `run.finish` 可返回 `cards`。HTTP 仅当请求包含 `X-DSH-App-Cards: 1` 时启用，`cards: true` 会自动设置它。JSON 和 SSE 最终结果共用[协议](composed.openapi.json)，进度事件不传卡片。该请求头不能替代鉴权。
- 卡片只控制展示字段。仍须在工具中限制模型可读的数据，并为每项实际操作单独鉴权。金额、期限等业务规则由宿主核算。
