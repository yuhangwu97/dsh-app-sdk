# 页面刷新后继续查看后台任务

服务端安装 [SDK v0.12.0](quickstart.zh-CN.md)，前端可使用同版的[独立客户端](light-client.md)或完整 SDK 的 `/client` 入口。用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）在 [`main` 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/main) 根目录启动[本地服务](../examples/task-ui/server.mjs)。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/task-ui/server.mjs
```

打开终端地址，开始查询后刷新页面。任务号保存在网址片段中，页面重载后只查状态，完成时显示退货政策。另开一单可尝试取消。示例只有合成数据和内存存储，进程重启会清空。跨进程恢复见[持久调度](app-worker.md)。

## Go 和 Python HTTP 客户端

下列客户端方法未随 v0.8.0 发布。请用 `main` 的同一个提交构建客户端和网关，在网关显式挂载 `POST /v1/tasks`，并使用当前用户的 Bearer 会话调用。四个操作都使用 JSON。

| 操作 | Go | Python `Client` / `AsyncDshClient` |
| --- | --- | --- |
| `start` 提交一次并返回任务状态 | `StartTask(ctx, taskID, request)` | `start_task(task_id, input)` |
| `status` 查询一次任务状态 | `TaskStatus(ctx, taskID)` | `task_status(task_id)` |
| `cancel` 请求取消并返回任务状态 | `CancelTask(ctx, taskID)` | `cancel_task(task_id)` |
| `result` 读取已完成任务的授权文本 | `TaskResult(ctx, taskID)` | `task_result(task_id)` |

调用方先生成 `taskId` 并按当前租户和用户保存，再提交一次。断线、超时或响应丢失后，以同一身份用原 `taskId` 查状态。客户端不会自动重发提交。任务的四个操作都用 `taskId`，`pending_approval` 返回的 `runId` 用于独立的审批流程。`open` 和 `watch` 仍仅由 TypeScript 客户端提供。

Go 首次提交，`taskID` 已保存，`client` 为已配置的 `*dshapp.Client`。

```go
if _, err := client.StartTask(ctx, taskID, dshapp.AppRequest{Input: "查询订单 A41 的退货政策"}); err != nil {
    return err
}
```

重连时读取原单。任务完成后可向启用了授权结果读取的网关取回文本。

```go
state, err := client.TaskStatus(ctx, taskID)
if err != nil {
    return err
}
if state.Status == "completed" {
    result, err := client.TaskResult(ctx, taskID)
    if err != nil {
        return err
    }
    fmt.Println(result.Text)
}
```

Python 同步客户端 `Client` 的用法如下。`AsyncDshClient` 使用相同的方法名和参数，每次调用加 `await`。

```python
# 首次提交，task_id 已保存。
client.start_task(task_id, "查询订单 A41 的退货政策")

# 重连时从这里开始，使用已保存的 task_id。
state = client.task_status(task_id)
if state["status"] == "completed":
    print(client.task_result(task_id)["text"])
```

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

<a id="knowledge-history"></a>
### 受保护知识的任务结果

使用[注册知识源](app-presets.md)且来源仅提供 `search` 时，独立任务的 `readResult` 需在服务端返回 `{ text, query }`。自动调度时，`scheduler.deliver(ref, result, signal, knowledge)` 的第四个参数提供 `knowledge?.query`，请勿将它转发给客户端或写入日志。手动领取任务时由提交端留存检索词。以 `deliveryId` 关联宿主保存的原检索词，未指定 `query` 时取原始任务输入。保护该记录并设置保留期限。SDK 核对检索词摘要，按当前权限重检所有片段。检索词不会返回客户端。会话内的任务会优先尝试原始会话输入。支持 `reload` 的来源仍可只返回 `{ text }`。过期、缺少或无法核实的证据会阻止结果交付。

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

## followApproval

从 v0.7.0 起，网关和客户端使用同一版本即可跨审批阶段跟踪原单。默认的 `watch` 仍在待审批时结束。设置 `followApproval: true` 后，申请人可持续观察同一个任务号。React 和 Vue 的 `useDshTask` 也接受该选项。审批人通过独立的 [app.resume](tool-approval.md#appresume) 操作，浏览器订阅只能读取任务状态。

```ts
const task = client.tasks.open(savedTaskId)
for await (const state of task.watch({ signal, followApproval: true })) {
  if (state.status === 'pending_approval') {
    showProgress(state.approvalStatus === 'running' ? '核对回执中' : '等待审批')
  } else if (state.status === 'completed') {
    showProgress((await task.result({ signal })).text)
  } else if (state.status === 'failed') {
    showProgress(state.approvalStatus === 'rejected' ? '审批已拒绝' : '执行失败')
  }
}
```

任务存储保留原 `runId`，每次查询均按当前权限读取审批检查点。对外仍只在 `pending_approval` 返回 `runId`。通过审批后结果未知时，状态保持 `pending_approval`，同时返回 `approvalStatus: 'running'`。申请人不能通过取消任务撤销已经移交的审批。只允许原审批人在核实原执行已停止后用原号核对回执。

已完成的任务可通过服务端 `tasks.result(session, taskId, signal)` 或客户端 `task.result({ signal })` 读取 `{ text }`。两者都调用 `readResult({ owner, deliveryId, taskId, runId }, signal)`。审批完成后提供 `runId` 供宿主查询最终业务回执，普通任务省略此字段。宿主必须复验请求人与资源权限，不能用最初的待审摘要代替最终回执。状态查询不会再次调用模型、写入工具或 `scheduler.deliver`。

## useDshTask

React 和 Vue 的聊天工厂均提供同名 Hook。组件卸载时自动停止本地查询。切换用户时清空已保存的任务号并更换客户端。Vue 通过响应式对象或 getter 提供变化的任务号。

```ts
const { useDshTask } = createReactChat(React)
function useOrderTask(taskId: string) {
  return useDshTask({ tasks, taskId, readResult: true })
}
```

在组件内调用 Hook。通过 `view.state`、`view.error`、`view.text` 展示进度、读取错误和答案。调用 `view.reconnect()` 重新订阅。见[完整页面](../examples/task-ui/page.mjs)。
