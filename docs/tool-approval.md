# 工具级人工审批 · Tool approval

组合式 [createApp](app.md) 可以让模型提出申请，由另一位有权用户决定是否执行。SDK 在请求审批时中断本轮生成，审批通过后执行一次已保存的工具调用。恢复不会重新调用模型，也不会把写入结果自动加入聊天记忆。

从源码构建后运行[离线示例](../examples/tool-approval.mjs)。三种路径都只使用进程内数据。

```sh
node examples/tool-approval.mjs approve
node examples/tool-approval.mjs reject
node examples/tool-approval.mjs lost-reply
```

## 接入退款服务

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

审批在服务端的独立请求中处理。应用必须核实审批人会话，展示服务端保存的原始摘要和业务信息。不能根据浏览器提交的金额、工具名、申请人或审批人决定执行内容。

```ts
const state = await app.resume(reviewerSession, runId, { decision: 'approve' })
if (state.status === 'running') {
  // 确认原调用已停止后，只查询原回执。
  await app.resume(reviewerSession, runId, { decision: 'reconcile' })
}
```

| 状态 | 含义与下一步 |
| --- | --- |
| pending_approval | 已保存待审批快照。用原 runId 和独立审批人的会话选择 approve 或 reject。 |
| rejected | 拒绝已记录，未执行业务写入。 |
| completed | 已收到符合输出契约的成功结果。通过宿主的授权查询接口读取业务详情。 |
| running | 已占用执行权，结果尚未确认。保留原 runId，由原审批人查回执。不得重新发起申请或重发写入。 |
| failed | 下游明确回执失败。由业务方决定后续处理，SDK 不会自动重试。 |

## 宿主契约

- `authorize(owner, input)` 核实申请人对资源的持续权限。`reviewer(who, input, { owner, decision, runId })` 核实审批人的业务权限。两者会重复调用，应无副作用。审批人与申请人必须同租户、不同用户。恢复时必须使用原审批人。业务层应重新校验原申请人的账号和资格。
- `message` 仅限可信静态文本或根据已校验参数生成的脱敏摘要。摘要可见于申请人响应，最多 2048 字符。审批页应作为纯文本展示。含金额、收款方等关键字段时，须保证审批人看见完整且可信的交易内容。
- 审批参数须为可无损保存的 JSON，输入校验不能改变值。不要依赖自动填充默认值或类型转换。工具参数和审批内容保存在宿主提供的存储中，请根据业务敏感性设置访问、加密和保留策略。
- `execute(input, ctx)` 获得 `principal`（原申请人）、`runId`、`idempotencyKey`、`signal` 和 `checkAccess()`。业务服务须原子校验资源归属、版本和资格，并按幂等键完成写入和回执记录。SDK 的执行权互斥不能替代下游事务。
- `readReceipt(ctx)` 按同一幂等键返回 `{ status: 'completed', output }`、`{ status: 'failed' }` 或 `null`。仅在下游明确确认未成功且不会再提交时返回 failed，状态不明返回 null。成功回执与直接返回值均按 output 校验，异常或无效结果保持待核对。已审批但尚未占用执行权时，原审批人可再次提交 approve 继续。已占用执行权后重复 approve 不会再次调用工具。
- 生产环境使用支持原子比较交换的持久化 [CheckpointStore](durable.md)，例如 [postgresCheckpointStore](postgres.md)。应用名在同一租户内应唯一，升级工具语义时更新 version 并为历史单保留旧版本。没有审批宿主时，该工具拒绝直接调用。每轮只受理首个待审批调用，普通工具仍可能并发执行，所有有副作用的操作均应单独配置审批。

## English summary

Use a composed app with an application-specific name, version and durable checkpoint store. Configure a tool with an owner authorization check, a required review gate, a safe summary, a write handler and a receipt reader. The first gated call interrupts generation and returns a run ID. A different authorized user in the same tenant must approve or reject that exact snapshot. The original reviewer can reconcile an uncertain write using the same run ID. Reconciliation reads the downstream receipt and never replays the write. Store the idempotency key and receipt atomically with the business change. The [example](../examples/tool-approval.mjs) uses synthetic sessions and volatile storage for local demonstration only.
