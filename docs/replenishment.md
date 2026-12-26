# 智能库存补货

**自 v0.8.0 起内置支持**。使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），可执行 `npx --package=@yuhangwu97/dsh-app-sdk@0.14.0 dsh-app init replenishment ./restock-agent`，或[下载补货项目 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip)（[SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)）解压进入 `dsh-replenishment`。示例内置本地 HTTP 业务服务、脚本模型和模拟审批人，无需模型密钥。

```sh
npm install --ignore-scripts
npm start
npm start -- purchase
npm start -- chat
```

也可以在 main 仓库根目录生成项目，再执行上面的安装和启动命令。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init replenishment ./restock-agent
cd restock-agent
```

每次启动都会重置模拟数据。入口为 `app.mjs`，模拟目录、字段映射及台账在 `replenishment-demo.mjs`。仓库对应文件位于 `examples/templates/replenishment.mjs` 和 `examples/templates/replenishment-demo.mjs`。

| 启动参数 | 决策和可核对的结果 |
| --- | --- |
| 默认 | 东仓缺 8 件，西仓可用 20 件。仓管同意后两仓分别为 10 和 12，回执 `TRANSFER-001`。 |
| `purchase` | 西仓只有 11 件。报价 20000 分，预算 100000 分。采购、财务依次同意，生成申请 `PO-001`。到货入库由后续业务办理。 |
| `small` | 报价恰好 10000 分，仅由采购审批，生成申请 `PO-001`。 |
| `chat`、`assign` | 分别演示原对话查回执、转交另一名合资格仓管。 |
| `enough`、`budget` | 库存充足或预算不足，直接返回 `sufficient` 或 `over_budget`，不提交审批。 |
| `reject`、`withdraw`、`revoked`、`conflict` | 拒绝、撤回、提交前撤权或库存发生变化，均无补货写入。 |
| `lost-reply`、`timeout`、`manual` | 业务服务落账后断连或超时，前两种自动查原单，最后一种由末级审批人手动核对回执。 |
| `duplicate`、`restart` | 同号查回原单，或在采购通过后重建应用并从财务继续。重建演示在同进程内共享内存存储。 |

## stockReplenishment

在已有 `office` 应用传入以下配置。宿主提供租户、会话校验、模型、存储、[身份与权限](office-identity.md)、[业务连接器](connector-mapping.md)和可信报价函数。可选用 `stockReplenishment(options)` 提前校验策略。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'office', name: 'replenishment', tenant, authenticate, model, storage,
  business, identity,
  replenishment: {
    warehouseId: 'EAST', minimum: 10, sources: ['WEST'],
    costCenter: 'SALES', quote,
  },
  inbox: { routes: {
    transferStock: ['keeper'],
    requestPurchase: [
      { upToCents: 10000, reviewers: ['buyer'] },
      { reviewers: ['buyer', 'finance'] },
    ],
  } },
})
```

连接器须启用 `getStock`、`getBudget`、`transferStock`、`requestPurchase`，两项写操作均需支持按幂等键查回执。按 `sources` 顺序查有权访问的仓库，首个保留安全库存后仍可补足全部缺口的仓库供货。可用 `reserves: { WEST: 12 }` 单独设限，默认保留 `minimum`。不拆单，无法一次调足时按全量缺口申请采购。

`quote(demand, context)` 返回原始 `sku`、`warehouseId`、`costCenter`、`quantity` 及可信 `quoteId` 和正整数 `totalCents`。金额不超过 10000 分由采购审批，更高金额追加财务审批。末级批准前重新计算方案，库存版本、报价或结果变化导致 `REVISION_CONFLICT` 时，应核实并撤回仍待批的旧申请，重新发起。

## app.replenish

在服务端从业务事件或按钮发起，一次处理一个 SKU，无需调用模型。

```ts
const result = await app.replenish(session, { sku: 'USB-C', requestId: 'restock-001' })
if ('runId' in result) console.log(result.runId, result.status)
else console.log(result.status, result.shortage)
```

已建单后，同租户、应用、申请人和请求号返回原单。同号更换 SKU 会冲突。无须审批的查询结果不占用单号。对话入口只给模型 `replenishStock({ sku })` 作为补货动作，调拨和采购写操作由服务端选择。原会话和 `client.inbox` 可查看进度。新申请请使用新的业务请求号。

上线前替换模拟服务和审批人，使用持久化存储。下游必须在写入事务中再次检查库存、报价、预算和业务唯一性，按 `Idempotency-Key` 去重并可查回执。结果未知时只查原单，详见[待办与恢复](inbox.md)。更多独立场景见[六类业务模板](business-templates.md)。
