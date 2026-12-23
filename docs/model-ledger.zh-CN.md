# 独立模型成本账本

宿主在可能计费前登记每一次模型调用，取得可信用量后就保存，随后才处理业务结果。即使审批、归档、应用保存或最后一次验权失败，财务人员仍能按原请求核对用量。账本不保存提示词、回复正文、密钥或原始错误。Studio「模型与成本」的最近 500 条运行记录仍按原规则展示。

跨节点按调用逐笔存储、导入供应商明细、复核差额，请看 [PostgreSQL 成本与批量对账](postgres-model-ledger.zh-CN.md)。下文的检查点账本与预算模式继续支持单笔核销。迁移时请使用新账期。

## 接入宿主

账本默认关闭。宿主选择以下一种接入方式，把返回的 `providers` 交给实际执行模型的服务。所有执行、恢复和对账进程要共用同一租户的持久化 `CheckpointStore`，存储须支持原子 `compareAndSwap`。内存存储不能跨进程或重启查单。

```ts
import { createModelLedger, createStudioBudget } from '@yuhangwu97/dsh-app-studio'

// 不限制金额，每次调用仍独立记账。gateway 来自受信任的服务端路由配置。
const ledger = createModelLedger({
  tenant, store, period: '2026-12', providers: gateway.providers,
})
const providers = ledger.providers
```

无预算时，`reserve` 为 0。若某条路由的单价尚未确认，在 `unpricedProviders` 中列出其路由 ID。该路由保留真实用量，`rates` 与 `estimated` 均为空。显式配置的零单价会按零元估算。

```ts
// 已启用预算的宿主直接使用原适配器。
const meter = createStudioBudget({ tenant, store, providers: gateway.providers, budget })
const ledger = meter.modelLedger
const providers = meter.providers
```

预算与成本共用原账期的同一行。预占与调用信息一起写入，核销与预算余额一起更新。保留[预算、分配限额和派发规则](studio-budget.zh-CN.md)。同一租户、同一账期限用一种模式和同一套预算策略。不要叠加两层包装、在不同进程混用两种模式，或为同一调用再单独扣账。

Studio 自动传入运行标识。宿主直调包装后的 `provider.execute(context, { revision, id })` 时，由宿主生成并保存稳定的 `id`，相同运行的并行节点共用它，并使用不同的完整 `nodeId`。同租户和应用内不得跨运行复用 `requestId`。重复登记同一节点会得到 `REVISION_CONFLICT`，不会再次调用供应商。绕过包装直接执行原 provider 的请求不计入本账本。

## 重启后查单

仅查账或对账时，无需重新提供模型密钥。独立模式使用 `createModelLedger({ tenant, store, period })`。预算模式使用 `createStudioBudget({ tenant, store, providers: [], managedRoutes: true, budget }).modelLedger` 并保留原账期策略。先验证操作者有该租户的相应账务权限，再核对 `ledger.tenant` 和 `ledger.period`。不要把宿主对象或原始存储透传给浏览器。

```ts
const ref = { app: 'handbook', requestId: 'q-1001', revision: 3, nodeId: 'answer', user: 'lin' } // user 可选
const row = await ledger.receipt(ref)
const pending = await ledger.page({ app: ref.app, status: 'unknown', offset: 0, limit: 25 })
const totals = await ledger.summary({ app: ref.app })
```

`receipt` 查无记录时返回 `null`。请先核对账期及四个定位字段。`StudioBudgetRef` 支持可选 `user`；预算模式（`createStudioBudget`）的账本费用 ID 按成员区分——`studio.<requestId>.<revision>.<sha256([tenant, user, app, requestId, revision, nodeId])>`；省略 `user` 时按应用、请求号、版本和节点路径解析唯一匹配记录，匹配多条返回 `REVISION_CONFLICT`。旧的 v1 预算预占和不含成员的账本记录升级后不可达：请重启在途或带检查点的模型运行。预算拒绝、初次验权失败等发生在登记之前的请求没有成本行。登记成功后只要费用未确认，就保留原单，禁止凭失败结果换号重发。

| 状态 | 对账处理 |
| --- | --- |
| `unknown` | 可能仍在执行，也可能已超时、进程中断或缺少可信用量、单价。保留预占，先等待原调用结束，再查供应商账单。 |
| `not_dispatched` | 已确认未派发，释放预占，预算记零，拒绝外部账单核销。普通自定义 provider 抛错不能证明未派发。 |
| `estimated` | 已按可信用量与登记时的单价估算，等待供应商确认。 |
| `unverified` | 旧式 `meter.reconcile(ref, amount)` 已登记金额，尚缺账单号。只能按相同金额补齐凭据。 |
| `billed` | 已登记供应商账单号与核准金额。保留原估算供复核，合计只取核准金额。 |

`provider` 为路由 ID，`model` 为配置的模型名，`responseModel` 为供应商实际返回并通过校验的名称。`providerRequestId` 用于关联原请求。`usage` 包含输入、输出、总量及包含在输入中的缓存命中数。没有可信字段时保留 `null`。已经校验的网关用量即使在最后验权失败时也可入账，业务请求仍然失败。宿主明细还保留 `ref`、单价 `rates`、`createdAt` 与 `updatedAt`。

当 `awaitingObservation: true` 时，宿主尚未收到调用结果。原请求仍可能带回供应商请求号，任何核销都会被拒绝。调用已返回但用量缺失时，状态仍为 `unknown`，此时 `awaitingObservation` 已变为 `false`，核对供应商账单后可以正常核销。

若进程崩溃导致结果永远无法回写，运维人员先核实原执行进程及所有在途工作均已停止，确认不会再回写本次调用。之后仅在获权的宿主后台执行 `await ledger.confirmInterrupted(ref)`，保留预占并记录 `interruptedAt`。此操作不核销金额，不能用于正常调用、客户端断开或单纯等待超时。正常结果先写入时，确认中断会被拒绝。

`page` 返回 `{ period, total, offset, limit, rows }`，默认所有应用、所有状态，按登记顺序从新到旧。支持精确应用 ID、单一状态或 `all`。偏移从 0 开始，每页默认 50 条，可选 1 至 100 条。每页取自一次读取。并发登记或状态变化后请从第一页重新核对。

## 核销原单

先向供应商核实账单，确认应用、原请求、路由、用量和金额。一个租户内必须为每项费用使用唯一的外部账单明细号。供应商请求号只用于关联，不能据此认定已收费。`billId` 与 `providerRequestId` 均为 1 至 160 位，允许英文字母、数字、下划线、点、冒号和短横线。

```ts
// verifiedBill 来自已核验的供应商明细。
if (!row) throw new Error('未找到原调用')
const settled = await ledger.reconcile(ref, {
  billId: verifiedBill.id,
  billed: verifiedBill.amountMicrounits,
  ...(row.providerRequestId && { providerRequestId: row.providerRequestId }),
})
```

- 原记录有 `providerRequestId` 时必须精确匹配，缺失时省略此字段。金额使用人民币微元的非负安全整数，1 元为 1,000,000 微元。只有确认未收费才能填 0。
- 同一单、同一账单号、同一金额重复核销返回原记录。金额或账单号冲突、跨单或跨账期复用账单号均返回 `REVISION_CONFLICT`。缺少原单返回 `MISSING_RECEIPT`。
- 宿主先用租户级 CAS 锁定账单号归属，再在原账期内原子写入核销事实和金额。锁定本身不代表核销成功。中断或写入结果不明时，先读原单，仍未核销时由获权人员按原凭据续办。核销不发起模型请求，不恢复业务流程。
- `summary()` 可按 `app` 筛选。`count` 为 `unknown`、`notDispatched`、`estimatedCount`、`unverified` 和 `billedCount` 之和。`held` 为未决预占，`spent = estimated + unverifiedAmount + billed`。三项金额互斥。`usageCount` 只统计有可信用量的行，`usage` 是这些行的合计。任一行的缓存命中量未知时，合计的 `cacheReadTokens` 也为 `null`。

独立授权的 [HTTP 账务接口](model-costs.openapi.json) 使用精简字段。它将上述 `unverified` 投影成 `billed` 且 `billId: null`，汇总也并入已记金额。审核是否有正式凭据时应同时检查 `billId`。

## 账期与升级

每租户每账期最多 10,000 笔，包括零金额和未派发记录。分页限制返回量，存储仍按整个账期读取和校验。切换账期时保留原策略、账期数据、请求归属及跨期账单号索引，所有执行端同步切换。旧版预算行缺少完整原引用和用量，继续通过 `meter.receipt`、`meter.page`、`meter.summary` 查询，不推造历史成本明细。旧版进程不能解析新增字段，升级前请先停用旧写入端。
