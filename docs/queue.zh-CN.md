# 任务队列与死信处理

适用于审批前的数据整理、异步报表和不需要同步响应的企业应用。业务系统提交一次，消费者执行已发布版本。任务记录给出请求号、运行状态及可能的审批单号。应用输出留在业务链路内，队列不会提供模型正文下载。

## 跑通一个任务

1. 在[本机工作台](studio.zh-CN.md)安装「申请金额分流」，应用 ID 设为 `intake`，发布到员工端。
2. 管理员打开「任务队列」，点「提交任务」，选普通成员 `yan`，输入 `{"amount":1800}`，延迟设为 0。本机 Docker 使用 `employee`。保留任务 ID。
3. 数秒后刷新，从请求号进入[运行调试](runs.zh-CN.md)，查看大额分支。用新的任务 ID 提交 `{}`，缺失金额时等待人工复核。
4. 用新的任务 ID 提交 `{"amount":"待确认"}`。非数字无法进行数值比较，任务进入死信。核查下游后登记工单号，纠正输入再用新 ID 提交。

![按任务与请求号核查执行结果](assets/studio-queue.png)

## createStudioQueue

生产部署要让所有工作进程共享同一租户的存储、应用配置、授权源及密钥。脚手架在受保护的 `.studio/sessions.json` 顶层设置 `recovery` 和 `queue`。用 `openssl rand -hex 32` 分别生成两个不同的 64 位小写十六进制密钥。以下占位符需替换，保留原有 SSO 与应用授权。

```json
{
  "recovery": "<独立的断点密钥>",
  "queue": { "key": "<独立的队列密钥>", "concurrency": 2, "maxAttempts": 3 }
}
```

自建后端示例使用已开户的[企业 workflow 连接池](onboarding.zh-CN.md)，`studio` 是现有应用适配器，`entitlements` 来自实时权限系统。若已有控制台实例，请直接复用。普通内存存储只适合演示。

```js
import { createEnterpriseConsole, createStudioQueue } from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'east'
const store = postgresCheckpointStore({ tenant, pool: workflowPool })
const instance = createEnterpriseConsole({
  tenant, store, studio: { ...studio, recovery: process.env.RECOVERY_KEY },
})
const queue = createStudioQueue({
  console: instance, store,
  config: { key: process.env.QUEUE_KEY, concurrency: 2, maxAttempts: 3 },
  allow: (who, app, signal) => entitlements.canRun(who, app, signal),
  onError: error => console.error(error.code),
})
const stop = queue.start()
```

## queue.manage

通过受信服务传入已认证管理员 `admin` 和会话复验函数 `checkSession`，会话失效时抛错。HTTP 对应管理端 `POST /api/queue`，使用管理员 Bearer 会话、`Content-Type: application/json`、匹配的 `X-Console-Tenant`。请求体即第二个参数，提交动作可附当前控制台 `version`。

```js
const receipt = await queue.manage(admin, {
  type: 'enqueue', id: 'invoice_457', app: 'intake', user: 'yan',
  input: JSON.stringify({ amount: 1800 }), delaySeconds: 0,
}, checkSession)
console.log(receipt.requestId, receipt.status)
```

- `id` 是业务幂等键，限当前租户，1 至 64 个字母、数字、下划线或短横线。相同提交人和参数可以查回原回执。更换输入、延迟等参数沿用 ID 会返回 409。客户端超时后先查回，不要换号重投。
- `input` 去空白后 1 至 2000 个字符。延迟 0 至 604800 秒。提交时固定执行成员命中的正式或灰度版本，执行时复验任务负责人、成员、租户、插件和应用授权。版本已变更时不会静默改用新版本。
- 已发布流程包含 `agent`、`team` 或 `knowledgeAnswer` 节点时，包括子流程中的节点，提交还会固定该应用的实际[模型路由](model-center.zh-CN.md)、有效版本和适用的断点绑定。发布版本通过复验后，路由停用或不存在时入队返回 `NOT_CONFIGURED`，应用未获路由授权时返回 `DENIED`。未配置模型中心路由且使用自定义 `studio.agent` 的流程仍可入队。
- 人工操作还需传入 `queueVersion`。它是队列自己的版本，与管理页面 `version` 分开。409 后重新读取队列并核对状态。

| 命令 | 允许的状态 | 作用 |
| --- | --- | --- |
| `queueCancel` | waiting、retry | 取消后续执行，清除输入，不撤回已有副作用 |
| `queueRetry` | dead | 再次核对授权，按原请求和断点启动新一轮，累计次数保留 |
| `queueResolve` | dead、review | 提交 `reference` 工单或补偿回执编号，清除输入并结案 |

```js
const { version: queueVersion } = await queue.view(admin)
await queue.manage(admin, {
  type: 'queueResolve', id: 'invoice_457', queueVersion, reference: 'OPS-781',
}, checkSession)
```

待核查任务禁止直接重跑。先对照[断点](recovery.zh-CN.md)、运行记录、业务流水和供应商账单。需要退款或冲正时，由业务系统按原流水完成幂等补偿，再登记回执。登记动作本身不会执行退款。

## 升级前处理在途任务

升级前先核对待执行任务使用的模型路由，确认原定路由后让任务完成，并核对仍在途的原单。升级前入队且使用模型中心路由的任务尚未绑定模型路由，升级后被领取时可能进入 `review`。消费者在执行和恢复断点前复核原指纹。切换应用实际使用的路由，或将该路由停用后再启用，即使恢复成原路由 ID，也可能使队列任务和断点失效。供应商已收到的调用仍可能计费。

按原任务 ID 和请求号核对队列回执、断点、运行记录、审批、业务流水及供应商扣费。原单结果未核清前禁止重发。

## queue.view

`await queue.view(admin)` 和 `GET /api/state` 的 `queue` 返回当前任务、最近 500 条状态变更以及配置上限，不包含加密输入、密钥或接管令牌。最多 256 条未结案任务，满时拒绝新业务 ID。保留最新 100 条已完成、已取消或已核查记录供界面查询，更早的回执按任务 ID 独立存储，继续用于去重。宿主负责归档、保留与清理，删除回执会丢失相应防重能力。

## queue.tick

`await queue.tick(signal)` 领取一批到期任务。使用租户分区的原子比较交换，单进程每批并发 1 至 8 个。任务执行上限 60 秒，租约 90 秒。进程退出后其他消费者会先查断点，已提交的只对账，结果未知的进入 `review`。没有派发或到达安全断点时，繁忙、限流、供应商不可用、明确写冲突按 5 秒起指数退避，每轮最多 1 至 6 次，默认 3 次。其他错误进入 `dead` 或 `review`。

## queue.start

`queue.start(2000)` 默认每 2 秒轮询，关闭数据库前 `await stop()`。企业脚手架的 `host.startWorkers()` 已统一启动，也可以用 `host.queueFor(tenant)` 获取实例。多进程可以共用 PostgreSQL。每租户一个有界分区，大批量写入会争用同一记录，请结合流量压测。业务工具仍须处理幂等，不保证外部系统只执行一次。恢复密钥、队列密钥、任务记录与断点一同备份，轮换前先清空在途任务并规划历史幂等键迁移。
