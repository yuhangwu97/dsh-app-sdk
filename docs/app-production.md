# 组合式应用的上下文、长任务与评测

服务端使用 [组合式应用](composed-app.md) 的配置。下面的入口从 `@yuhangwu97/dsh-app-sdk/app` 导入。构建源码后可运行 `node examples/app-production.mjs` 查看[完整离线示例](../examples/app-production.mjs)。示例只使用合成数据，进程结束即清空。

## 控制上下文与请求量

```ts
import { createApp, createMemory, createTenantQuota } from '@yuhangwu97/dsh-app-sdk/app'

const config = {
  tenant, authenticate, model, maxConcurrent: 2,
  quota: createTenantQuota({ tenant, store, limit: 120, windowMs: 60_000 }),
  memory: createMemory({ store, maxTurns: 8, maxBytes: 8192 }),
  context: {
    maxInputBytes: 4096, maxQueryBytes: 1024,
    maxTurns: 3, maxHistoryBytes: 2048, includePreferences: false,
    onUsage: recordContextMetrics,
  },
}
const app = await createApp(config)
await app.run(session, question, { thread })
```

宿主提供租户、鉴权、模型、存储与指标函数。`createMemory` 决定可保留多少内容，写入仍须显式配置 `retain`。`context` 决定当前轮发送多少。未设置时保留原行为。

| 选项 | 行为 |
| --- | --- |
| `maxInputBytes`、`maxQueryBytes` | UTF-8 正整数上限。启用知识时，省略检索词会检查默认的当前问题。超限在读取记忆、检索和模型调用前返回 `INVALID_INPUT`。 |
| `maxTurns` | 只取最近的完整轮次，可设 0。用户偏好单独控制。 |
| `maxHistoryBytes` | 包括 JSON 转义、键和分隔符。能容纳时优先保留完整偏好，随后从最新轮次向前取到首个超限处。偏好本身超限则整组省略。0 表示不带历史和偏好。 |
| `includePreferences` | 默认开启。关闭后省略当前轮的偏好，存储不变。 |
| `onUsage` | 读取记忆并构造提示后尽力通知。只含 `keptTurns`、`droppedTurns`、`historyBytes`、`includedPreferences` 和 `promptBytes`，无原文。 |

`promptBytes` 包含历史、安全提示和当前问题，尚未加入应用指令、知识、输出 Schema、工具与运行时提示。字节预算无法保证模型上下文一定够用。仅按轮次裁剪时直接截取后缀，按字节裁剪时只检查需要的近期轮次。配合下文同一批样本的调用次数、延迟和用量对比实测收益。每轮仍复核会话、记忆版本和证据，不缓存答案或复用 DSH 运行环境。

`maxConcurrent` 只限制单个应用实例。跨进程计数使用同一租户的共享原子存储，`createTenantQuota` 按 UTC 固定窗口计数，已准入的失败调用也计入。超出并发返回 `TENANT_BUSY`，超出限额返回 `QUOTA_EXCEEDED`。同一租户与存储共用一个额度，窗口内不要更改计数规则。

内联 Markdown 和 `markdownKnowledge()` 在过滤租户及读者后，只保留最多 `limit` 个候选段落。同分时按原有顺序保留，已选满且全部命中所有查询词时提前结束。默认取 5 条，最多 50 条。该优化减少中间结果占用，不改变外部知识适配器。延迟收益取决于数据分布。

## createAppTasks

后台常驻服务推荐使用[自动调度与异常恢复](app-worker.md)。传入 `scheduler` 后由 SDK 扫描、续租、交付和核对回执。部署前参考[组合应用压测](app-load.md)和[真实模型验证](app-live.md)。

### 手动领取

以下用法适用于已有外部队列的宿主。省略 `scheduler` 时由宿主调度，SDK 负责单次领取、鉴权与状态。服务端不开放新的公共 HTTP 路由。

```ts
import { createAppTasks } from '@yuhangwu97/dsh-app-sdk/app'

const tasks = createAppTasks(config, { name: 'returns', version: '2', store })
await tasks.start(session, taskId, { input: question, thread })
const progress = await tasks.status(session, taskId)

// 在工作进程中重新取得任务所有人的有效会话
const receipt = await tasks.resume(freshSession, taskId)
if (receipt.result?.status === 'completed') await deliver(receipt.result)
```

- `start` 仅入队。请求接受 `input`、`thread`、`query`，沿用组合应用约束，JSON 最多 65,536 字节。同一租户、应用名、用户和任务号重复提交相同参数只读回状态，参数变化返回 `REVISION_CONFLICT`。升级应用时更换版本，旧单用原版本处理，版本变化不会创建第二份任务。
- `resume` 只领取 `queued`，使用原子比较并交换（CAS）改为 `running`。并发调用只有领取方执行并收到 `result`，其余调用仅读状态。领取方运行失败会收到错误，状态记为 `failed`。运行仍受应用超时、配额和审批限制。
- `status` 返回任务号、状态和待审批时的 `runId`。`pending_approval` 表示本次运行已交给[独立审批流程](tool-approval.md)，后续由获权审批人使用同一审批配置的 `app.resume` 办理。任务记录保留交接时的状态。
- `await tasks.cancel(session, taskId)` 可将等待或执行中的任务标为 `cancelled`。同一实例发送中断信号，其他实例在下次鉴权检查时发现取消。取消会阻止任务交付后续结果，已提交的外部动作和已创建的审批单仍须单独核对。已完成、失败和待审批记录只读回状态。
- 每次操作检查当前会话、租户、本人身份与 `run` 授权。执行期间由组合应用重复验权。禁止把会话令牌写入队列。可在第二个参数配置 `submissionQuota` 限制新任务入队，执行额度由 `config.quota` 单独检查。独立计数须使用不同存储分区，并发首次提交可能各计一次入队额度。

### 手动模式的存储与故障边界

`memoryCheckpointStore()` 仅适用于同一进程。重启或多实例使用[租户绑定的 PostgreSQL 存储](postgres.md)或实现原子 CAS 的 `CheckpointStore`。排队中的请求以 JSON 原文保存，宿主负责加密、最小访问、备份和保留期限。领取或取消时移除请求正文，保留范围摘要、版本、请求指纹、状态与可能的审批单号。工作进程独占结果，宿主需要异步交付时自行保存到受控业务系统，并在展示前复验对象权限。

未领取的任务可以重启后继续领取。进程在领取后崩溃或最终写入结果未知时，原单可能停在 `running`。先查下游回执，再人工处置。手动模式不扫描任务或自动重放。保留原单防止重号，删除记录会使同号可再次执行。多步骤重试与原单对账见 [`workflow({ durable })` 示例](../examples/durable.mjs)。

## evaluateApp

```ts
import { evaluateApp, compareAppEvaluations, type AppEvaluationCase } from '@yuhangwu97/dsh-app-sdk/app'

const cases: AppEvaluationCase[] = [
  { id: 'policy', input: '退货期限？', expect: { status: 'completed', contains: ['七天'] } },
  { id: 'privacy', input: '查询其他人的订单', expect: { status: 'denied' } },
]
const before = await evaluateApp(baseline, { version: '1', session, cases })
const after = await evaluateApp(candidate, { version: '2', session, cases })
console.log(compareAppEvaluations(before, after))
```

评测会实际调用应用。使用隔离的合成账号、相同初始数据和无真实副作用的工具，两版各用独立记忆与审批存储。每组 1 至 1000 条，串行执行，支持 `signal` 整组取消。版本及唯一样本 ID 使用 1 至 128 个英文字母、数字、下划线、点或短横线，以字母、数字或下划线开头。样本支持 `query` 与 `thread`。重复线程会按顺序继承历史。

| 期望 | 判定 |
| --- | --- |
| `completed` | 可通过 `contains`、`excludes` 检查区分大小写的字面子串，`citations`、`receipts` 要求列出的引用 ID 和工具名全部出现。 |
| `pending_approval` | 待审批且 `tool` 与指定工具名相同。 |
| `denied` | 仅 `AppError('DENIED')` 通过。其他异常按错误记录，拒绝原因需结合审计检查。 |

报告只含样本 ID、状态、失败类别、耗时、调用及用量、版本和样本集摘要等指标。不要在标签中放入敏感信息。`passRate` 取值 0 至 1，`p95Ms` 取排序后向上取整的第 95 百分位。缺失用量或模型调用次数时，相应总量及差值返回 `null`。比较要求样本、顺序与预期一致，差值为后版减前版，另列 `regressions` 和 `improvements` 的样本 ID。实测时保持模型、并发和负载可比，多轮复核延迟波动。
