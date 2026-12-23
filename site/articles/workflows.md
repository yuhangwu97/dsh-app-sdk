订单 A41 的退货面单已经签发，客服系统却没收到回执。此时重跑整个流程，客户可能收到第二张面单。设计工作流时，先回答三个问题。哪些步骤可以并行？谁有权批准？请求中断后，凭什么判断上一次执行到了哪里？

## 把同一张图带回业务项目

在[可视化编排器](https://yuhangwu97.github.io/dsh-app-sdk/preview/workflow/)分别输入「退货」和「换货」，比较引用的政策和工单去向。选择 Go、Python 或 Node.js，预览并下载包含当前流程、客户端和依赖锁的项目。准备页面所示语言工具链与 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），解压后执行以下命令。

```sh
npm run quickstart
npm start -- "换货"
```

Go 和 Python 通过标准输入把数据交给本机 Node.js SDK 进程，读取各节点结果与执行轨迹，无需额外部署网关。编排器使用本地示例数据，业务接口和审批规则由宿主系统接入。

## 先跑四个小实验

在 SDK 源码仓库根目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。示例使用合成订单和本地脚本模型，无需模型密钥，也不会向物流公司发单。第一个示例会运行仓库指定的 DSH 插件。

```sh
npm ci --ignore-scripts
npm run demo:support
node examples/dag.mjs
node examples/checkpoint.mjs
node examples/durable.mjs
```

`demo:support` 会先构建 SDK。下面四个示例分别演示同一笔退货业务中的不同决策，进程之间不共享状态。

## 只让需要彼此结果的步骤互相等待

[客服工作流](../../examples/service-team.mjs)先把订单 A41 记入会话。专员调用订单工具时，业务服务核对租户、用户和订单号，确认有权访问后才返回签收天数。

| 节点 | 依赖 | 在示例中的工作 |
| --- | --- | --- |
| `policy` | 无 | 检索当前用户可读的政策，返回条款和引用 |
| `delivery` | 无 | 专员调用 `lookup_order` 查询订单，用 `evaluate_expression` 计算剩余天数 |
| `draft` | 前两项 | 合并回答和政策引用，交给客服查看 |

`dag({ concurrency: 2 })` 允许前两项同时执行。终端应显示剩余 **4 天**，引文为 `returns#p1` 第 1 版。两个分支能并行，是因为[示例模型](../../examples/server.mjs)预先设定了算式 `7-3`。如果期限取决于最新条款，就应把计算单独拆成一个节点，同时依赖政策和订单，再用同一版本的条款生成回复。

### 为什么有的查询不能自动重试

[第二个示例](../../examples/dag.mjs)刻意让只读的 `policy` 节点第一次抛出 `TENANT_BUSY`。该节点的第四个参数如下。

```js
const options = {
  retry: {
    idempotentRead: true,
    on: ['TENANT_BUSY'],
    maxAttempts: 2,
    delayMs: 10,
  },
}
```

第一次请求也计入上限。在第一张执行表里，只有 `policy` 的 `attempts` 是 2。示例随后换一个用户查询同一笔订单，你会看到 `DENIED`，而 `draft` 为 `skipped`。这是预期的权限检查结果。

客服示例里的 `gateway.chat` 可能写入会话记忆，重复请求会改变业务状态。即使界面只显示“查订单”，也不要给整个分支套用上面的策略。未恢复的错误会触发其他在途节点的取消信号，已经完成的写入不会随之撤销。

## 把审批绑定到用户看过的数据

只需在一次写入前等待人确认时，可以使用 [approvalCheckpoint](../../examples/checkpoint.mjs)。先调用 `pause(runId, draft, owner)`，保存订单和数量的 JSON 快照。示例返回 `pending`。另一个请求重新创建检查点，用同一份存储调用 `resume(runId, owner, { reviewer, decision })`，批准后返回 `completed`。

业务服务应从申请记录取出申请人，从当前登录会话取得审批人。审批页展示保存的快照。示例只允许不同于申请人的 `lead` 审批一件商品。如果数量从 1 变成 2，应提交一份新的申请，重新分配 `runId`。仅将旧审批结果应用到最新订单上，会让一次确认覆盖从未审过的内容。

## 区分继续执行、审批和重试

[多步面单示例](../../examples/durable.mjs)把申请检查、审批、运费报价和签发分成四步。这里用的是 `workflow({ durable })`（低层的 `durableWorkflow` 导出驱动同一引擎），其 `resume` 只会推进 `ready` 步骤。它和单个检查点的同名方法承担不同工作。

| 进度 | 该做什么 |
| --- | --- |
| `pending` | 用 `review` 提交当前审批步骤、审批人和决定。拒绝后流程结束 |
| `ready` | 用 `resume` 从尚未开始的步骤继续 |
| `running` | 先等在途请求完成。若执行进程失联，核对下游回执 |
| `failed` | 先检查 `retryable`，只对已确认可重复的失败步骤发起显式重试 |
| `completed` | 用 `result` 单独授权并读取业务结果 |

示例在审批通过后故意让首次报价失败，打印 `step: 'quote'`、`attempt: 1`、`retryable: true`。此时调用 `resume` 仍返回同一失败记录。操作员确认可以重试后，示例用失败时的步骤名和尝试序号提交命令。

```js
const completed = await open().retry(runId, owner, {
  step: failed.step,
  attempt: failed.attempt,
})
```

最终结果为 `LABEL-A41`。如果两名有权操作的员工同时重试同一次失败，只有一个请求能取得执行权。另一个收到 `INVALID_INPUT` 时，应重新读取 `status`。

## 如果承运商已经发单，进程却崩溃了

工作流会先原子地把步骤改成 `running`，再调用承运商，最后保存结果。中间的业务写入独立提交。即使状态还停在 `running`，面单也可能已经生效。

1. 写入前用 `checkAccess()` 复核权限，并在订单系统检查最新的可退条件。
2. 将 `idempotencyKey` 发给支持去重的承运商，保存它与业务请求、回执的对应关系。同一运行的同一步重试时这个键保持不变。
3. 回执丢失后，先查工作流进度，再按键核对承运商记录。确认已发单就走业务对账流程。结果不明时保留现场，避免另开一个运行重复签发。

示例里的 `Map` 和 `memoryCheckpointStore()` 都会随进程退出而消失。要跨进程恢复，用[工作流专用 PostgreSQL 连接](../../docs/postgres.md#durable-approval)共享存储，保留原流程版本和步骤定义。可以在[一次性测试库](../../docs/postgres.md#local-evaluation)验证[新进程审批及双连接重试](../../test/integration/durable-postgres.test.mjs)。这能验证执行权的竞争结果，外部面单去重仍需承运商配合。
