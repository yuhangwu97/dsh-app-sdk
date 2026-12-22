财务主管刚刚批准了一笔 4,200 元的报销入账，工作进程向 ERP 发起记账请求，网络在返回响应前突然中断。此刻数据库里的流程记录停在 `running`，调用方拿到一个超时错误——没有人知道下游总账究竟是根本没收到请求，还是已经记账成功却丢了回执。生产事故里最常见的重复入账、重复扣款和双份面单，几乎都始于在这种状态不明时“自动重试一下”。

## 超时为什么必然制造“结果不明”

持久化工作流的检查点存储（例如 PostgreSQL 的 `dsh_app.checkpoints`）与下游业务系统（ERP、支付网关、物流承运商）分属两个独立事务，不存在跨系统两阶段提交。当工作进程认领一个步骤并把状态改为 `running` 之后，至少存在三种外表完全相同的失败现场：

1. 请求在到达下游前丢包或被拒，外部世界没有任何变化；
2. 下游已经提交记账，但回执在网络超时、进程崩溃或解析异常时丢失；
3. 下游成功返回，但工作进程在落盘结果前收到 `AbortSignal` 取消、发生权限撤销，或写回检查点时数据库断连。

对调用方而言，三种情况都表现为一次异常退出。如果框架遇到抛错就自动重放，第 2、3 种情况会立刻把已经生效的副作用再执行一遍；哪怕步骤声明了幂等，只要下游没有真正核对幂等键或窗口已过，盲目重试同样会把一笔账记成两笔。

## 用 `plan` 摘要、CAS 转换和确定性幂等键锁死在途运行

`workflow({ durable })` 是同一持久化引擎的流式 API（见[工作流](../../docs/workflow.zh-CN.md)）；本文使用低层的 [`durableWorkflow`](../../src/orchestration/durable.ts) 导出，二者恢复规则相同。它没有试图伪造“恰好一次执行”，而是通过状态机不变量把每次状态推进和边界责任钉死：

- **运行 ID 唯一性与 SHA-256 `plan` 摘要**：检查点键由 `durable.v1.` 拼接 `sha256([owner.tenant, name, runId])` 生成，同一租户和流程名下的 `runId` 只能使用一次，防止不同版本或用户借同一 ID 创建平行认领。流程定义时，SDK 把所有节点的 `[name, kind, idempotent]`（开启 `reconcileOnError` 时追加 `'reconcileOnError'` 标记）计算为 SHA-256 存入 `row.plan`。重启后如果步骤顺序、幂等标记或恢复策略被改动，`load()` 会直接返回 `DENIED`。
- **乐观 CAS 状态推进**：每一次落盘都通过 `store.compareAndSwap(key, expectedRaw, nextRaw)` 完成（在 [PostgreSQL 检查点存储](../../src/knowledge/adapters/postgres.ts) 中对应 `INSERT ... ON CONFLICT DO NOTHING` 或 `UPDATE ... WHERE tenant=$1 AND key=$2 AND value=$4`）。认领前冲突抛出 `INVALID_INPUT`；结束写入冲突（`finalizing = true`）则抛出 `RUNTIME_FAILED`（`durable finalization conflict`），避免覆盖其他进程已确认的状态。
- **跨尝试稳定的确定性 `idempotencyKey`**：每个步骤上下文的幂等键固定为 `sha256([owner.tenant, name, version, runId, owner.user, step])`——刻意**不包含 `attempt`**。同一次运行的同一步骤在显式重试时始终携带完全相同的键，下游系统可以据此去重。
- **严格 JSON 快照与重启后历史审批复核**：`snapshot()` 要求状态经过 `JSON.parse(JSON.stringify(data))` 后与原对象深度严格相等，且 UTF-8 长度不超过 65,536 字节，拒绝 `Date`、`undefined`、`NaN` 和循环引用。更重要的是，`access()` 在每次加载、执行和对账前后，不仅调用顶层 `authorize`，还会把 `row.reviews` 中**每一条历史审批记录**连同原始审批快照重新交给对应的 `.approval` 断言复核，并由 `validateCursor()` 核对当前待执行数据与最近一次审批快照完全一致。即便进程重启后某位历史审批人已被撤权，后续执行和结果读取也会立即被 `DENIED` 拦下。

## 把不确定错误转为显式对账：`reconcileOnError` 与 `readReceipt`

默认策略下，步骤回调抛错会把状态写为 `failed`。但对“可能已提交外部写入”的关键步骤（如总账入账、扣款、发单），直接记为 `failed` 依然危险——尤其是步骤同时带了 `idempotent: true` 时，操作员可能误以为下游明确失败而发起重试。

为此，[durableWorkflow](../../src/orchestration/durable.ts) 提供了 `reconcileOnError: true` 与只读回调 `readReceipt(ctx)` 的组合配置：

```ts
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const ledger = durableWorkflow<{ voucherId: string; cents: number }>({
  name: 'erp-posting',
  version: '1',
  store: postgresCheckpointStore({ tenant: 'shop', pool: workflowPool }),
  authorize: (scope) => checkRunAccess(scope),
})
  .approval('finance', (draft, review) => canApproveVoucher(draft, review))
  .step(
    'post',
    async (draft, ctx) => {
      await ctx.checkAccess()
      const posted = await erpClient.postVoucher(draft, ctx.idempotencyKey, ctx.signal)
      return { entryId: posted.entryId }
    },
    {
      reconcileOnError: true,
      readReceipt: async (ctx) => {
        const receipt = await erpClient.getReceiptByKey(ctx.idempotencyKey)
        if (receipt?.state === 'POSTED') {
          return { status: 'completed', output: { entryId: receipt.entryId } }
        }
        if (receipt?.state === 'REJECTED_FINAL') {
          return { status: 'failed' }
        }
        // 超时或查无记录都不等于失败，保持原 running 认领不变
        return null
      },
    },
  )

// 确认原工作进程已停止写入后，由获授权操作员显式对账指定尝试
const progress = await ledger.reconcile(runId, owner, { step: 'post', attempt: 1 })
```

开启 `reconcileOnError: true` 后，状态机行为发生三项关键变化：

1. **强制绑定对账能力与计划摘要**：定义时必须同时提供 `readReceipt`，否则直接拒绝；`'reconcileOnError'` 会写进 `plan` 哈希，历史运行无法在重启时悄悄降级该策略。
2. **抛错或非法输出保留 `running` 现场**：只要 `post` 抛错或返回无法安全序列化的数据，`advance()` 不会把状态改成 `failed`，而是原样保留本次 `attempt` 的 `running` 认领与幂等键。哪怕步骤标记了 `idempotent: true`，在权威回执证明失败之前也无法触发 `retry()`。
3. **显式对账与单赢家 CAS 结算**：`reconcile(runId, owner, { step, attempt })` 只接受精确匹配当前 `running` 尝试的请求，在调用 `readReceipt` 前后会双重核对 `execute`、`reconcile` 权限与全部历史审批：
   - 返回 `{ status: 'completed', output }` 时，校验并快照化 `output`，通过 CAS 推进到下一步的 `ready` 或整个流程的 `completed`；
   - 返回 `{ status: 'failed' }` 时，通过 CAS 落盘 `failed`，之后才允许对幂等步骤显式调用 `retry()`；
   - 返回 `null` 时原样返回 `running`，不臆断失败。

`reconcile` **永远不会自动派发下一步**——操作员需根据返回进度单独调用 `resume`、`review` 或 `result`。如果两名操作员（或延迟苏醒的原工作进程与操作员）同时结算同一条认领，只有一个 CAS 能胜出，另一方收到 `INVALID_INPUT`（工作进程收尾冲突为 `RUNTIME_FAILED`），重新读取 `status` 即可，绝不会触发第二次业务写入。这一双连接竞争已在 [PostgreSQL 持久化集成测试](../../test/integration/durable-postgres.test.mjs) 中实测验证。

## 知识库批量同步的同类设计：部分冲突回执与可恢复批次

“绝不猜测中间状态、只交回确切回执”的思路同样贯穿了知识库增量同步。在 [批量同步实现](../../src/knowledge/sync.ts) 中，由于每篇文档可能触发独立的外部向量推理，原子性以**单篇文档**为单位：整批先做全量预检，随后按输入顺序逐篇写入。

当调用方为 `syncKnowledge`、`gateway.sync` 或 `POST /v1/sync` 传入 `reportPartial: true` 时，版本竞争不再笼统返回 HTTP 400 `INVALID_INPUT`，而是抛出 `SyncConflictError`（HTTP 409 `REVISION_CONFLICT`，或已开启 SSE 的终止错误事件）：

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "completed": [
      { "id": "policy-2025", "status": "removed" }
    ]
  }
}
```

- **预检冲突省略 `completed`**：说明一篇文档都尚未写入。
- **写入中途冲突携带前缀回执 `completed`**：按原输入顺序列出冲突前已处理的条目（空数组表示首项即冲突），调用方立刻知道 `changes[completed.length]` 发生了并发改写，后续条目完全没有执行；返回前还会重新调用 `checkWrite()` 复核当前写入授权。
- **网络、存储或模型异常绝不伪造回执**：这些错误的结果不明，SDK 直接透传异常而不附带 `completed`。

如果离线批处理任务需要跨越进程崩溃或连接断开，可以使用 [服务端批次恢复工具](../../src/knowledge/sync-batch.ts) 的 `createSyncBatches`。它把原始 Markdown 留在宿主源系统中，只在 `postgresCheckpointStore` 里保存租户/来源/读者/向量空间摘要（`scope`）、有序输入摘要（`digest`）、状态（`ready` | `running` | `conflict` | `completed`）以及已确认前缀 `completed`：

| 批次状态 | 重放 `apply` 的行为 | 推荐恢复动作 |
| --- | --- | --- |
| `completed` | 原样返回已保存的完整回执，不重跑 | 直接读取 `completed` 更新源清单 |
| `ready` | 跳过前缀，仅继续处理剩余未认领项 | 使用原输入再次调用 `apply` |
| `running` / `conflict` | 保持原状态，拒绝盲目重放 | 确认原写入已停止后，调用 `reconcile` 核对 `changes[completed.length]` |

`batches.reconcile(batchId, changes, principal)` 同样只读不写：删除项核对目标 ID 是否已不存在；更新项以 `dryRun: true` 比对归一化正文、读者集合与向量空间指纹。只有当前索引确实已处于目标状态时，才通过 CAS 记入 `{ id, status: 'verified', revision }`，并且明确声明它只证实观测到的状态，不将未知写入归因于某个特定进程。详见 [增量同步文档](../../docs/sync.md) 与 [离线恢复示例](../../examples/sync-batch.mjs)。

## 运维边界与本地复现

把重试控制权收归显式对账后，仍有四条必须由宿主工程补齐的运行边界：

1. **进程隔离（fencing）由宿主确认**：调用 `reconcile` 前，必须确认原工作进程已退出、租约已过期或下游已按幂等键封堵迟到请求；否则对账确认失败的瞬间，原进程的迟到数据包仍可能抵达下游。
2. **下游系统必须实现幂等键去重**：SDK 保证同一步骤跨尝试发送同一个 `idempotencyKey`，但无法替忽略该字段的第三方接口实现去重。
3. **保留窗口与独立审计**：检查点记录和下游幂等键的保留周期必须覆盖完整的重复请求窗口；宿主应独立记录触发 `reconcile` 的操作员身份和所依据的下游回执原文。
4. **版本演进保留旧实现**：修改步骤语义、数据结构或恢复策略时递增 `version`，同时保留旧版本流程注册直到历史运行全部结案。

在源码仓库根目录，先用内存存储离线跑通工作流与批次对账，再按 [一次性 PostgreSQL 评测说明](../../docs/postgres.md#local-evaluation) 复现跨进程审批与双连接并发竞争：

```sh
npm run build
node examples/durable.mjs
node examples/sync-batch.mjs
node --test test/durable.test.mjs test/sync.test.mjs
npm run test:postgres
```

重点观察 [持久化工作流说明](../../docs/durable.md) 对应的集成测试输出：在两个 PostgreSQL 连接同时对同一条 `running` 认领调用 `reconcile` 时，只有一条 CAS 胜出，业务写入计数始终为 1，没有发生二次重放。
