# 接入外部系统的写入与回执

从当前源码构建的 `@yuhangwu97/dsh-app-sdk/app` 导入 `createBusinessReceiptConnector`。它把第三方的提交和查询接到[工具审批](tool-approval.md)的 `execute`、`readReceipt`。已有 `createReceiptConnector` 继续接受原有业务回执，不会自动解释其中的 `status`。

接入前确认第三方能按原单防重、查询原写入，并能证明回执属于本次操作。没有这些能力时，保留待核对记录，由业务人员查证。SDK 无法替第三方保证事务提交，也无法靠一次超时判断写入失败。

## 回执约定

`dispatch` 和 `lookup` 使用同一类型 `BusinessReceipt<成功凭据, 失败凭据>`。终态必须同时携带 `runId`、`idempotencyKey`、`binding` 和非空的 `receipt`。前两个字段来自原单，`binding` 为区分租户、业务对象、操作、版本及关键参数的稳定非空字符串。可采用服务端持久化的唯一引用。绑定值与回执均从可信业务系统取得。

| 第三方结果 | 适配器返回的状态 | 审批与恢复 |
| --- | --- | --- |
| 已提交且有成功凭据 | `completed` | SDK 先核对双键和绑定，再由 `verify` 校验业务事实并返回精简输出 |
| 已明确拒绝，且保证不会再提交 | `failed_final` | 只有 `verifyFailure` 明确返回 `true` 才记录 `failed` |
| 受理中，如 `pending` 或已知的异步排队 | `processing` | 原单保持 `running`，只查进度 |
| 超时、查无记录、回执丢失或无法判断 | `unknown` | 原单保持 `running`，按原号核对 |

两种未决状态都只需返回 `{ status }`。首次派发未获终态时，`execute` 抛出 `MISSING_RECEIPT`，审批保留执行记录。核对时仍未确定，`readReceipt` 返回 `null`，若并发操作已完成同一请求则返回其终态。无效状态、终态缺字段、双键或对象不符、失败凭据未通过验证都会阻止落账。派发后的异常也不会触发重发。

## 示例：发布已审批的工单版本

下例假设工单系统在审批时保存了唯一的发布引用 `binding`，提交和查单都会返回原双键及该引用。宿主实现 `tickets` 和 `journal`，校验第三方响应的来源、格式和字段类型。示例约定 `VERSION_REJECTED` 且 `final: true` 表示此单永久拒绝，换供应商时应按其实际拒绝协议校验。

```ts
import {
  AppError, createBusinessReceiptConnector,
  type BusinessReceipt, type ReceiptConnectorContext, type ReceiptJournal, type ReceiptKey,
} from '@yuhangwu97/dsh-app-sdk/app'

type Input = { ticketId: string; revision: number }
type Request = Input & { tenant: string; owner: string; binding: string }
type Output = { reference: string }
type Success = Input & Output
type Failure = Input & { code: string; final: boolean }
type Reply = null | { state: 'pending' }
  | (ReceiptKey & { binding: string } & (
      | { state: 'published'; proof: Success }
      | { state: 'refused'; proof: Failure }
    ))

declare const journal: ReceiptJournal<Request, Output>
declare const tickets: {
  approved(input: Input, ctx: ReceiptConnectorContext): Promise<Request | null>
  checkVersion(request: Request, ctx: ReceiptConnectorContext): Promise<void>
  publish(request: Request, ctx: ReceiptConnectorContext): Promise<Reply>
  lookup(request: Request, ctx: ReceiptConnectorContext): Promise<Reply>
}

function normalize(reply: Reply): BusinessReceipt<Success, Failure> {
  if (!reply) return { status: 'unknown' }
  if (reply.state === 'pending') return { status: 'processing' }
  const { runId, idempotencyKey, binding } = reply
  const original = { runId, idempotencyKey, binding }
  if (reply.state === 'published')
    return { ...original, status: 'completed', receipt: reply.proof }
  if (reply.state === 'refused' && reply.proof.final === true)
    return { ...original, status: 'failed_final', receipt: reply.proof }
  return { status: 'unknown' }
}

const connector = createBusinessReceiptConnector<Input, Request, void, Success, Output, Failure>({
  journal,
  async request(input, ctx) {
    const row = await tickets.approved(input, ctx)
    return row && row.tenant === ctx.principal.tenant && row.owner === ctx.principal.user &&
      row.ticketId === input.ticketId && row.revision === input.revision ? row : null
  },
  binding: req => req.binding,
  preflight: (req, ctx) => tickets.checkVersion(req, ctx),
  async dispatch(req, _, ctx) { return normalize(await tickets.publish(req, ctx)) },
  async lookup(req, ctx) { return normalize(await tickets.lookup(req, ctx)) },
  verify(req, proof) {
    if (proof.ticketId !== req.ticketId || proof.revision !== req.revision ||
        typeof proof.reference !== 'string' || !proof.reference.trim())
      throw new AppError('INVALID_OUTPUT')
    return { reference: proof.reference }
  },
  verifyFailure(req, proof) {
    return proof.ticketId === req.ticketId && proof.revision === req.revision &&
      proof.code === 'VERSION_REJECTED' && proof.final === true
  },
})
```

在[工具声明](tool-approval.md#tool)中直接绑定 `execute: connector.execute` 和 `readReceipt: connector.readReceipt`，保留 `authorize`、独立审批人校验和输出校验。宿主的提交与查询均用原申请人身份，传递 `ctx.signal`，在外部访问前执行 `await ctx.checkAccess()`。写入端还需在事务内复核资格、版本和幂等键。关闭会自动重试写请求的客户端策略。

`request` 返回经审批且可持久化的纯数据快照。用 `preflight` 做只读检查，若需临时内容可将第三个泛型 `void` 改为其类型并从 `preflight` 返回，只有 `dispatch` 能收到该参数。令牌、连接对象及临时文件内容留在宿主侧。若第三方仅返回一个派发引用，须先核对它能唯一证明原双键和业务快照，再从持久记录还原双键。直接把当前上下文的键填入无关联回执会丢失原单证明。

## 日志和恢复

1. 每个连接器及租户隔离日志。按双键一起读取，原子插入时同时约束业务申请号与原单的唯一关系。数据库的 `compareAndSwap` 仅在实际写入一条记录时返回布尔值 `true`。执行权由首次插入 `running` 的请求取得，重复调用不会再次派发。
2. 终态只能由原双键和相同请求快照的 `running` 记录原子更新，写入后不可覆盖。终态竞争时 SDK 回读原单，只有请求、状态和输出都一致才接受。已完成单直接重用输出。查单不能按“最近一条”、文件名或单独一个键猜测对象。
3. 若预检失败且成功占用未派发记录，日志可确认该单从未写出。默认省略 `findUnclaimed(ctx)`，查不到日志时保持待核对。正常执行在读取审批快照和预检期间也尚未写日志，此时若核对方抢先插入 `failed` 就会阻止正常派发。只有跨进程确认原执行已停止、日志完整且可按原双键唯一定位审批快照，才可在崩溃恢复时显式启用此回调。无法证明时返回 `null`。只有原子插入成功、从而阻止后续派发，才可据此记录失败。
4. 客户端持久化 `runId`，通过 `app.approvalStatus` 或[任务订阅](task-client.md#followapproval)只读查询。遇到 `pending`、`processing`、`unknown`、断线或刷新均不可重新提交。确认原调用停止后，由原审批人调用 `app.resume(reviewerSession, runId, { decision: 'reconcile' })`。已经取得执行权的单只查原回执。仅 `canResume: true` 表示尚未取得执行权，恢复可进行首次派发。

从旧入口迁移时保留原双键、快照字段、日志和输出结构。将旧的 `null` 结果映射为 `unknown` 或有依据的 `processing`，让失败校验明确返回布尔值。历史单无法证明绑定时保持待核对，禁止补发。可参考[外部制品登记示例](../examples/artifact-archive/registry-store.mjs)及[登记服务适配](../examples/artifact-archive/registry.mjs)。
