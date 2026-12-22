# 租户网关方法

在业务后端用 `createTenantGateway` 把登录会话转换成可信身份，再调用检索、问答或工具。需要给其他语言使用时，交给 `createHttpHandler` 暴露 HTTP 接口。本文使用 SDK 0.12.0，完整启动步骤见[只读服务示例](service.zh-CN.md)。

## createTenantGateway

`createTenantGateway<Session>(options)` 同步创建一个网关。直接嵌入 Node.js 时，`Session` 是宿主选择的会话类型。使用内置 HTTP 适配器时，传给认证函数的是 Bearer 后的令牌字符串。

```js
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const sessions = new Map([['local-lin', { tenant: 'shop', user: 'lin' }]])
const gateway = createTenantGateway({
  authenticate: session => sessions.get(session) ?? null,
  tenants: [{
    tenant: 'shop',
    agent: {},
    knowledge: textKnowledge([{
      tenant: 'shop', readers: ['lin'], id: 'returns', revision: 'r1',
      text: '退货期限为签收后 7 天。',
    }]),
    authorizeOperation: (_, operation) => operation === 'search',
  }],
})
const hits = await gateway.search('local-lin', '退货', 3)
console.log(hits[0]?.text) // 退货期限为签收后 7 天。
```

这段代码只允许本机示例账号检索。生产环境用[企业会话校验](enterprise-identity.md)替换 `sessions`。两种认证回调必须且只能选一个，可异步执行。一次请求可能重复调用，请让校验无副作用。

| options 字段 | 说明 |
| --- | --- |
| `authenticate(session)` | 返回 `{tenant, user}`，拒绝时返回 `null` |
| `authenticateForOperation(session, operation, signal?)` | 根据操作核对访问范围，返回值与上面相同 |
| `tenants` | 必填。由宿主注册的 `TenantConfig[]`，按认证结果中的租户选择配置 |

租户重复、认证入口冲突或并发上限无效会在构造时抛出 `INVALID_INPUT`。会话无效、租户未知、执行过程中身份变化或授权被收回时，调用以 `DENIED` 失败。

## TenantConfig

| 配置 | 默认与作用 |
| --- | --- |
| `tenant`、`agent` | 必填。租户标识和 [Agent 配置](agent-api.zh-CN.md#agentoptions)。纯检索可用 `{}`，不需要模型 |
| `authorizeOperation(who, operation)` | 可选的操作级授权。配置后只有返回 `true` 才能继续。建议显式限定所需操作，并在业务工具内再核对资源 |
| `maxConcurrent`、`quota` | 每实例每租户默认同时处理 2 个请求。超限报 `TENANT_BUSY`。另配[用量配额](quota.md)可限制时间窗口内的请求数 |
| `knowledge`、`validateAnswer` | 检索适配器和可选的问答校验器。后者只用于 `ask` |
| `memory`、`retain`、`chatWith` | 会话存储、保留策略和执行方。默认由 `agent` 回答，使用 `team` 时还需配置团队 |
| `ingestion` | 同步策略，包含来源、读者列表和授权回调。默认未配置 |
| `audit`、`onAudit` | 前者用于[强制审计](audit.md)，后者接收操作结果、请求编号和耗时。回调失败不会阻止请求 |

下列六个方法都返回 Promise。最后一个参数 `signal?` 是可选的 `AbortSignal`。示例中的 `session` 来自业务登录，除检索外的示例需按说明另行配置并授权。

## gateway.search

[POST /v1/search](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1search) · `gateway.search(session, query, limit?, signal?) → Promise<Passage[]>`

传入非空检索词，返回可见段落的 `id`、`revision`、`text`。内置索引默认取 5 条，范围 1–50。没有可见命中时返回 `[]`。如果没有配置 `knowledge`，授权通过后会收到 `NOT_CONFIGURED`。只想看原文时使用这个方法。

```js
const rows = await gateway.search(session, '退货', 3)
for (const row of rows) console.log(row.id, row.revision, row.text)
```

## gateway.ask

[POST /v1/ask](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1ask) · `gateway.ask(session, query, question, signal?) → Promise<{ answer, citations }>`

`query` 用于检索，`question` 是交给模型的完整问题。需配置知识源和模型。返回的每条引用都含段落 ID 和版本。证据不足时处理 `INSUFFICIENT_EVIDENCE`，可提示用户换词或转人工。

```js
const { answer, citations } = await gateway.ask(session, '退货', '签收几天内可以退货？')
console.log(answer, citations.map(c => [c.id, c.revision]))
```

## gateway.run

[POST /v1/run](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1run) · `gateway.run(session, input, signal?) → Promise<运行结果>`

执行一次任务。例如 `await gateway.run(session, '查询订单 A41 的状态')`。查询订单需要先注册有资源授权的[业务工具](agent-api.zh-CN.md#tool)。返回结构与 [agent.run](agent-api.zh-CN.md#agentrun) 一致。用 `receipts` 核对宿主工具回执，业务是否完成还要查业务系统原始记录。

## gateway.chat

[POST /v1/chat](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1chat) · `gateway.chat(session, thread, input, signal?) → Promise<ChatResult>`

例如 `await gateway.chat(session, 'ticket-A41', '刚才查的订单何时送达？')`。同一用户沿用同一个 `thread`。需配置[会话记忆](memory.md)，默认只读。若配置了 `retain(turn, who)`，只有它返回非空记忆条目时才追加。返回运行结果，团队模式还可含 `delegations`。遇到 `MEMORY_CONFLICT` 时先重读会话再决定是否重发。

## gateway.team

[POST /v1/team](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1team) · `gateway.team(session, input, signal?) → Promise<团队运行结果>`

例如 `await gateway.team(session, '请物流和售后分别核对 A41')`。需先配置 [team](agent-team.md)。除运行结果外，`delegations` 记录委派信息。委派超限时检查 `DELEGATION_LIMIT` 和服务端团队预算。通过 HTTP 请求时只返回公共运行字段。

## gateway.sync

[POST /v1/sync](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1sync) · `gateway.sync(session, input, signal?) → Promise<SyncReport>`

需要支持增量同步的内置索引和 `ingestion: { source, readers, authorize }`。宿主决定来源和读者。调用方提交 1–100 项变更，先预览再写入。

```js
const plan = await gateway.sync(session, {
  dryRun: true,
  reportPartial: true,
  changes: [{ op: 'upsert', id: 'returns', markdown: '签收后 7 天内可退货。' }],
})
console.log(plan.created, plan.updated, plan.unchanged, plan.removed, plan.results)
```

`dryRun` 省略时会尝试写入。修改已有内容或删除时必须传当前 `expectedRevision`。内容和读者均未变化时可直接得到 `unchanged`。使用 `reportPartial: true` 时，版本冲突可能附带已完成的前缀 `completed`。先核对已完成的变更，详见[同步说明](sync.md)。

## createHttpHandler

`createHttpHandler(gateway, options?) → RequestListener` 返回 Node.js 请求处理函数。将以下代码追加到本页第一个示例即可在本机监听。内置适配器直接读取请求流，接入已有框架时应保留原始路径、请求体和请求头。

```js
import { createServer } from 'node:http'
import { createHttpHandler } from '@yuhangwu97/dsh-app-sdk/gateway'

const handler = createHttpHandler(gateway, { healthChecks: {} })
createServer(handler).listen(8790, '127.0.0.1')
```

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `maxBodyBytes` | 65536 | 未压缩 JSON 请求体字节上限 |
| `timeoutMs` | 60000 | 单次请求超时，单位毫秒 |
| `heartbeatMs` | 15000 | SSE 心跳间隔，单位毫秒 |
| `healthChecks` | 关闭 | 启用 `GET /healthz` 和 `GET /readyz`。空对象默认均通过，配置 `live` 和 `ready` 可查实际依赖，探针默认超时 5000 毫秒 |
| `metrics`、`metricsToken` | 关闭 | 提供返回文本的回调后开放 `GET /metrics`。单独设置抓取令牌可要求鉴权。未设令牌时应限制网络访问 |

[HTTP 接口参考](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/)包含每个请求体、成功响应、错误码和事件流。HTTP 的运行结果只公开 `text`、`receipts`、`executedTools`、`modelCalls` 和 `usage`。跟踪信息与委派详情留在服务端。
