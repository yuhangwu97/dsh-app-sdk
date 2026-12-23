# 在原会话完成一笔订单退款

本页使用 [v0.8.0 退款示例](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.8.0/examples/refund)。已有应用可继续使用 v0.5.0 接口。启用会话恢复和审批回执时，网关安装 [SDK v0.8.0](quickstart.zh-CN.md)，前端使用同版的 `/client` 入口或[独立轻量客户端](light-client.md)。

## 本地运行

在仓库根目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。示例仅监听本机，使用脚本模型驱动 DeepSeek Harness，订单、身份和退款均为模拟数据。无需密钥，不会发生资金变动。请勿输入真实资料。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/refund/server.mjs
```

打开[顾客会话](http://127.0.0.1:4321/)。可通过 `PORT` 改端口。演示页提供两种身份，生产系统必须使用各自的登录会话。

| 操作 | 预期结果 |
| --- | --- |
| 点击「帮我申请退款」，刷新页面 | 工具追问订单号，仍可选择 A41 和 A42。请在本次运行的 180 秒内回答 |
| 选择 A41 并提交，展开「申请退款」，点击「填写退款信息」 | 生成的卡片只显示订单号、状态和操作。表单显示服务端核定的 ¥299 |
| 刷新，选择「商品破损」，勾选确认并提交 | 待填表单可以恢复。未提交的输入需重新填写。后台任务提交审批，刷新后仍显示待审批 |
| 点击「进入主管审批」，核对后通过，再返回顾客会话 | 原申请更新为「已退款 ¥299 · 订单 A41 · 回执 RET-A41-1」。刷新仍可查到，原订单操作卡片隐藏 |
| 再申请 A42，主管选择「拒绝申请」 | 原申请显示「申请已拒绝」，无新增退款 |

按 Ctrl+C 停止服务。用 `node examples/refund/server.mjs --lost-reply` 重新启动，重复 A41 流程。服务会在模拟入账后丢失响应。通过后顾客看到「正在核对原单回执」，主管回到审批页点击「核对原单」，顾客再看同一条消息。终端中 A41 的入账记录应只有一笔。

![原单核对后，顾客看到 A41 退款金额与回执](assets/refund-receipt.png)

## createApp

[服务端完整实现](../examples/refund/server.mjs)将业务适配器交给同一个预设应用。以下片段假设宿主已经提供登录校验、模型、工具、权限策略和可共享存储。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'customer-service', name: 'returns', tenant: 'shop',
  authenticate, model, storage: store,
  extensions: { tools: [chooseOrder, getOrder, refund] },
  cards: { getOrder: { fields: ['id', 'status'], authorize: canReadOrder } },
  conversations: { authorize, reviewer, prepare },
  approvals: { name: 'refund', version: '1', store },
  tasks: { scheduler, readResult },
})
await app.listen(4321)
```

也可将 `app.handler` 挂到已有 Node 服务。它提供 `POST /v1/app`，按配置增加 `/v1/tasks` 与 `/v1/conversations`。退出时调用 `await app.close()`，自行管理的 HTTP 服务由宿主关闭。原有同步 `createApp`、`resolvePreset` 和 `createAppTasks` 用法仍然有效。

- `storage` 默认使用进程内存，供会话和默认任务存储共用。审批需要显式传入 `approvals.store`。`memory` 控制模型上下文，独立于用户可见的会话历史。
- `tasks: true` 只提供手动任务。自动调度需要[调度器](app-worker.md)的 `session`、`deliver`、`reconcile` 以及可扫描的存储。`readResult` 按所有者和业务原单复验，返回可展示的文本。省略它时会话仅显示任务已完成。
- `conversations: true` 适用于无受保护资源的简单应用。含工具、知识、记忆、扩展、审批或 `prepare` 的应用需配置 `authorize(owner, thread, turn?)`，先检查会话，再按每一轮的资源复验。卡片还会重新检查字段白名单和 `cards.*.authorize`。权限变化后应拒绝显示无权查看的历史。

## 两种追问

1. 工具在前台执行中 `await ctx.ask(form)`，回答经校验后继续本次调用。例如 `chooseOrder` 只提供当前顾客可申请的订单。开启 `conversations.nativeQuestions: true` 还可接收 Harness 的 `ask_user_question`，计划与权限审批仍走独立流程。前台追问可跨页面刷新，受原运行时限约束。
2. `conversations.prepare(ctx)` 在收到消息和每次有效回答后执行。`return ctx.ask(form)` 保存待填表单并释放运行资源。收到 `ctx.answers` 后返回 `{ input, background: true }`，SDK 用稳定的 `ctx.taskId` 排队。该步骤只准备申请，资金写入放在获批的工具内。金额、订单版本和归属均应由业务系统核实。

支持单行、长文本、单选、多选、日期、确认和单文件。每份表单最多 16 个字段，每个选择字段最多 32 项。文件通过宿主的 [uploadFile](chat-ui.md) 上传，SDK 接收最长 256 字符的引用。宿主使用前须核验文件归属。用户填写的确认框不能替代主管审批。

## client.conversations

[前端完整实现](../examples/refund/page.mjs)使用 React。Vue 也可向 [DshChat](chat-ui.md) 传入同一组参数。开启 `persist` 后组件自动恢复并轮询当前轮次。旧的本地消息和流式模式保持默认行为。

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: location.origin, token: getSession, cards: true })
const chatProps = { client, thread: 'returns', persist: true, intervalMs: 1000 }
const { threads } = await client.conversations.list()
const { turns } = await client.conversations.read(chatProps.thread)
```

| 自定义界面调用 | 约束 |
| --- | --- |
| `send(thread, input, { turnId })` | 可省略编号自动生成。网络重试复用同一编号和输入。一个会话同时只处理一轮。确认会重新读取当前存储轮次，可能返回 `running`，继续用 `read(thread)` 轮询 |
| `answer(thread, turnId, answers, { questionId })` | 使用当前 `turn.question.id`。旧问题或重复提交返回 409，额外字段和无效选项返回 400。确认与逐轮授权看到完整当前轮次 |
| `cancel(thread, turnId)` | 请求取消允许停止的工作。关闭网页不会自动取消任务，已提交的审批和写入不能靠取消撤销 |
| `review(thread, turnId, decision, { owner })` | 主管使用自己的客户端提交 `approve`、`reject` 或 `reconcile`。服务端从原轮次查找审批，双重检查会话与工具审批权限。响应不包含申请人的对话 |
| `read(thread)` | 申请人重读原会话。同步审批可配置 `conversations.receipt`，后台任务用 `tasks.readResult` 取业务回执 |

详见[会话 HTTP 契约](conversations.openapi.json)、[工具审批](tool-approval.md)和[任务恢复](task-client.md)。最近会话列表最多 32 项，每个会话最多 32 轮、512 KiB。满额时请切换新会话。会话按租户、应用名、会话版本、用户及线程隔离。

## 从 OpenAPI 生成页面组件

以下命令输出到新目录，便于与[示例生成物](../examples/refund/generated/ui.mjs)比对。`--ui` 在工具和类型声明之外生成 React、Vue 的详情卡片、列表和确认表单。操作回调由宿主绑定，本例仅把选中的订单送到退款表单。

```sh
node dist/cli.js add openapi examples/openapi-wizard/orders.json \
  --select getOrder:id,status --select listOrders:id,status \
  --ui --output ./refund-ui
```

## 上线前的恢复边界

示例重启后内存清空。生产需持久化会话、审批、任务、申请与回执，提供原子比较交换和业务幂等键。前台运行中断后超时标记失败，先核对原单。需要跨进程等待输入时使用 `prepare` 表单和持久化存储。前台可公开的流式文本只恢复已保存片段，受保护的回答在校验通过后显示。业务系统应在同一事务中检查订单版本、完成写入并记录回执。结果未知时按原键查询，禁止重新发起退款。
