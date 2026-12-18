# 组合式应用 · Composed applications

适用于 TypeScript / Node.js 24.9+（`@yuhangwu97/dsh-app-sdk@0.3.0`+ 内置支持）。从仓库源码运行时，先在根目录执行 `npm ci --ignore-scripts` 和 `npm run build`。

For a single operation keep [the original mode](app.md). To combine capabilities omit `mode` and use one server-owned application. The same instance supports direct calls and a [dedicated HTTP/SSE route](composed.openapi.json). [Offline example](../examples/composed.mjs) · [Generated tools](openapi-tools.md) · [Streaming](runtime-events.md) · [Approvals](tool-approval.md)

## 先跑一笔订单

下面的示例使用合成会话、离线模型和本地 DSH。浏览器示例通过临时回环端口调用真正的 HTTP 客户端，运行结束后关闭服务。

| 命令 | 可观察结果 |
| --- | --- |
| `node examples/composed.mjs` | 结合知识、订单工具和会话，返回答案、引用、工具回执和用量 |
| `node examples/composed.mjs --structured` | 返回 `{ eligible: true, daysLeft: 4 }` 和引用 |
| `node examples/composed.mjs --browser` | 依次看到检索、工具、文本、引用、用量和完成事件 |
| `node examples/stream.mjs` | 公开文本的事件流，默认离线 |
| `node examples/openapi-tools.mjs` | 从 OpenAPI 生成订单查询和政策列表，过滤内部字段 |
| `node examples/openapi-approval.mjs` | 从 OpenAPI 生成须审批的 POST 工具，审批后向本地服务提交退款 |
| `node examples/tool-approval.mjs lost-reply` | 退款进入待审批，模拟提交后响应丢失，再按原单核对回执 |

## 服务端只创建一次

下面的 `authenticate`、`model` 和 `orders` 来自宿主。会话校验要返回获权的 `{ tenant, user }` 或 `null`。模型配置保留在服务端。

```ts
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = createApp({
  tenant: 'shop', authenticate, model,
  instructions: '结合订单和售后政策回答，不承诺退款。',
  knowledge: [{ id: 'returns', revision: '7', markdown: '签收后七天内可申请退货。' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: redact(input) }),
  tools: [orders],
})

const result = await app.run(session, '订单 A41 还能退货吗？', { thread: 'returns-41' })
console.log(result.text, result.citations, result.receipts)
```

- 只需普通生成时，保留 `tenant`、`authenticate`、`model` 三项即可。可选的 `name` 和 `instructions` 会进入提示词，不要放入密钥或授权规则。
- `knowledge` 支持已有知识适配器，或一组应用租户内的 Markdown 文档。文档省略 `readers` 表示租户内可读，限制读者时传入用户 ID 数组。内联文档在创建时建立内存索引，动态权限和更新使用带检索及复核能力的知识源。
- 默认用当前问题检索。追问可传 `{ thread, query: '退货期限' }`。开启知识后，每次都需要可用证据，仍会复查模型见过的全部段落。证据不足时返回 `INSUFFICIENT_EVIDENCE`。工具回执只证明调用成功，涉及金额、日期的业务结论可通过 `validateAnswer` 再核验。
- 开启 `memory` 必传 `thread`。默认仅读，显式配置 `retain` 才保存，返回 `null` 跳过本轮。不要把权限可能变化的知识原文或工具结果复制到长期记忆。无记忆时不传 `thread`，无知识时不传 `query`。
- `tools` 接受工具或一层工具数组，可直接放入 [openapi()](openapi-tools.md) 返回值。`skills` 和 `plugins` 接受宿主审查后加载的 [Skill](skills.md) 和 [DSH 插件](dsh.md)。原生插件是受信代码，审批只覆盖声明了审批的业务工具。
- 所有组合调用以 `run` 操作进入同一个租户网关，沿用 `authorizeOperation`、并发、配额、审计和取消信号。授予组合应用前要校验该应用的准入，知识源、每个业务工具和审批人各自校验权限。

## 直接获取业务对象

用 `generate` 替代本次 `run`，无需先生成再请求一次。宿主提供能转换为 JSON Schema 的 Zod 契约，TypeScript 从它推导 `data` 类型。

```ts
const result = await app.generate({
  session, input: '订单 A41 还能退货吗？', thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})
console.log(result.data.daysLeft, result.citations)
```

结构化任务会先生成 JSON，再对结果做本地解析和 Zod 校验。普通模式能移除一层完整的 JSON 代码围栏。知识模式要求外层为带 `answer` 和 `citations` 的 JSON，模型按 Schema 生成内层 `answer`，SDK 再从服务端资料构造引用。此时 `validateAnswer` 收到的 `answer` 是内层 JSON 字符串。

契约不支持时在执行前报 `INVALID_INPUT`。格式或字段不符合要求时返回 `INVALID_OUTPUT`，不会为修复格式自动重放工具。展示或写入业务字段时使用校验后的 `data`，不要直接信任原始 `text`。已配置审批时，`generate` 和 `run` 都要先检查 `result.status`，待审批没有最终答案或业务对象。

## 让浏览器使用同一套事件

服务端用 `createServer(app.handler)` 挂载，浏览器仅导入轻量客户端。将可信的网关前缀 `/ai` 代理到该服务，转发时去掉前缀。浏览器提供业务 Bearer 会话，不能选择模型、覆盖工具、上传 Schema 或提交审批决定。

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
  if (event.type === 'run.error') discardPreviewAndReport(event.code)
}
```

服务端也可直接使用 `app.stream(session, question, options)`。两端都以 `run.start` 表示处理开始，可能收到 `knowledge.search`、`tool.start`、`tool.result`、`text.delta`、`citation`、`usage`，终态为 `run.finish`、`approval.required` 或 `run.error`。工具事件只有名称。最终答案覆盖预览，不能再追加一次。只有纯文本应用可显式开启 `publicText: true` 提前交付上游文本，详见[预览限制](runtime-events.md)。

应用仅监听 `POST /v1/app`。默认返回 JSON，SSE 沿用 `status`、`heartbeat`、`response`、`error` 帧，在新路径上额外支持 `progress`。SDK 在完整终帧后从结果构造引用、用量和终态。断线时结果未知，尤其不要自动重放写入。只想取文本时可在服务端用 `streamText`，它在错误时抛出 `AppError`，带审批的应用需要完整事件流。

## 审批与旧接口

配置 [tool.approval 和 approvals.store](tool-approval.md) 后，工具只发起申请，宿主通过 `app.resume(reviewerSession, runId, { decision: 'approve' })` 办理。审批申请前必须先拿到其余 `requiredTools` 的成功回执。生产环境使用持久化 CAS 存储和下游幂等回执。服务端保管原申请摘要和单号，审批与查回执都通过已认证的宿主流程调用。

原来显式选择 `mode: 'ask' | 'chat' | 'lookup' | 'run'` 的代码无需改动。原路径、结果、SSE 事件和 `/vercel` 适配保持原样。若准备迁移，先核对操作授权、路由、结果和事件，再同时切换服务端和客户端。组合模式的 `generate`、`resume` 只提供服务端方法。Go、Python 及原有多租户 HTTP 网关继续使用原协议。
