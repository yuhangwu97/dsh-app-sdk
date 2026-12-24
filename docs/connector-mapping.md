# 用字段映射接入已有 ERP 或 WMS

`main` 源码新增 `defineConnector` 和 `dsh-app add business`。网关已经支持 [办公智能体标准协议](business.md) 时，直接配置操作名称即可。已有系统使用不同的路径、字段或响应层级时，可在服务端保存一份映射文件。

## defineConnector

以查询库存和预留物资为例。宿主提供经过验证的会话、模型、持久化存储、用户令牌和业务权限函数。连接器可以直接作为 `createApp` 的 `business` 选项。

```ts
import { createApp, defineConnector } from '@yuhangwu97/dsh-app-sdk/app'

const business = defineConnector({
  baseURL: 'https://wms.example.com',
  token, authorize, reviewer,
  operations: {
    getStock: {
      path: '/stock/{site}',
      params: { warehouseId: 'site', sku: 'product_code' },
      success: { path: 'code', equals: 0 },
      responsePath: 'data.items',
      fields: { warehouseId: 'site', sku: 'product_code', available: 'free_qty' },
    },
    reserveStock: {
      path: '/reservations',
      params: { warehouseId: 'site', sku: 'product_code', quantity: 'qty' },
      fields: { reference: 'doc_id' },
      receiptPath: '/receipts/{idempotencyKey}',
    },
  },
})

const app = await createApp({
  preset: 'office', tenant: 'shop', name: 'supplies',
  authenticate, model, storage, business,
})
```

`getStock({ warehouseId: 'W1', sku: 'USB' })` 对应 `GET /stock/W1?product_code=USB`。当响应为下列 JSON 时，工具返回 `{ warehouseId: 'W1', sku: 'USB', available: 8, revision: 3 }`。内部备注被移除。

```json
{
  "code": 0,
  "data": {
    "items": [
      { "site": "W1", "product_code": "USB", "free_qty": 8, "revision": 3, "note": "internal" }
    ]
  }
}
```

- `params` 和 `fields` 左侧均为 SDK 字段名，右侧为业务接口字段名。未配置的字段保留原名。键名不能冲突，不做字符串转数字或金额单位换算。用 `dsh-app business inventory --json` 查看协议。
- `success` 对原始响应的业务码做严格相等判断，再按 `responsePath` 读取数据。两处路径均以点分隔，最多八层对象。查询返回数组时，必须只有一行匹配全部资源标识。需要聚合或分页时，在业务服务端提供单条结果。
- 读操作使用 GET。写操作使用固定路径 POST，要求 `reviewer` 和带原单键的 `receiptPath`。上例批准后返回 `{ "doc_id": "R-42" }`，回执 GET 返回 `{ "status": "completed", "output": { "doc_id": "R-42" } }`，也可用 `reference`。回执外层使用[标准回执格式](business.md#businesshttp)，不应用写响应的 `success` 或 `responsePath`。
- `authorize(who, operation, input)` 和 `reviewer(who, operation, input, review)` 使用 SDK 字段名。访问令牌、身份和审批规则只由服务端提供。下游须在业务事务内复验申请人、权限、数量和版本，按 `Idempotency-Key` 保存回执。结果未知时按原键查单，不重发 POST。

## 审批策略与业务幂等键

`defineConnector`（以及直接使用的 `businessTools`/`businessBindings`）可在顶层接受 `required` 与 `idempotencyKey`，或写成 `approval: { required, idempotencyKey }`。嵌套 `approval` 只接受这两个键；同一选项不能同时在两种形式中声明；声明或回调无效返回 `INVALID_INPUT`。`required` 默认 `true`。该配置属于本源码新增，已发布的 `0.12.0` 不含。

- `required` 为 `true`（默认）：写入走审批流程，使用审批工作流派生的持久幂等键；`idempotencyKey` 回调会被校验但不会调用。
- `required` 为 `false` 或谓词（`(input) => boolean | Promise<boolean>`）对当前输入返回 `false` 时：写入**直接**执行，不写持久审批记录；`idempotencyKey(input, who)` 返回的业务键派生 `sha256(['business', tenant, scope, tool, businessKey])` 的幂等键与 UUID 形状 run ID。同一业务键重试只写一次；不同业务键即使参数相同也分别写入。
- 直接写入省略 `idempotencyKey` 时保留参数哈希回退，开发环境每个 scope+tool 警告一次 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK`；`NODE_ENV=production` 静默。两笔参数相同的合法写入可能被合并，建议为每个直接写入提供稳定业务键。
- 审批路径与直接路径的键是不同派生，不要把两者混用；下游按 `Idempotency-Key` 原子保存写入与回执。

示例见 [procurement-feishu 模板](../examples/templates/procurement-feishu.md)（传入 `idempotencyKey: ({ quoteId }) => quoteId`，默认 `required` 仍为 `true`）与 [工具审批](tool-approval.md)。完整业务键语义和参数限制见[工具审批](tool-approval.md)。

## 从 OpenAPI 生成映射

在源码根目录用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）构建后，运行以下命令。输出文件必须尚不存在。示例使用[本地 OpenAPI](../examples/business/mapping.openapi.json)和[字段别名](../examples/business/mapping.aliases.json)。

```sh
node dist/cli.js add business examples/business/mapping.openapi.json \
  --select getStock=lookup reserveStock=reserve:receipt \
  --mapping examples/business/mapping.aliases.json \
  --output operations.json
```

`业务操作=GET操作ID` 只绑定查询。写入须显式指定 `业务操作=POST操作ID:回执GET操作ID`。回执 GET 需要一个字符串路径参数，生成时替换为 `{idempotencyKey}`。字段同名时可省略 `--mapping`。生成器复用 [OpenAPI](openapi-tools.md) 对请求体和参数的限制，检查所选接口的标量参数以及数量，写请求体须为单层 JSON 对象。普通 GET 可自动识别 `data.items`。自定义响应路径和写响应格式须由开发者核对。

生成过程只读取本地 JSON，不访问业务服务，也不会启用任何写入。审核路径、字段、金额单位和回执语义后，将生成文件放到服务端。把上面的内联 `operations` 换成以下对象即可。

```js
import operations from './operations.json' with { type: 'json' }

const business = defineConnector({ baseURL, token, authorize, reviewer, operations })
```

若接口需要多级请求体、自定义签名或非标准回执，可继续使用 [businessTools 自定义回调](business.md#businesstools)。
