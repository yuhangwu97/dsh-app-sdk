# 自动调度与异常恢复

使用[前端任务恢复和取消](task-client.md)，刷新后可用任务号查看进度。v0.6.0 新增 [followApproval](task-client.md#followapproval)，可在审批后继续查看原单结果。

在服务进程中创建一次 `createAppTasks`，配置 `scheduler` 即开始扫描。不需要为每张单写定时器，也不需要向浏览器开放恢复接口。原来的[手动领取方式](app-production.md#createapptasks)保持不变，旧任务不会被后台进程接管。

## createAppTasks

```ts
import { createAppTasks } from '@yuhangwu97/dsh-app-sdk/app'

const tasks = createAppTasks(config, {
  name: 'returns', version: '3', store,
  scheduler: {
    concurrency: 2,
    session: ({ owner }) => sessions.issueFor(owner),
    deliver: ({ deliveryId, owner }, result, signal) =>
      orders.saveOnce(deliveryId, owner, result, signal),
    reconcile: ({ deliveryId, owner }) => orders.findReceipt(deliveryId, owner),
    onError: (code, ref) => metrics.record(code, ref?.attempt),
  },
})
await tasks.start(session, 'order-41', { input: question })
```

宿主提供组合应用配置、原子存储和三项业务操作。签发任务所有人的有效会话，按唯一键原子保存结果和回执，再按同一键查询权威状态。只在进程退出时调用 `await tasks.close()`，随后关闭连接池。关闭会停止领取并等待已开始的处理结束，未领取任务留给其他进程。

| 方法或回调 | 行为 |
| --- | --- |
| `tasks.start(session, taskId, request)` | 先鉴权和检查预算，再将任务和调度信息一次写入。相同租户、应用名、用户和任务号下的相同输入返回原状态，不重复投递。不同输入冲突。升级后用原版本收尾旧单 |
| `tasks.status(session, taskId)` | 返回状态。调度中的 `attempt` 从 0 开始，首次领取后为 1。终态不返回答案。待审批交给[宿主审批](tool-approval.md#appresume) |
| `tasks.cancel(session, taskId)` | 对排队或执行中的任务做条件取消。进入结果交付或对账后只返回状态。取消不会撤销已发出的外部请求 |
| `tasks.resume(session, taskId)` | 手动单仍按原流程领取。自动单只读回状态，不能绕过退避与租约 |
| `session(ref)` | 领取或查回执时重新取得短期会话。校验租户、本人身份和执行权限。不要让外部请求自行指定授权主体 |
| `deliver(ref, result, signal, knowledge?)` | 交付前再次验权。仅支持搜索的受保护知识源在第四个参数提供 `knowledge.query` 供[结果复核](task-client.md#knowledge-history)，在服务端单独保管。以 `ref.deliveryId` 去重，在同一事务内写入结果与回执，尊重取消信号。待审批也需保存 `runId`。读取结果时由宿主重新验权 |
| `reconcile(ref)` | 可选，只查原单。返回 `{ status: 'completed' }`、`{ status: 'failed' }`、`{ status: 'pending_approval', runId }` 或 `null`（未知）。无法判定时切勿返回失败或重新发起写操作 |

## 调度参数与故障处理

默认每秒扫描，每次最多 64 行，单实例并发 1。多个进程可共用同一租户的 PostgreSQL 存储，原子比较并交换（CAS）决定谁领取。约每三分之一租期续租，过期或丢失所有权后旧进程不能再提交终态。机器需同步时钟。应用超时 `config.timeoutMs` 和供应商额度仍然生效。

| 参数 | 默认值 | 可选范围 |
| --- | --- | --- |
| `concurrency` | 1 | 1–64，按实例计算，建议不高于应用并发上限 |
| `pollMs` | 1000 | 50–60000 毫秒 |
| `leaseMs` | 30000 | 1000–3600000 毫秒，预留数据库和事件循环抖动时间 |
| `callbackTimeoutMs` | 15000 | 100–600000 毫秒，限制等待存储、会话、交付和对账。调用超时仍可能已提交，驱动也应配置超时 |
| `replay` | 关闭 | 仅确认完全无副作用的应用可设为 `'read-only'`。配置工具、插件、记忆写入或审批时禁止开启 |
| `maxAttempts` | 默认 1，只读重试默认 3 | 含首次执行，最多 8 次。只有只读模式可超过 1 次 |
| `backoffMs` | 1000 | 100–600000 毫秒，按尝试次数指数退避，上限 10 分钟 |

- **只读执行中断**。开启只读重试后，模型不可用、实例忙和运行中止可退避再试。过期的执行先查可用回执，确实没有已知结果且仍有次数时才重新排队。每次执行可能重新计费。宿主必须保证自定义检索等回调也没有业务副作用。
- **业务写入结果不明**。默认禁止重放。进入 `running` 且 `recovery: 'review'` 后通过 `reconcile` 继续查单，无回执就保持待核对。未配置该回调时应告警并由宿主核对后补充回调。同一操作若有独立的业务幂等键，需在业务系统建立关联，调度器不会自动把交付键传给下游工具。
- **交付后丢响应**。调用交付接口前先持久化交付阶段并移除重试正文，即使开启只读重试也不会重新跑模型。保留下来的审批单号可以恢复到待审批状态。租约只能约束任务状态写入，外部操作仍须幂等。无法保证跨系统只执行一次。
- **权限或存储异常**。会话身份不符会阻止执行。查回执时的鉴权和存储异常不会授权重放。用 `onError` 记录错误码并监控滞留任务，日志中避免记录问题、会话、用户标识和模型回复。

## 存储与重启演练

[完整示例](../examples/app-worker.mjs) 默认使用内存和脚本模型。构建源码后运行以下命令。

```sh
node examples/app-worker.mjs
node examples/app-worker.mjs --lost-reply
```

跨进程演练使用[专用 PostgreSQL 工作流库](postgres.md)，设置 `PGHOST`、`PGPORT`、`PGDATABASE` 和 `PGUSER`。用 `workflow` 角色绑定租户 `shop`。在空库可由管理员先应用 `postgresConsoleSchema`，业务进程只使用受限登录。避免在生产数据库运行示例。

```sh
node examples/app-worker.mjs --postgres --task rehearsal-1 --slow
# 显示 running 后按 Ctrl+C。另开两个终端运行同一条观察命令
node examples/app-worker.mjs --postgres --task rehearsal-1 --observe
```

观察进程只读状态并启动后台调度，不调用 `start` 重新提交。示例为便于观察把租期设为 3 秒。每次演练换用新任务号。示例仅存合成回执，生产交付需持久化真实结果。

内置内存和 PostgreSQL 适配器都提供 `scanTasks(after, limit, group)`。自定义适配器按键升序返回本组 `app-task.v1.` 行的 `{ key, value }` 数组，严格大于游标，最多 `limit` 条，末页可少于该值。保留原始字符串用于 CAS。未配置调度的旧存储只需原来的两个方法。

队列保存用户标识、任务号和待运行的请求正文，不保存会话或答案。只读模式在执行期也保留请求以便安全重试。宿主负责加密、保留期限与访问控制。历史记录过多时应评估扫描开销，清理幂等记录前须确认重号风险。可为活跃行设置部分索引，条件与适配器一致。

```sql
CREATE INDEX CONCURRENTLY dsh_active_task_keys
ON dsh_app.checkpoints (tenant, key)
WHERE key LIKE 'app-task.v1.%' AND position('"job":' in value) > 0;
```

## 本机执行记录

2026-12-18，Node.js 24.22.3、独立 PostgreSQL 18.3、租户工作流角色。任务进入第 1 次运行并续租后终止进程，两个观察进程读到同一张运行单。租期结束后查询原单，未见回执，任务重新排队，第 2 次执行只有一方写入回执，两边均读到 `completed`。另一次开启 `--lost-reply`，第 1 次交付后进入 `review`，查询到回执后完成，没有重跑。此记录仅覆盖同机多进程。另见[持续压测](app-load.md)与[真实模型记录](app-live.md)。

在另一张合成审批单进入交付后调用取消，返回当前 `running`，随后读到 `pending_approval` 和原审批号。演练未连接支付服务。最终库内共 9 条任务记录（8 条完成、1 条待审批）及 9 条独立交付回执。该数量包括重复演练和模型试用，不能据此推导业务正确率。
