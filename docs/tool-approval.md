# 工具级人工审批

组合式 [createApp](composed-app.md#createapp) 可以让模型提出申请，由另一位有权用户决定是否执行。SDK 在请求审批时中断本轮生成，审批通过后执行一次已保存的工具调用。恢复不会重新调用模型，也不会把写入结果自动加入聊天记忆。

按组合式应用指南从当前源码构建后运行[退款示例](../examples/tool-approval.mjs)。三种路径都使用合成会话和进程内数据，重启后无法恢复。已有 OpenAPI 规范时也可以[生成受审批的 POST 工具](openapi-tools.md)。

```sh
node examples/tool-approval.mjs approve
node examples/tool-approval.mjs reject
node examples/tool-approval.mjs lost-reply
```

## tool

在工具声明中设置 `approval.required: true`，并向应用传入 `approvals: { name, version, store }`。工具的 `name` 标识操作，`approvals.name` 标识审批流程，两者均要保持稳定。`version` 是流程版本，`store` 是支持原子比较交换的检查点存储。

### 接入退款服务

下例中的鉴权、提交、回执查询和审批页由宿主提供。只有审批人明确同意后，SDK 才会尝试调用 `submitRefund`。

```ts
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const refund = tool({
  name: 'refund', description: '提交指定版本订单的退款申请',
  input: z.object({ id: z.string(), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: canAccessOrder,
  approval: {
    required: true,
    message: ({ id, revision }) => '申请退款 ' + id + '，订单版本 ' + revision,
    reviewer: (who, order, review) => canReview(who, order, review.owner),
  },
  execute: submitRefund,
  readReceipt: readRefundReceipt,
})
const app = createApp({
  tenant, authenticate, model, tools: [refund],
  approvals: { name: 'returns', version: '1', store },
})

const result = await app.run(session, question)
if (result.status === 'pending_approval') {
  await showReviewRequest(result.runId, result.approval)
}
```

## 由宿主规划待审批操作

当用户只提供业务意图，由服务端决定具体写操作时，可以在组合应用的 `approvals.router` 中同时声明 `planRoute` 和 `plan`。当前源码的[补货策略](../src/gateway/replenishment.ts)就是一个例子。模型只看到补货入口，调拨或采购由服务端根据库存、报价和预算选择。使用[内置补货预设](replenishment.md)时 SDK 自动绑定路由。

以下自定义路由用 `requestReturn` 接受退货申请，由审批服务处理退款或换货。

```ts
const planRoute = { trigger: 'requestReturn', targets: ['refundOrder', 'replaceItem'] } as const
```

- 将 `trigger` 对应的工具放入应用的 `tools`。入口本身没有写权限，不设置 `requiresApproval`，脱离审批环境时应拒绝执行。每个 `target` 只在宿主审批服务中注册，`router.handles(name)` 必须接受它。禁止把目标操作再次暴露给模型或原生插件。
- `plan(input, context)` 校验输入和权限，读取真实业务数据。无需写入时返回可公开的字符串。需要审批时返回 `{ owner: context.principal, tool, input }`，`tool` 必须属于 `targets`，`input` 由服务端核定。规划阶段不得写入业务数据。
- SDK 核对申请人和目标，满足前置工具回执要求后中断模型调用。宿主的 `submit(draft, check)` 负责复核会话与业务权限、持久化申请并返回待审批回执。用 `status` 和 `resume` 实现查询及恢复，并在执行时重新检查审批权限和业务版本。

已有 v0.8.0 路由只提供 `plan` 时继续使用原来的 `replenishStock` 入口。新增业务请显式声明 `planRoute`。普通审批工具无需配置规划路由。

## app.approvalStatus

v0.6.0 新增申请人只读查询。使用同一应用配置与审批存储，在服务端传入原申请人当前会话和原单号。

```ts
const progress = await app.approvalStatus(ownerSession, runId, signal)
if (progress.status === 'completed') {
  // 由宿主在读取时再次校验订单权限并过滤回执字段。
  return orders.readReceiptFor(ownerSession, runId)
}
return progress
```

此方法只返回 `{ runId, status }`。待审批时检查原工具参数的访问权限，决策后还会复核原审批人的权限。会话失效、跨租户、其他用户查询或权限撤回都会被拒绝。查询遵循应用的 `run` 权限、并发和审计策略，不消耗模型执行额度。持续观察后台任务可使用[任务客户端](task-client.md#followapproval)。

- `pending_approval` 表示等待独立审批人。申请人不能自行批准。
- `running` 表示已经通过审批，尚未确认执行结果。查询不会代替审批人执行、重发或核对写入。审批人按下文的恢复规则处理。
- `completed`、`rejected`、`failed` 分别表示完成、拒绝和已确认失败。只读查询不包含工具参数、审批人身份或业务回执正文。

## app.resume

`app.run` 和 `app.generate` 在需要审批时返回 `{ status: 'pending_approval', runId, approval: { tool, message } }`。[app.stream](runtime-events.md#appstream) 在 `approval.required` 事件的 `result` 中返回相同记录，本轮到此结束。

审批在服务端的独立请求中处理。应用必须核实审批人会话，展示服务端保存的原始摘要和业务信息。不能根据浏览器提交的金额、工具名、申请人或审批人决定执行内容。

```ts
const state = await app.resume(reviewerSession, runId, { decision: 'approve' })
if (state.status === 'running') {
  // 确认原调用已停止后，只查询原回执。
  await app.resume(reviewerSession, runId, { decision: 'reconcile' })
}
```

### 审批接口与返回值

`app.resume(reviewerSession, runId, { decision, signal })` 接受 `approve`、`reject` 或 `reconcile`，其中 `signal` 可选。成功返回 `{ runId, status }`，不含工具原始输出。待审批时只能同意或拒绝，业务结果不确定时才核对回执。

| 状态 | 含义与下一步 |
| --- | --- |
| `pending_approval` | 已保存待审批快照。仅申请阶段返回。用原 `runId` 和独立审批人的会话选择 `approve` 或 `reject`。 |
| `rejected` | 拒绝已记录，未执行业务写入。 |
| `completed` | 已收到符合输出契约的成功结果。通过宿主的授权查询接口读取业务详情。 |
| `running` | 已占用执行权，结果尚未确认。保留原 `runId`，由原审批人查回执。不得重新发起申请或重发写入。 |
| `failed` | 下游明确回执失败。由业务方决定后续处理，SDK 不会自动重试。 |

## 宿主契约

- `authorize(owner, input)` 核实申请人对资源的持续权限。`reviewer(who, input, { owner, decision, runId })` 核实审批人的业务权限。两者会重复调用，应无副作用。审批人与申请人必须同租户、不同用户。恢复时必须使用原审批人。业务层应重新校验原申请人的账号和资格。
- `message` 仅限可信静态文本或根据已校验参数生成的脱敏摘要。摘要可见于申请人响应，最多 2048 字符。审批页应作为纯文本展示。含金额、收款方等关键字段时，须保证审批人看见完整且可信的交易内容。
- 审批参数须为可无损保存的 JSON，输入校验不能改变值。不要依赖自动填充默认值或类型转换。工具参数和审批内容保存在宿主提供的存储中，请根据业务敏感性设置访问、加密和保留策略。
- `execute(input, ctx)` 获得 `principal`（原申请人）、`runId`、`idempotencyKey`、`signal` 和 `checkAccess()`。业务服务须原子校验资源归属、版本和资格，并按幂等键完成写入和回执记录。SDK 的执行权互斥不能替代下游事务。
- `readReceipt(ctx)` 按同一幂等键返回 `{ status: 'completed', output }`、`{ status: 'failed' }` 或 `null`。仅在下游明确确认未成功且不会再提交时返回 `failed`，状态不明返回 `null`。成功回执与直接返回值均按 `output` 校验，异常或无效结果保持待核对。已审批但尚未占用执行权时，原审批人可再次提交 `approve` 继续。已占用执行权后重复 `approve` 不会再次调用工具。
- 生产环境使用支持原子比较交换的持久化 [CheckpointStore](durable.md)，例如 [postgresCheckpointStore](postgres.md)。`approvals.name` 在同一租户内应唯一，升级工具语义时更新 `version` 并为历史单保留旧版本。没有审批宿主时，该工具拒绝直接调用。每轮只受理首个待审批调用，普通工具仍可能并发执行，所有有副作用的操作均应单独配置审批。

## 审批没有完成时

| 情况 | 宿主处理 |
| --- | --- |
| `MISSING_RECEIPT` | 审批前必须先拿到其余 `requiredTools` 的回执。将前置查询安排在提出申请之前 |
| `DENIED` | 检查是否跨租户、自审、切换了审批人，原申请人已失去权限，或审批流程名称、版本不匹配。不要换用户绕过检查 |
| `INVALID_INPUT` | 核对原始 `runId`、当前状态和决策。例如待审批状态不接受 `reconcile` |
| `running` 或回执查询报错 | 确认原执行已停止，原审批人用同一 `runId` 执行 `reconcile`。未查到回执时继续保留原单，禁止再次写入 |
