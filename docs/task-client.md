# 页面刷新后继续查看后台任务

服务端安装 [SDK v0.5.0](quickstart.zh-CN.md)，前端可使用同版的[独立客户端](light-client.md)或完整 SDK 的 `/client` 入口。用 Node.js 24.9+ 在 [v0.5.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.5.0) 根目录启动[本地服务](../examples/task-ui/server.mjs)。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/task-ui/server.mjs
```

打开终端地址，开始查询后刷新页面。任务号保存在网址片段中，页面重载后只查状态，完成时显示退货政策。另开一单可尝试取消。示例只有合成数据和内存存储，进程重启会清空。跨进程恢复见[持久调度](app-worker.md)。

## tasks.handler

显式挂载 [POST /v1/tasks](composed.openapi.json)。示例中的 `config` 为组合应用配置，`store`、`scheduler` 与 `receipts` 由宿主提供。

```ts
import { createServer } from 'node:http'
import { createAppTasks } from '@yuhangwu97/dsh-app-sdk/app'

const tasks = createAppTasks(config, {
  name: 'orders', version: '1', store, scheduler,
  readResult: ({ owner, deliveryId }, signal) =>
    receipts.readAuthorizedText(owner, deliveryId, signal),
})
createServer(tasks.handler).listen(4320, '127.0.0.1')
```

- 网关从 Bearer 会话解析租户和用户，按原任务作用域查询。浏览器只能调用 `start`、`status`、`cancel` 和 `result`。手动领取和审批仍由宿主处理。
- `scheduler.deliver` 按 `deliveryId` 原子保存结果和回执。每次 `readResult` 都须复验业务对象和引用的当前权限，只返回允许展示的 `{ text }` 或返回 `null` 拒绝。任务记录不保存答案。未配置读取回调时返回 `NOT_CONFIGURED`，未完成时返回 `REVISION_CONFLICT`。不使用该路由时无需改变旧调用。
- 状态包含任务号和阶段，调度中可带尝试次数。若 `recovery === 'review'`，等待宿主核对业务回执。若为 `pending_approval`，使用返回的 `runId` 转到独立审批流程。进程退出前调用 `await tasks.close()`。

## createTaskClient

```ts
import { createTaskClient } from '@yuhangwu97/dsh-app-sdk/client'

const tasks = createTaskClient({ baseURL: '/ai', token: getSessionToken })
const taskId = crypto.randomUUID() // 提交前由宿主按当前用户保存
await tasks.start({ taskId, input: '查询订单 A41 的退货政策' })
```

刷新后用同一会话身份和已保存的任务号恢复。已有 `createClient({ mode: 'app', ... })` 可直接使用 `client.tasks`。

```ts
const task = tasks.open(taskId)
for await (const state of task.watch({ signal })) {
  if (state.status === 'completed') console.log((await task.result({ signal })).text)
}
```

`watch` 默认每秒查询，状态变更时才产出新值，可通过 `intervalMs` 设置 250 到 60000 毫秒。网络错误、超时或租户繁忙时最多退避重试四次，只重试状态读取。关闭订阅或中止本地信号不会取消服务端任务。显式调用 `await task.cancel()` 并检查返回状态。已经开始的外部写入无法撤回。

## useDshTask

React 和 Vue 的聊天工厂均提供同名 Hook。组件卸载时自动停止本地查询。切换用户时清空已保存的任务号并更换客户端。Vue 通过响应式对象或 getter 提供变化的任务号。

```ts
const { useDshTask } = createReactChat(React)
function useOrderTask(taskId: string) {
  return useDshTask({ tasks, taskId, readResult: true })
}
```

在组件内调用 Hook。通过 `view.state`、`view.error`、`view.text` 展示进度、读取错误和答案。调用 `view.reconnect()` 重新订阅。见[完整页面](../examples/task-ui/page.mjs)。
