# 一个智能体接入六个业务场景

**自 v0.8.0 起提供，0.14.0 当前发布** · 通过[智能库存补货](replenishment.md)体验[配置连接器](connector-mapping.md)、[员工身份绑定](office-identity.md)与[多级审批](inbox.md)，或从[六类业务模板](business-templates.md)起步。

从 [v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0) 起，`createApp` 可通过 `office` 预设和 `business` 配置接入人事、财务、库存、采购、销售和工单。服务端选择所需的查询和写操作，前端可沿用原有的[独立客户端](light-client.md)。

## 五分钟跑通办公示例

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），确保目标目录 `travel-agent` 尚未创建。脚手架会创建目录并附带与 CLI 版本一致的 SDK 压缩包。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.14.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
npm start -- --reject
```

[下载办公智能体 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256)。使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），解压后进入 `dsh-office`，运行 `npm install --ignore-scripts` 和 `npm start`。该 ZIP 随站点更新，固定版本请使用上面的命令。

员工申请出差，助手先查假期、预算和库存，再申请预留两个转接头。仓管同意后可用库存从 12 变为 10，生成回执 `RES-001`。第二次启动创建独立数据，拒绝后仍为 12。该示例通过本机回环 HTTP 调用模拟企业网关，使用脚本模型，无需模型密钥。

打开 [app.mjs 的源码](../examples/templates/office.mjs)查看应用入口。[office-demo.mjs](../examples/templates/office-demo.mjs) 代替宿主已有的身份系统、模型和业务服务。接入真实系统时移除模拟会话和自动审批。

## createApp

如果企业已有统一网关，配置一次地址、凭据提供函数和权限策略。以下示意假设 `authenticate`、`storage`、`token`、`authorize`、`reviewer` 由宿主提供。真实模型从服务端读取 `DEEPSEEK_API_KEY`，调用可能计费。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'office', name: 'travel', tenant: 'shop',
  model: 'deepseek', authenticate, storage,
  business: {
    baseURL: 'https://erp.example.com/ai', token,
    operations: ['getLeaveBalance', 'getBudget', 'getStock', 'reserveStock'],
    authorize, reviewer,
  },
})
await app.listen(4321)
```

- `authenticate(session)` 校验业务会话，返回 `{ tenant, user }` 或 `null`。`token(principal, signal)` 按申请人获取短期业务令牌。员工编号和成本中心等参数须单独验权。
- `authorize(who, operation, input)` 每次检查本人是否有权访问该笔记录。查询返回前再次检查，并按操作的输出字段过滤数据。查询到其他员工、其他仓库或不同 SKU 的记录时拒绝返回。
- `reviewer(who, operation, input, { owner, runId, decision })` 核验另一位同租户审批人的权限。只读清单可省略。写操作必须有审批策略。在 `office` 下显式传入稳定的 `name` 和 `storage` 即可共用审批存储，默认审批版本为 `1`。可通过 `approvals` 覆盖。更换策略或下游系统时应处理在途原单并更新版本。
- 从已有后端调用 `app.run(session, input)`，或挂载 `app.handler`。收到 `pending_approval` 后保存 `runId`，在另一位用户核实业务信息并作出决定后，服务端调用 `app.resume(reviewerSession, runId, { decision })`。申请人通过 `app.approvalStatus(session, runId)` 查看状态。退出时调用 `app.close()`。

业务网关按固定路径接收请求。以示例的 `/ai` 为前缀，查询使用 `GET /ai/inventory/getStock?warehouseId=WH01&sku=USB-C`，获批的预留使用 `POST /ai/inventory/reserveStock`，写入参数为 JSON，请求携带 `Idempotency-Key`。原单查询使用 `GET /ai/inventory/reserveStock/receipts/{idempotencyKey}`。操作白名单由服务端指定，SDK 不会自动扫描企业系统。

## listBusinessOperations

进入已安装依赖的 `travel-agent` 目录，执行 `npx --no-install dsh-app business` 列出全部操作，或执行 `npx --no-install dsh-app business inventory --json` 查看库存操作的路径、输入、输出和审批要求。代码中使用 `listBusinessOperations('inventory')`。每项操作的输入输出类型可用 `BusinessInput<'getStock'>` 和 `BusinessResult<'getStock'>` 获取。

| 领域 | 可查询 | 需要另一人审批 |
| --- | --- | --- |
| 人事 `hr` | `getEmployee` 部门及任职状态、`getLeaveBalance` 可用假期 | `requestLeave` 请假 |
| 财务 `finance` | `getBudget` 成本中心余额、`getExpense` 报销单 | `submitExpense` 发票报销申请 |
| 库存 `inventory` | `getStock` 仓库与 SKU 可用量 | `reserveStock` 预留、`transferStock` 跨仓调拨 |
| 采购 `procurement` | `getPurchaseOrder` 采购单 | `requestPurchase` 按报价和金额上限申请采购 |
| 销售 `sales` | `getSalesOrder` 销售订单 | `requestReturn` 退货申请 |
| 工单 `service` | `getTicket` 工单状态 | `assignTicket` 指派接单人 |

金额以整数分传递，币种由业务系统约定。请假允许半天，天数不能超过含首尾的自然日跨度。实际工作日、预算、票据真伪、可退数量、跨仓权限、接单资格和并发版本由业务服务最终确认。调拨的仓库编号必须不同。退货申请不直接触发退款。

## businessTools

已有 HR、ERP、WMS 各用不同路径或字段时，直接把操作对象传给预设的 `business`，或通过 `businessTools` 得到工具数组传入原有 `await createApp({ ...config, tools })`。两种方式选择一种即可。示例中 `hrToken`、权限函数及 `warehouse.lookup` 是宿主已有的服务。

```ts
import { businessHttp, businessTools } from '@yuhangwu97/dsh-app-sdk/app'

const hr = businessHttp({ baseURL: 'https://hr.example.com', token: hrToken })
const tools = businessTools({
  tenant: 'shop',
  operations: {
    getLeaveBalance: {
      authorize: canReadLeave,
      read: hr.read('/balances/{employeeId}'),
    },
    requestLeave: {
      authorize: canRequestLeave, reviewer: canReviewLeave,
      ...hr.write('/leave', '/receipts/{idempotencyKey}'),
    },
    getStock: {
      authorize: canReadStock,
      async read({ warehouseId, sku }, { principal, signal }) {
        const row = await warehouse.lookup(principal, warehouseId, sku, signal)
        return { warehouseId: row.site, sku: row.item, available: row.free, revision: row.version }
      },
    },
  },
})
```

每个读操作提供 `authorize` 和 `read`。每个写操作提供 `authorize`、`reviewer`、`execute` 和 `readReceipt`。这里的权限函数使用 `(who, input)` 和 `(who, input, review)`，操作名已确定。自定义写入应在业务事务中核对本人权限、版本、额度和业务去重键，完成变更并保存同键回执。审批通过不会替代业务校验。

## businessHttp

`read` 用完整路径段替换占位符，其余字段作为查询参数。`write` 接受固定写入路径和带 `{idempotencyKey}` 的回执路径。仅支持 HTTPS 或本机回环 HTTP，不跟随重定向。默认 5 秒，可用 `timeoutMs` 调整到 1–60000 毫秒。JSON 响应最大 256 KiB。

写入成功应返回 HTTP 200 或 201 及 `{ "reference": "RES-001" }`。业务回执查询可返回 `{ "status": "completed", "output": { "reference": "RES-001" } }`、`{ "status": "failed" }` 或 `null`。只有业务系统确认终态失败时才返回 `failed`。回执 404 表示仍未知。若审批返回 `running`，原审批人在原请求结束后使用 `reconcile` 查询，切勿重新发起写入。授权回调、令牌和下游原始报错不应进入模型上下文。

## 组合与验证

在同一预设上按需启用[知识目录和记忆](app-presets.md)、[扩展及 MCP](app-extensions.md)、[后台任务](app-worker.md)和[会话、动态表单与回执](refund.md)。启用受保护会话时须提供 `conversations.authorize`，授权历史展示与实际执行应分别检查。前端无需持有业务服务令牌。

在 [`main` 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/main) 根目录安装和构建后，任选下列示例。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/business/office.mjs
node examples/business/office.mjs reject
node examples/business/office.mjs lost-reply
node examples/business/http.mjs --lost-reply
node examples/business/fulfillment.mjs
```

[办公台账](../examples/business/office.mjs)分别由人事、财务和仓管审批。通过后假期 5 → 3 天，预算 100000 → 73200 分，库存 12 → 10 件。拒绝时台账不变，丢失响应后按原键查回执。[HTTP 人事服务](../examples/business/http.mjs)演示断连后查单。[售后调度](../examples/business/fulfillment.mjs)串联退货、工单、调拨和采购，每项独立审批，跨系统部分成功时需要独立对账。所有演示使用合成数据，未接入特定厂商。
