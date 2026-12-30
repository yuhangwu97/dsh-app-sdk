# 工具级人工审批

组合式 [createApp](composed-app.md#createapp) 可以让模型提出申请，由另一位有权用户决定是否执行。SDK 在请求审批时中断本轮生成，审批通过后执行一次已保存的工具调用。恢复不会重新调用模型，也不会把写入结果自动加入聊天记忆。

审批是**有条件的**：`approval.required` 可以是针对已校验输入的谓词。返回 `false` 时直接执行写入（不写持久化记录、不挂起），并使用确定性的幂等键与运行 ID；返回 `true` 时才挂起为 `pending_approval`。申请人可见的摘要用 `summary`（或别名 `message`）描述；回执查询在顶层 `readReceipt`、`approval.reconcile` 与顶层 `reconcile` 中三选一。

按组合式应用指南从当前源码构建后运行[退款示例](../examples/tool-approval.mjs)。各路径都使用合成会话和进程内数据，重启后无法恢复。已有 OpenAPI 规范时也可以[生成受审批的 POST 工具](openapi-tools.md)。

```sh
node examples/tool-approval.mjs auto        # 低于阈值：直接执行，不进入审批
node examples/tool-approval.mjs approve
node examples/tool-approval.mjs reject
node examples/tool-approval.mjs lost-reply
```

## tool

在工具声明中设置 `approval`，并向应用传入 `approvals: { name, version, store }`。工具的 `name` 标识操作，`approvals.name` 标识审批流程，两者均要保持稳定。`version` 是流程版本，`store` 是支持原子比较交换的检查点存储。`approval.required` 省略时默认为 `true`（总是挂起审批）；设置为谓词时，只有谓词返回 `true` 才挂起。

### 接入退款服务

下例中的鉴权、提交、回执查询和审批页由宿主提供。小额退款低于阈值时直接执行，无需审批；其余金额只有审批人明确同意后，SDK 才会尝试调用 `submitRefund`。

```ts
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const SMALL_LIMIT_CENTS = 5_000

const refund = tool({
  name: 'refund', description: '提交指定版本订单的退款申请',
  input: z.object({ id: z.string(), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: canAccessOrder,
  approval: {
    // 可选，默认 true。返回 false 时直接执行（不写持久化记录、不挂起）。
    required: ({ amountCents }) => amountCents > SMALL_LIMIT_CENTS,
    // 直接写入的业务幂等键（例如订单号）；未提供时回退参数哈希并在开发环境警告。
    idempotencyKey: ({ id }) => id,
    // summary（规范名）与 message（别名）二选一。
    summary: ({ id, revision, amountCents }) =>
      '申请退款 ' + id + '，订单版本 ' + revision + '，金额 ' + amountCents + ' 分',
    reviewer: (who, order, review) => canReview(who, order, review.owner),
    // 顶层 readReceipt 的别名；readReceipt / approval.reconcile / reconcile 三选一。
    reconcile: readRefundReceipt,
  },
  execute: submitRefund,
})
const app = await createApp({
  tenant, authenticate, model, tools: [refund],
  approvals: { name: 'returns', version: '1', store },
})

const result = await app.run(session, question)
if (result.status === 'pending_approval') {
  await showReviewRequest(result.runId, result.approval)
}
```

### `approval` 选项

| 选项 | 规则 |
| --- | --- |
| `required` | 可选，默认 `true`（总是挂起审批）。只接受字面量 `true` 或谓词 `(input) => boolean | Promise<boolean>`，其他值返回 `INVALID_INPUT`。谓词在 `authorize` / `checkAccess` 之后、针对已解析且不改变值的输入快照执行，且只在首次调用时求值；finalize、`approvalStatus`、`resume`、`reconcile` 都不会重新求值（已挂起的申请始终执行审批通过时的快照）。谓词抛错或返回非布尔值返回 `INVALID_INPUT`。 |
| `summary` / `message` | 二选一。`summary` 是规范名，`message` 作为别名保留。接受非空字符串或基于已校验输入返回脱敏摘要的函数，最多 2048 字符。摘要对申请人可见，应按纯文本展示。 |
| `reviewer` | 必填。`(who, input, { owner, decision, runId }) => boolean | Promise<boolean>`，核实审批人有权做出该决定；重启后会重新校验。 |
| `idempotencyKey` | 可选，`(input, who) => string | Promise<string>`（`who` 为 `{ tenant, user }`）；为直接执行与挂起审批写入提供业务幂等键：非空 ≤256 字符，首字符 `[A-Za-z0-9]`，其余 `[A-Za-z0-9._:@/#+-]`；非法声明/返回值/抛错 → `INVALID_INPUT`（`approval.idempotencyKey`）。挂起审批运行同样派生按租户/作用域/工具隔离的业务幂等键，并在同一业务键的后续审批运行通过时复用回执/重放完成状态，避免重复写入。未提供时直接写入回退参数哈希并在开发环境警告 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK`，挂起审批回退按运行生成的键。 |
| 回执查询 | 顶层 `readReceipt`、`approval.reconcile`、顶层 `reconcile` 三选一，签名相同：`(context: ApprovalContext) => { status: 'completed', output } | { status: 'failed' } | null`。没有 `approval` 时顶层的 `readReceipt` / `reconcile` 会被拒绝；`approval` 内再写 `readReceipt` 也会被拒绝。 |

**`required` 返回 `false` 时：**

- 在已配置 `approvals` 的作用域中：依次完成 `prepare`（如提供）、`authorize` 与 `checkAccess` 后，直接执行写入，不写持久化记录、不挂起。输出按输出 schema 校验并限制在 64 KiB 内；返回投影后的输出，并且在 `requiredTools` 中计为已完成回执。
- 没有审批宿主时（`createAgent` 或未配置 `approvals` 的网关）：顺序为 `prepare` → `authorize`（策略检查）→ `checkAccess` → `required` 谓词 → 再次 `checkAccess` → 直接执行（与审批作用域顺序一致）。未授权调用者（`authorize` 抛出 `DENIED`）或访问已撤销（`checkAccess` 抛错）会在谓词运行前被拒绝，谓词及其副作用不会执行，也不会返回 `NOT_CONFIGURED`；`required: true` 的未授权调用同样返回 `DENIED`。授权通过后，`required` 返回 `true` 仍以 `NOT_CONFIGURED`（`approval`）拒绝直接调用；谓词可撤销访问，其后的第二次 `checkAccess` 会阻止执行，写入不会发生。无效输入、谓词抛错或返回非布尔值仍为 `INVALID_INPUT`。
- 直接执行使用业务幂等键：写工具可声明 `approval.idempotencyKey?: (input, who) => string | Promise<string>`（`who` 为 `{ tenant, user }`，输入为解析后输入快照的克隆）。返回值必须是非空 ≤256 字符，首字符 `[A-Za-z0-9]`，其余 `[A-Za-z0-9._:@/#+-]`（例如 `orderId`）；非法声明/返回值/抛错 → `INVALID_INPUT`（`approval.idempotencyKey`），不执行写入。SDK 派生 `idempotencyKey = sha256(['business', tenant, scope, tool, businessKey])`（`approvalBusinessKey`）与 UUID 形状 `runId = sha256(['direct-run','business',tenant,scope,tool,businessKey])`（`approvalBusinessRunId`）；`scope` 为配置了 `approvals` 时的 `approvals.name`，否则为工具名；按租户/作用域/工具隔离；业务键被哈希，不传给下游。同一业务键重试得到同一 key/runId；不同业务键即使参数相同也是不同写入。未提供回调的旧工具回退到 `租户 + 作用域 + 工具 + 规范化参数` 的参数哈希键，开发环境每个 (scope, tool) 通过 `process.emitWarning` 发出一次 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK`（消息含工具/作用域，绝不回显参数；`NODE_ENV=production` 静默）。挂起审批运行在配置了 `approval.idempotencyKey` 时同样使用相同的 `approvalBusinessKey`（`execute` 与 `readReceipt` 共用）并支持跨运行业务键去重：后续以相同 `(tenant, scope, tool, businessKey)` 提交的审批仍需走完鉴权与审批人复核（不绕过 SoD），批准后若前序运行已完成或已记录回执，则直接对账/重放完成状态而不再重复执行写入；若前序运行已拒绝或确认失败，后续运行仍可继续执行。未配置 `approval.idempotencyKey` 时，挂起审批继续使用按运行持久化的键。

- 连接器/业务审批（`defineConnector` / `BusinessGateway` / `businessTools` / `businessBindings`）也支持连接器级 `idempotencyKey`：可传顶层 `idempotencyKey` / `required`，或嵌套 `approval: { required?, idempotencyKey? }`（`idempotencyKey(input, who)` 规则与上一条相同，并透传到工具审批）。`required` 默认 `true`，原有审批流程不变；当 `required` 返回 `false` 或启用直接条件写入时使用业务键派生直接执行的 key/runId，挂起审批写入在批准后同样使用该业务键进行跨运行回执复用与去重，同一业务键重试由下游按 `Idempotency-Key` 或回执对账去重，不同业务键即使参数相同也保持独立。`procurement-feishu` 模板传入 `idempotencyKey: ({ quoteId }) => quoteId`；非法或冲突配置返回 `INVALID_INPUT`。详见[连接器映射](connector-mapping.md)与[ERP 30 分钟接入](erp-integration-30min.zh-CN.md)。

`required` 返回 `true`（或省略）时，仍走原有的挂起 → `pending_approval` → `review`/`resume` → `reconcile` 流程。

## 由宿主规划待审批操作

当用户只提供业务意图，由服务端决定具体写操作时，可以在组合应用的 `approvals.router` 中同时声明 `planRoute` 和 `plan`。当前源码的[补货策略](../src/gateway/replenishment.ts)就是一个例子。模型只看到补货入口，调拨或采购由服务端根据库存、报价和预算选择。使用[内置补货预设](replenishment.md)时 SDK 自动绑定路由。`plan` 回调必须与显式 `planRoute` 一起声明；只提供 `plan` 而缺少 `planRoute` 会返回 `INVALID_INPUT`（旧的隐式 `replenishStock` 回退已移除）。普通审批工具无需配置规划路由。

以下自定义路由用 `requestReturn` 接受退货申请，由审批服务处理退款或换货。

```ts
const planRoute = { trigger: 'requestReturn', targets: ['refundOrder', 'replaceItem'] } as const
```

- 将 `trigger` 对应的工具放入应用的 `tools`。入口本身没有写权限，不设置 `requiresApproval`，脱离审批环境时应拒绝执行。每个 `target` 只在宿主审批服务中注册，`router.handles(name)` 必须接受它。禁止把目标操作再次暴露给模型或原生插件。
- `plan(input, context)` 校验输入和权限，读取真实业务数据。无需写入时返回可公开的字符串。需要审批时返回 `{ owner: context.principal, tool, input }`，`tool` 必须属于 `targets`，`input` 由服务端核定。规划阶段不得写入业务数据。
- SDK 核对申请人和目标，满足前置工具回执要求后中断模型调用。宿主的 `submit(draft, check)` 负责复核会话与业务权限、持久化申请并返回待审批回执。用 `status` 和 `resume` 实现查询及恢复，并在执行时重新检查审批权限和业务版本。

`plan` 回调必须与显式 `planRoute` 一起声明；只提供 `plan` 而缺少 `planRoute` 会返回 `INVALID_INPUT`。内置补货预设内部仍使用 `replenishStock` 作为规划入口，并自行绑定 `planRoute`。普通审批工具无需配置规划路由。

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

此方法返回 `{ runId, status }`。审批已保存、尚未取得执行权时，另带 `canResume: true`。该字段只提示原审批人可以继续，申请人始终只能查询。待审批时检查原工具参数的访问权限，决策后还会复核原审批人的权限。会话失效、跨租户、其他用户查询或权限撤回都会被拒绝。查询遵循应用的 `run` 权限、并发和审计策略，不消耗模型执行额度。持续观察后台任务可使用[任务客户端](task-client.md#followapproval)。

- `pending_approval` 表示等待独立审批人。申请人不能自行批准。
- `running` 表示已经通过审批，尚未确认执行结果。查询不会代替审批人执行、重发或核对写入。审批人按下文的恢复规则处理。
- `completed`、`rejected`、`failed` 分别表示完成、拒绝和已确认失败。只读查询不包含工具参数、审批人身份或业务回执正文。

## app.resume

`app.run` 和 `app.generate` 在需要审批时返回 `{ status: 'pending_approval', runId, approval: { tool, message } }`。[app.stream](runtime-events.md#appstream) 在 `approval.required` 事件的 `result` 中返回相同记录，本轮到此结束。

审批在服务端的独立请求中处理。应用必须核实审批人会话，展示服务端保存的原始摘要和业务信息。不能根据浏览器提交的金额、工具名、申请人或审批人决定执行内容。

```ts
const state = await app.resume(reviewerSession, runId, { decision: 'approve' })
if (state.status === 'running') {
  // 确认原调用已停止后，用原单恢复。
  await app.resume(reviewerSession, runId, { decision: 'reconcile' })
}
```

### 审批接口与返回值

`app.resume(reviewerSession, runId, { decision, signal })` 接受 `approve`、`reject` 或 `reconcile`，其中 `signal` 可选。成功返回 `{ runId, status }`，不含工具原始输出。待审批时只能同意或拒绝。审批请求中断、没有收到响应时，原审批人可以直接用同一 `runId` 提交 `reconcile`。服务端根据存储的状态决定是否执行，客户端无需传入 `canResume`。

| 状态 | 含义与下一步 |
| --- | --- |
| `pending_approval` | 已保存待审批快照。仅申请阶段返回。用原 `runId` 和独立审批人的会话选择 `approve` 或 `reject`。 |
| `rejected` | 拒绝已记录，未执行业务写入。 |
| `completed` | 已收到符合输出契约的成功结果。通过宿主的授权查询接口读取业务详情。 |
| `running` 且 `canResume: true` | 已批准，尚未取得执行权。原审批人用 `reconcile` 或再次 `approve`，服务端复核权限并原子取得执行权后，按审批快照首次派发。 |
| 其余 `running` | 已取得执行权，结果尚未确认。原审批人用 `reconcile` 只查回执。重复 `approve` 不会再次调用工具。 |
| `failed` | 下游明确回执失败。由业务方决定后续处理，SDK 不会自动重试。 |

### 多实例并发与恢复

内置工具审批要求各实例使用相同的流程名称、版本和工具定义，共享支持强一致读取与原子比较交换的存储。同一审批人同时提交相同决定时，只有取得执行权的实例能调用工具。其他实例复核会话、申请人的资源权限、原审批人和已保存的决定后，返回当前进度。不同审批人或相反的决定会被拒绝。自定义 `router` 需自行实现这些约束。

- 如果实例在保存批准决定后、取得执行权前退出，原审批人可用原单号再次提交 `approve` 或 `reconcile`。并发请求中只有一个能首次派发，其余请求可能先读到 `canResume: true`。
- 取得执行权后，其他实例不能接管。确认原调用已停止后再核对回执。并发核对可能多次查询下游，只有一个请求能保存终态。未查到回执时保留 `running`，包括取得执行权后尚无下游记录的情况。
- 检查点存储报错或响应丢失时，先查询原单。检查点读写异常仍会报告给调用方，无法据此判定业务写入失败。

## 宿主契约

- `authorize(owner, input)` 核实申请人对资源的持续权限。`reviewer(who, input, { owner, decision, runId })` 核实审批人的业务权限。两者会重复调用，应无副作用。审批人与申请人必须同租户、不同用户。恢复时必须使用原审批人。业务层应重新校验原申请人的账号和资格。
- `summary`（或别名 `message`）仅限可信静态文本或根据已校验参数生成的脱敏摘要。摘要可见于申请人响应，最多 2048 字符。审批页应作为纯文本展示。含金额、收款方等关键字段时，须保证审批人看见完整且可信的交易内容。
- 审批参数须为可无损保存的 JSON，输入校验不能改变值。不要依赖自动填充默认值或类型转换。工具参数和审批内容保存在宿主提供的存储中，请根据业务敏感性设置访问、加密和保留策略。
- `execute(input, ctx)` 获得 `principal`（原申请人）、`runId`、`idempotencyKey`、`signal` 和 `checkAccess()`。业务服务须原子校验资源归属、版本和资格，并按幂等键完成写入和回执记录。SDK 的执行权互斥不能替代下游事务。
- `readReceipt(ctx)`（或其别名 `approval.reconcile` / `reconcile`）按同一幂等键返回 `{ status: 'completed', output }`、`{ status: 'failed' }` 或 `null`。仅在下游明确确认未成功且不会再提交时返回 `failed`，状态不明返回 `null`。成功回执与直接返回值均按 `output` 校验，异常或无效结果保持待核对。
- 生产环境使用支持原子比较交换的持久化 [CheckpointStore](durable.md)，例如 [postgresCheckpointStore](postgres.md)。`approvals.name` 在同一租户内应唯一，升级工具语义时更新 `version` 并为历史单保留旧版本。没有审批宿主时，`required` 返回 `false` 的工具按上述规则直接执行；`required` 为 `true`（或省略）的工具拒绝直接调用。每轮只受理首个待审批调用，普通工具仍可能并发执行，所有有副作用的操作均应单独配置审批。

新接入的外部系统可使用[标准业务回执连接器](business-receipt-connector.md)，同时核对两项原单标识和业务对象绑定。参见[Go 与 Python 双实例归档流程](artifact-registry.md)。

### 用 createReceiptConnector 核实失败回执

从 `@yuhangwu97/dsh-app-sdk/app` 导入 `createReceiptConnector`。适配器可为 `dispatch` 和 `lookup` 共用的回执增加 `verifyFailure(request, receipt, context)`。未配置时，SDK 继续把回执交给原来的 `verify`，不会根据业务字段名推断失败。

- 只有下游确认失败且不会再提交，才核对回执与原业务请求的绑定，提取回执中的 `{ runId, idempotencyKey }` 返回。若下游协议仅提供与同步调用绑定的明确拒绝，须先校验包含这两个键和业务参数的持久化派发绑定，不能直接信任 `context`。SDK 会比对原单的两个键。成功候选返回 `null`，交由 `verify` 校验并生成输出。
- 状态未知时让 `dispatch` 或 `lookup` 返回 `null`。回执无法验证时抛错。超时、查无记录、键不匹配都不能据此认定终态。
- 日志存储必须按双键和原请求快照，原子地把 `running` 更新为 `failed` 或 `completed`，终态不可覆盖。并发写入只接受完全相同的结果。失败落账后，重复调用 `readReceipt` 都返回 `{ status: 'failed' }`。
- 把连接器的 `execute` 和 `readReceipt` 直接绑定到工具。派发当次已核实并保存失败时，`execute` 抛出专用的 `TOOL_FAILED` 错误，审批会再从本步骤的 `readReceipt` 核实失败后返回 `failed`。普通异常、替换执行上下文或包装该错误时，审批会保持 `running`，原审批人可用 `reconcile` 查回原单。

## 审批没有完成时

| 情况 | 宿主处理 |
| --- | --- |
| `MISSING_RECEIPT` | 审批前必须先拿到其余 `requiredTools` 的回执。将前置查询安排在提出申请之前 |
| `DENIED` | 检查是否跨租户、自审、切换了审批人，原申请人已失去权限，或审批流程名称、版本不匹配。不要换用户绕过检查 |
| `INVALID_INPUT` | 核对原始 `runId`、当前状态和决策。例如待审批状态不接受 `reconcile` |
| `running` 或回执查询报错 | 确认原执行已停止，原审批人用同一 `runId` 执行 `reconcile`。未查到回执时继续保留原单，禁止再次写入 |
