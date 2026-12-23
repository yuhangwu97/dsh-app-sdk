# 从 OpenAPI 生成业务工具

服务启动时用 `openapi()` 生成一组 `BusinessTool`。示例构建步骤见[组合式应用](composed-app.md)。默认只生成只读 GET，可交给 `createApp` 或 `createAgent`。受审批的 POST 需要组合式应用的 `approvals`。只需要查询单个字符串 ID 且要求响应 ID 完全匹配时，原有的 [openApiGetTool](connectors.md) 仍然适用。

## OpenAPI 接入向导

在 [`main` 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/main) 根目录构建并查看[订单规范](../examples/openapi-wizard/orders.json)的可选操作，再生成并运行[本地示例](../examples/openapi-wizard/demo.mjs)。示例使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），无需模型密钥。

```sh
npm ci --ignore-scripts
npm run build:core
node dist/cli.js add openapi examples/openapi-wizard/orders.json --list
node dist/cli.js add openapi examples/openapi-wizard/orders.json --select listOrders:id,status --output orders-local
node examples/openapi-wizard/demo.mjs
```

本机服务返回 `data.items`。生成的工具只返回 `[{"id":"A41","status":"shipped"}]`，不会把 `internalNote` 交给模型。示例的 `createOrder` 会列出手动审批要求，向导只生成 GET。

在安装了 [SDK v0.12.0](quickstart.zh-CN.md) 的项目中运行 `npx --no-install dsh-app add openapi ./orders.json`，按提示输入 `listOrders:id,status getOrder:id,status`。请先确认所选操作确实只读。

- 用 `--list` 查看方法、路径、候选字段和不支持原因。非交互输入或传入 `--json` 时，未指定 `--select` 只列清单。向导读取最多 16 MiB 的本地 JSON 文件，不请求业务接口。
- 脚本调用可重复使用 `--select 操作ID:字段1,字段2`。向导从 HTTP 200 的 `application/json` 响应 Schema 识别对象或对象数组，也识别 `data`、`items`、`data.items` 包装。缺少 Schema 时请按下文手动指定 `fields`。
- 默认新建 `src/integrations/orders/tools.mjs`和同目录的 TypeScript 声明 `tools.d.mts`（目录名取自文件名）。声明中的 `OperationId` 仅包含所选操作。用 `--output` 指定其他新目录，不覆盖已有目录。模块读取相对路径下的原 JSON 并核对 SHA-256，部署时保留两者相对位置。规范改变后请检查接口、字段、模型可见的描述与权限，生成到新目录再合并修改。

宿主提供可信的服务地址、授权和凭据。省略 `authorize` 时默认拒绝所有调用。下面使用默认输出目录。

```ts
import { createTools } from './src/integrations/orders/tools.mjs'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const tools = await createTools({ tenant, baseURL, authorize, headers })
const app = await createApp({ tenant, authenticate, model, tools })
```

## 生成 React 和 Vue 业务界面

v0.6.0 新增 `--ui`。从 npm 安装后，可用 `npx --no-install dsh-app add openapi` 加上下方参数。使用源码时，在仓库根目录构建并用新目录生成界面。

```sh
npm ci --ignore-scripts
npm run build:core
node dist/cli.js add openapi examples/openapi-wizard/orders.json \
  --select getOrder:id,status --select listOrders:id,status --ui --output orders-ui
node examples/openapi-wizard/demo.mjs --ui
```

[离线预览](../examples/openapi-wizard/preview.mjs)把回环服务的查询结果渲染成 React 表格和 Vue 确认控件，在终端输出 HTML。订单 A41 只包含 `id`、`status`。向导生成的 `tools.mjs`、`tools.d.mts` 留在服务端。浏览器只需 `ui.mjs` 和类型声明 `ui.d.mts`，不携带 OpenAPI 原文、服务地址或凭据。未指定 `--ui` 时原有行为不变。

```ts
import * as React from 'react'
import { createReactUI } from './orders-ui/ui.mjs'

const { components, tables, forms } = createReactUI(React, {
  labels: { id: '订单号', status: '状态' },
  actions: {
    getOrder: {
      label: '申请退款', confirm: '确认提交',
      onConfirm: row => requestReview(row.id),
    },
  },
})
```

Vue 3 使用同一模块的 `createVueUI(Vue, options)`。宿主实现 `requestReview`，只发起申请，实际写入另走[授权与审批](tool-approval.md)。确认后当前按钮禁用。回调抛错或返回 `false` 时提示核对状态，不自动重发。可用 `sent`、`unknown` 定制提示，或传入 `actions.getOrder = row => …` 返回本地组件节点。

| 导出 | 用法 |
| --- | --- |
| `fields` | 按操作列出选定字段。可在服务端用 `fields.getOrder` 配置卡片字段，展示权限须单独核验 |
| `components` | 传给 [DshChat](chat-ui.md#dshchat) 的 `components`。服务端配置 `cards.getOrder` 和 `authorize`，客户端开启 `cards: true` |
| `tables.listOrders` | 在宿主页面传入 `{ rows }` 渲染已授权的行数组。聊天协议的单张卡片仅支持单行 |
| `forms.getOrder` | 用 `{ data }` 单独渲染确认区域。未配置该操作的 `actions` 时不显示 |

每项操作需显式选择 1–16 个标量字段。操作 ID 和字段名遵循卡片规则，以英文字母开头，只能含英文字母、数字和下划线，最多 64 个字符，排除 `constructor`、`prototype`、`toJSON`。字段缺失、非标量或字符串超过 1024 个 UTF-16 单元时，不渲染该组件。显示和回调只使用所选字段。浏览器投影无法替代服务端授权，提交时要重新核验用户、资源版本和操作权限。

## 离线示例

在仓库根目录完成构建后运行 `node examples/openapi-tools.mjs`。[示例](../examples/openapi-tools.mjs)启动临时回环服务，演示路径参数、查询参数、本地引用、两项操作和数组字段过滤。无需模型密钥。输出仅含订单的 id、status 和政策的 title。

## openapi

`await openapi(options)` 按 `include` 顺序返回工具数组。下表列出选择入口时要核对的条件。

| 业务接口 | 选择 | 关键约束 |
| --- | --- | --- |
| 查询订单、列出政策 | `openapi` 生成 GET | 必填 `spec`、`baseURL`、`tenant`、`include`、`fields`、`authorize` |
| 提交退款申请 | `openapi` 生成 POST | 额外配置同名 `writes` 策略和应用的 `approvals`，下游支持幂等与按键查回执 |
| 嵌套请求体、动态写入路径或复杂业务校验 | 手写 [tool](tool-approval.md#tool) | 由宿主定义输入、响应契约、授权及执行逻辑 |

### 接入现有服务

下面的 `authenticate`、`model`、`orders` 和 `vault` 由宿主提供。假设订单详情接口是 `GET /orders/{id}`，政策列表是 `GET /policies`。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'
import { openapi } from '@yuhangwu97/dsh-app-sdk/connectors'

const tenant = 'shop'
const tools = await openapi({
  spec: './order-api.json',
  baseURL: 'https://orders.example.com/v1',
  tenant,
  include: ['getOrder', 'listPolicies'],
  fields: { getOrder: ['id', 'status'], listPolicies: ['title'] },
  authorize(who, op, args) {
    if (op === 'listPolicies') return orders.canListPolicies(who)
    return op === 'getOrder' && typeof args.id === 'string' && orders.canRead(who, args.id)
  },
  async headers(who, op, signal) {
    return { Authorization: 'Bearer ' + await vault.readToken(who, op, signal) }
  },
})

const app = await createApp({ mode: 'run', tenant, authenticate, model, tools })
const answer = await app.run(session, '我的订单 A41 发货了吗？')
```

- `spec` 接收已解析的对象或本机 JSON 文件路径，相对路径基于进程工作目录。只加载经审查的文档，操作摘要或描述将提供给模型。生成时不请求远端服务，忽略文档中的 `servers`。
- `include` 必填，按给出的顺序返回工具。每次可选 1 到 128 项。操作 ID 必须以英文字母开头，仅允许字母、数字和下划线，最长 64 个字符。选中的 ID 不存在、重复、缺少字段白名单或授权配置与方法不匹配时，整次生成失败。仅选择确实无副作用的 GET。
- `authorize` 在发请求前和返回数据前分别校验租户内的权限。只有明确返回 `true` 才能通过。按操作和具体参数判断，业务服务也须按当前用户过滤结果，核对请求资源与响应的对应关系。通用生成器无法推断行归属或 ID 映射。
- `headers` 只在宿主中执行，建议使用绑定用户和操作的短期凭据，GET 只授予读权限。模型不能设置请求头或服务地址。要求 HTTPS，本机回环可用 HTTP。拒绝跟随重定向。默认超时 5 秒，可用 `timeoutMs` 设置 1 至 60000 毫秒。
- `fields` 逐操作列出 1 到 64 个不重复的允许返回字段，未列出的字段会被移除。支持 HTTP 200（POST 还可返回 201）、`application/json`、不超过 256 KiB 的对象或对象数组。每行须含所有选定字段，字段值仅允许字符串、数值、布尔或 null。工具输出最多 64000 字节。需要复杂业务校验时请使用自定义 `tool`。
- 可选的 `responsePath: { listOrders: ['data', 'items'] }` 仅用于 GET。工具先逐层读取对象自身属性，再按 `fields` 逐行过滤。每条路径含 1–8 个属性名，不能使用数组下标。路径缺失返回 `INVALID_OUTPUT`。包装层的业务状态码不会自动判断。

## GET 参数范围

支持 OpenAPI 3.0.x 和 3.1.x 的 GET 子集。路径级与操作级参数一起生效，参数名不能重复。路径占位符独占一段并须标明 `required: true`。路径中的固定段和替换后的参数值最长 128 个字符，首字符允许英文字母、数字、下划线和短横线，后续字符还允许点。路径参数用 `simple`，查询参数用 `form`。

支持 `string`、`integer`、`number`、`boolean` 标量，以及字符串枚举、长度和数值上下界。输入字符串最多 4096 个字符，不能含控制字符。允许单层本地 `#/components/parameters/名称` 和 `#/components/schemas/名称` 引用。GET 不支持远程引用、请求体、header/cookie 参数、组合 Schema、数组参数或任意正则约束。运行时按宿主路径与字段白名单投影，不按完整响应 Schema 校验。

## 需要审批的 POST

[完整示例](../examples/openapi-approval.mjs)使用回环服务和模拟会话。构建后运行以下任一命令，分别查看审批通过、拒绝与业务服务完成写入后响应丢失的恢复过程。

```sh
node examples/openapi-approval.mjs
node examples/openapi-approval.mjs reject
node examples/openapi-approval.mjs lost-reply
```

单独配置 POST 时，在操作白名单之外显式添加 `writes`。下面假设宿主已有订单权限、短期凭据、回执服务和持久化检查点存储。

```ts
const tools = await openapi({
  spec: './refunds.json', baseURL, tenant,
  include: ['createRefund'],
  fields: { createRefund: ['reference'] },
  authorize: (who, op) => permissions.canUse(who, op),
  headers: (who, op, signal) => vault.businessHeaders(who, op, signal),
  writes: {
    createRefund: {
      authorize: (owner, args) => orders.canRequestRefund(owner, args.order),
      message: args => '申请退款 ' + args.order + '，订单版本 ' + args.revision,
      reviewer: (who, args, review) => orders.canReview(who, args.order, review.owner),
      readReceipt: ({ principal, idempotencyKey, signal }) =>
        orders.lookupReceipt(principal, idempotencyKey, signal),
    },
  },
})
const app = await createApp({
  tenant, authenticate, model, tools,
  approvals: { name: 'refunds', version: '1', store },
})
const proposal = await app.run(session, '申请订单 A41 退款')
if (proposal.status === 'pending_approval') {
  // 实际应用中应展示经核实的摘要，由另一位有权审批人明确选择。
  const state = await app.resume(reviewerSession, proposal.runId, { decision })
  if (state.status === 'running') {
    // 原 HTTP 调用已停止后，由同一审批人核对回执。
    await app.resume(reviewerSession, proposal.runId, { decision: 'reconcile' })
  }
}
```

- POST 必须同时列入 `include` 与 `writes`。两个 `authorize` 均需返回 `true`，还须由同租户的另一位获权用户审批。两级授权与审批人资格会反复复核。直接调用工具无法发起写请求。
- 仅支持固定路径，不接收路径或查询参数。请求体须声明 `required: true`，仅接收 `application/json` 的单层对象。只将 schema 已列明的标量属性作为工具参数，按原名组成请求体。对象或属性的 schema 可单层引用本地 `#/components/schemas/名称`。不支持其他写入方法。
- 请求会携带审批原单绑定的 `Idempotency-Key`。后端必须在事务中核对身份、版本及业务条件，写入结果并保存同键回执。超时、响应丢失、非 200/201 或响应结构无效均不能证明写入失败。保持原单，使用 `reconcile` 查询，不能重发。
- `readReceipt` 仅按原单查询。返回 `{ status: 'completed', output }`、`{ status: 'failed' }` 或 `null`。只有确认终态失败时才用 `failed`，无法确定时用 `null`。HTTP 写入和回执查询分别受 `timeoutMs` 限制。直接响应和成功回执都按 `fields` 校验，`app.resume` 只返回状态和原单 ID。生产存储、审批摘要和权限要求见[工具级审批](tool-approval.md)。

## 接入排障

- 创建工具时报 `INVALID_INPUT`，先从 `include` 逐项核对操作 ID、参数约束和 `fields`。本地文件应为 JSON，YAML 需先由宿主解析成对象。不能直接传入远端规范 URL。
- 读取时收到 `DENIED`，检查租户、两次权限复核、请求头和资源归属。目标服务的 HTTP 401、403、404 会统一映射为该错误。
- 读取时收到 `INVALID_OUTPUT`，检查响应的 Content-Type、大小及每行的必需字段。GET 在 HTTP 状态非 200 时不会进入字段投影。
- 写入时出现异常，保留 `runId`，按[审批恢复流程](tool-approval.md#appresume)核对实际结果。审批通过只代表获准执行，不能据此认定写入已完成。
