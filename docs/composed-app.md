# 组合式应用与结构化输出

让同一位客服助手读政策、查订单、记住上下文时，服务端调用 `createApp` 并省略 `mode`。已有的[四种单操作模式](app.md)可以继续使用。本文使用 TypeScript / Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），自 `@yuhangwu97/dsh-app-sdk@0.3.0` 起内置支持。

## 选择调用方式

每轮只选一个入口，避免重复请求。业务对象的校验规则和审批决定由服务端管理。

| 需要什么 | 服务端 | 浏览器 |
| --- | --- | --- |
| 最终答案、引用和工具回执 | `app.run(session, input, options)` | `client.run(input, options)` |
| 类型安全的业务字段 | `app.generate(session, input, { output, ...options })` | 通过宿主业务接口获取已校验字段 |
| 工具进度、文本与终态 | [app.stream](runtime-events.md#appstream) | `client.stream(input, options)` |
| 只取文本 | [app.streamText](runtime-events.md#appstreamtext) | 消费事件流的 `text.delta` 并核对终态 |
| 审批或查询原单回执 | [app.resume](tool-approval.md#appresume) | 通过宿主审批页办理 |

## 先跑一笔订单

在仓库根目录执行 `npm ci --ignore-scripts` 和 `npm run build`。[订单示例](../examples/composed.mjs)使用合成会话、离线模型和本地 DSH，浏览器模式通过回环端口调用 HTTP 客户端，运行结束后关闭服务。

| 命令 | 可观察结果 |
| --- | --- |
| `node examples/composed.mjs` | 结合知识、订单工具和会话，返回答案、引用、工具回执和用量 |
| `node examples/composed.mjs --structured` | 返回 `{ eligible: true, daysLeft: 4 }` 和引用 |
| `node examples/composed.mjs --browser` | 依次看到检索、工具、文本、引用、用量和完成事件 |
| `node examples/stream.mjs` | 公开文本的事件流，默认离线 |
| `node examples/openapi-tools.mjs` | 从 OpenAPI 生成订单查询和政策列表，过滤内部字段 |
| `node examples/openapi-approval.mjs` | 从 OpenAPI 生成须审批的 POST 工具，审批后向本地服务提交退款 |
| `node examples/tool-approval.mjs auto` | 低于阈值的退款直接执行，不进入审批 |
| `node examples/tool-approval.mjs lost-reply` | 退款进入待审批，模拟提交后响应丢失，再按原单核对回执 |

## createApp

### 服务端只创建一次

由宿主提供 `authenticate`、`model`、订单查询工具 `getOrder` 和脱敏函数 `redact`。会话校验返回获权的 `{ tenant, user }` 或 `null`，要能反复检查撤权。模型配置保留在服务端。

```ts
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  tenant: 'shop', authenticate, model,
  instructions: '结合订单和售后政策回答，不承诺退款。',
  knowledge: [{ id: 'returns', revision: '7', markdown: '签收后七天内可申请退货。' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: redact(input) }),
  tools: [getOrder],
  requiredTools: ['getOrder'],
})
```

- 只需普通生成时，保留 `tenant`、`authenticate`、`model` 三项即可。可选的 `name` 和 `instructions` 会进入提示词，不要放入密钥或授权规则。
- `knowledge` 支持已有知识适配器，或一组应用租户内的 Markdown 文档。文档省略 `readers` 表示租户内可读，限制读者时传入用户 ID 数组。内联文档在创建时建立内存索引，动态权限和更新使用带检索及复核能力的知识源。
- `createMemory()` 默认使用进程内存储。配置 `memory` 后默认仅读，显式配置 `retain` 才保存，返回 `null` 跳过本轮。不要把权限可能变化的知识原文或工具结果复制到长期记忆。
- `tools` 接受工具或一层工具数组，可直接放入 [openapi()](openapi-tools.md) 返回值。`skills` 和 `plugins` 接受宿主审查后加载的 [Skill](skills.md) 和 [DSH 插件](dsh.md)；组合配置与预设应用也接受 `extensions`（与 `createAgent` 相同的选项对象或 `dsh.extensions.json` 路径；单操作 `mode` 配置会拒绝该字段）。扩展在组合前加载并合并 `tools`/`skills`/`plugins`：扩展工具可在 `run`/`generate`/`stream` 中调用并可列入 `requiredTools`，扩展 Skill 会加入提示词指令（需关闭 `publicText`）；重复的工具/插件/Skill 名或缺少插件能力返回 `INVALID_INPUT`，可审批扩展工具仍需 `approvals`；扩展加载失败会在构建任何运行时前拒绝 `createApp`。原生插件是受信代码，审批只覆盖声明了审批的业务工具。
- 所有组合调用以 `run` 操作进入同一个租户网关，沿用 `authorizeOperation`、并发、配额、审计和取消信号。授予组合应用前要校验该应用的准入，知识源、每个业务工具和审批人各自校验权限。
- 同一实例默认最多并发两次请求，每轮最多调用模型八次，运行时默认超时 60 秒。可分别设置 `maxConcurrent`、`maxModelCalls`、`timeoutMs`，单次模型输出上限使用 `maxTokens`。

## app.run

`createApp` 是异步工厂：调用 `await createApp(...)`，返回统一的 `DshApp`（`handler`、`run`、`generate`、`stream`、`streamText`、`approvalStatus`、`resume`、`listen`、`close`）。单操作 `mode` 应用只提供 `run` 和 `handler`，其余方法以 `NOT_CONFIGURED` 拒绝。

```ts
const result = await app.run(session, '订单 A41 还能退货吗？', { thread: 'returns-41' })
console.log(result.text, result.citations, result.receipts)
```

`session` 是业务会话字符串。`input` 不能为空或以斜杠命令开头。第三个参数只接受以下字段。

| 字段 | 使用条件 | 说明 |
| --- | --- | --- |
| `thread` | 配置 `memory` 后必传，否则省略 | 本次会话标识，最多 256 个字符。后续追问复用同一值 |
| `query` | 仅配置 `knowledge` 时可传 | 默认用当前问题检索，追问时可显式指定检索词，如 `退货期限` |
| `signal` | 可选 | 传入 `AbortSignal` 取消请求。已提交的业务动作不会随之撤回 |

当 `status` 为 `completed` 时，结果包含 `text`、`citations`、`receipts`、`modelCalls` 和 `usage`。每条引用仅含 `id` 和 `revision`。工具回执只记录成功调用的工具名，涉及金额、日期的结论仍由业务校验。启用知识后，每轮都需要可用证据，SDK 会复查模型见过的全部段落。`validateAnswer` 可进一步核验答案，必须明确返回 `true` 才放行。

## app.generate

### 直接获取业务对象

用 `generate` 替代本次 `run`，无需先生成再请求一次。宿主提供能转换为 JSON Schema 的 Zod 契约，TypeScript 从它推导 `data` 类型。

```ts
const result = await app.generate(session, '订单 A41 还能退货吗？', {
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})
console.log(result.data.daysLeft, result.citations)
```

结构化任务会先生成 JSON，再对结果做本地解析和 Zod 校验。普通模式能移除一层完整的 JSON 代码围栏。知识模式要求外层为带 `answer` 和 `citations` 的 JSON，模型按 Schema 生成内层 `answer`，SDK 再从服务端资料构造引用。此时 `validateAnswer` 收到的 `answer` 是内层 JSON 字符串。

输出契约须可转换为 JSON Schema，序列化后长度不超过 65,536 个字符。SDK 不会为修复格式自动重放工具。展示或写入业务字段时使用校验后的 `data`，不要直接信任原始 `text`。已配置审批时，`generate` 和 `run` 都要先检查 `result.status`，待审批没有最终答案或业务对象。

## createClient

### 让浏览器使用同一套事件

服务端用 Node.js 的 `createServer(app.handler)` 挂载，浏览器仅导入轻量客户端。服务端省略 `mode`，浏览器显式指定 `mode: 'app'`。将可信的网关前缀 `/ai` 代理到该服务，转发时去掉前缀。浏览器提供业务 Bearer 会话，不能选择模型、覆盖工具、上传 Schema 或提交审批决定。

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

客户端会自动拼接 [POST /v1/app](composed.openapi.json)，因此 `baseURL` 只填可信服务的地址或挂载前缀。每次请求从 `token` 获取当前会话，客户端不发送 Cookie，也不跟随重定向。使用 HttpOnly Cookie 的业务可由后端校验会话后直接调用 `app.run`。参见[应用事件与 SSE 帧](runtime-events.md)。

## 审批与旧接口

配置 [tool.approval 和 approvals.store](tool-approval.md) 后，工具只发起申请，宿主通过 `app.resume(reviewerSession, runId, { decision: 'approve' })` 办理。审批申请前必须先拿到其余 `requiredTools` 的成功回执。生产环境使用持久化 CAS 存储和下游幂等回执。服务端保管原申请摘要和单号，审批与查回执都通过已认证的宿主流程调用。

原来显式选择 `mode: 'ask' | 'chat' | 'lookup' | 'run'` 的代码无需改动。原路径、结果、SSE 事件和 `/vercel` 适配保持原样。若准备迁移，先核对操作授权、路由、结果和事件，再同时切换服务端和客户端。组合模式的 `generate`、`resume` 只提供服务端方法。Go、Python 及原有多租户 HTTP 网关继续使用原协议。

## 常见问题

| 错误码 | 建议处理 |
| --- | --- |
| `INVALID_INPUT` | 核对服务端是否省略 `mode`、选项与已配置能力是否匹配、输出契约能否转换 |
| `INSUFFICIENT_EVIDENCE` | 检查读者权限、检索词、引用编号、资料版本及 `validateAnswer`，不要绕过证据要求重新生成 |
| `INVALID_OUTPUT` | 核对模型返回的 JSON 与 Schema。带知识时先检查外层 `answer` 和 `citations` |
| `MISSING_RECEIPT` | 核对 `requiredTools` 是否使用工具的真实名称，检查工具是否在生成答案或发起审批前完成 |
| `MEMORY_CONFLICT` | 会话已变化，重新读取最新上下文并确认用户意图，避免并发续写同一轮 |
| `TENANT_BUSY` 或 `QUOTA_EXCEEDED` | 检查实例并发上限和租户额度。业务写入结果未知时先查原单 |
