# 从 OpenAPI 生成业务工具

服务启动时用 `openapi()` 生成一组 `BusinessTool`。默认只生成只读 GET，可交给 `createApp` 或 `createAgent`。受审 POST 需要组合式应用的 `approvals`。只需要查询单个字符串 ID 且要求响应 ID 完全匹配时，原有的 [openApiGetTool](connectors.md) 仍然适用。

## 离线示例

在仓库根目录完成构建后运行 `node examples/openapi-tools.mjs`。[示例](../examples/openapi-tools.mjs)启动临时回环服务，演示路径参数、查询参数、本地引用、两项操作和数组字段过滤。无需模型密钥。输出仅含订单的 id、status 和政策的 title。

## 接入现有服务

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

const app = createApp({ mode: 'run', tenant, authenticate, model, tools })
const answer = await app.run(session, '我的订单 A41 发货了吗？')
```

- `spec` 接收已解析的对象或本机 JSON 文件路径，相对路径基于进程工作目录。只加载经审查的文档，操作摘要或描述将提供给模型。生成时不请求远端服务，忽略文档中的 `servers`。
- `include` 必填，按给出的顺序返回工具。操作 ID 必须以英文字母开头，仅允许字母、数字和下划线，最长 64 个字符。选中的 ID 不存在、重复、缺少字段白名单或授权配置与方法不匹配时，整次生成失败。仅选择确实无副作用的 GET。
- `authorize` 在发请求前和返回数据前分别校验租户内的权限。只有明确返回 `true` 才能通过。按操作和具体参数判断，业务服务也须按当前用户过滤结果，核对请求资源与响应的对应关系。通用生成器无法推断行归属或 ID 映射。
- `headers` 只在宿主中执行，建议使用绑定用户和操作的短期只读凭据。模型不能设置请求头或服务地址。要求 HTTPS，本机回环可用 HTTP。拒绝跟随重定向。默认超时 5 秒，可用 `timeoutMs` 设置 1 至 60000 毫秒。
- `fields` 逐操作列出允许返回的字段，未列出的字段会被移除。支持 HTTP 200（POST 还可返回 201）、`application/json`、不超过 256 KiB 的对象或对象数组。每行须含所有选定字段，字段值仅允许字符串、数值、布尔或 null。工具输出最多 64000 字节。需要嵌套投影或复杂业务校验时请使用自定义 `tool`。

## GET 参数范围

支持 OpenAPI 3.0.x 和 3.1.x 的 GET 子集。路径级与操作级参数一起生效，参数名不能重复。路径占位符独占一段并须标明 `required: true`。路径段限字母、数字、下划线、点和短横线，首字符限字母、数字或下划线。查询参数按 form 编码。

支持 string、integer、number、boolean 标量，以及字符串枚举、长度和数值上下界。允许单层本地 `#/components/parameters/名称` 和 `#/components/schemas/名称` 引用。GET 不支持远程引用、请求体、header/cookie 参数、组合 Schema、数组参数或任意正则约束。响应仅按宿主字段白名单投影，不解析文档中声明的响应 Schema。

## 需要审批的 POST

[完整示例](../examples/openapi-approval.mjs)使用回环服务和模拟会话。构建后运行以下任一命令，分别查看审批通过、拒绝与业务服务完成写入后响应丢失的恢复过程。

```sh
node examples/openapi-approval.mjs
node examples/openapi-approval.mjs reject
node examples/openapi-approval.mjs lost-reply
```

在原配置上显式添加 `writes`。下面假设宿主已有订单权限、短期凭据、回执服务和持久化检查点存储。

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
const app = createApp({
  tenant, authenticate, model, tools,
  approvals: { name: 'refunds', version: '1', store },
})
const proposal = await app.run(session, '申请订单 A41 退款')
if (proposal.status === 'pending_approval') {
  // 实际应用中应展示经核实的摘要，由另一位有权审批人明确选择。
  const state = await app.resume(reviewerSession, proposal.runId, { decision })
  if (state.status === 'running') {
    await app.resume(reviewerSession, proposal.runId, { decision: 'reconcile' })
  }
}
```

- POST 必须同时列入 `include` 与 `writes`。两个 `authorize` 均需返回 `true`，还须由同租户的另一位获权用户审批。两级授权与审批人资格会反复复核。直接调用工具无法发起写请求。
- 仅支持固定路径，不接收路径或查询参数。请求体须声明 `required: true`，仅接收 `application/json` 的单层对象。只将 schema 已列明的标量属性作为工具参数，按原名组成请求体。对象或属性的 schema 可单层引用本地 `#/components/schemas/名称`。不支持其他写入方法。
- 请求会携带审批原单绑定的 `Idempotency-Key`。后端必须在事务中核对身份、版本及业务条件，写入结果并保存同键回执。超时、响应丢失、非 200/201 或响应结构无效均不能证明写入失败。保持原单，使用 `reconcile` 查询，不能重发。
- `readReceipt` 仅按原单查询。返回 `{ status: 'completed', output }`、`{ status: 'failed' }` 或 `null`。只有确认终态失败时才用 failed，无法确定时用 null。HTTP 写入和回执查询分别受 `timeoutMs` 限制。直接响应和成功回执都按 `fields` 校验，`app.resume` 只返回状态和原单 ID。生产存储、审批摘要和权限要求见[工具级审批](tool-approval.md)。
