# 流式事件与文本预览

[组合式应用](composed-app.md)的服务端使用 `app.stream`，浏览器使用 `createClient({ mode: 'app', ... })` 返回的 `client.stream`。两端使用同一组应用事件。若只需要最终结果，直接调用一次 `run` 即可。

## app.stream

### 从组合应用开始

构建 `v0.8.0` 源码后，在仓库根目录执行以下任一命令。示例默认使用离线脚本。如需在前两个命令中使用真实模型，请先确认示例提示词可外发并接受调用费用，再在服务端配置 `DEEPSEEK_API_KEY` 和 `USE_DEEPSEEK=1`。第三个命令始终离线。

```sh
node examples/stream.mjs
node examples/stream.mjs --text
node examples/composed.mjs --browser
```

前两个命令展示[公开文本流](../examples/stream.mjs)，第三个命令运行[带知识与工具的浏览器客户端](../examples/composed.mjs)。服务端第三个参数与 [app.run](composed-app.md#apprun) 相同。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({ tenant, authenticate, model, publicText: true })
for await (const event of app.stream(session, question, { signal })) {
  if (event.type === 'text.delta') appendPreview(event.text)
  if (event.type === 'run.finish') replacePreview(event.result.text)
  if (event.type === 'run.error') clearPreview()
}
```

### 应用事件字段

| `event.type` | 其他字段 | 消费方式 |
| --- | --- | --- |
| `run.start` | 无 | 开始显示处理进度。此时尚不能推断鉴权成功 |
| `knowledge.search` | 无 | 表示开始检索，不代表已有匹配资料 |
| `tool.start`、`tool.result` | `name` | 分别表示准备调用业务工具和工具成功返回。不会携带参数或原始结果 |
| `text.delta` | `text` | 将可见文本追加到当前消息。默认在复核通过后一次交付 |
| `citation` | `citation.id`、`citation.revision` | 每条来源一个事件。按读者权限取原文 |
| `usage` | `modelCalls`、`usage` | 用量可能为 `null`，表示没有完整统计 |
| `run.finish` | `result` | 成功终态。用 `result.text` 替换预览，避免重复追加 |
| `approval.required` | `result.runId`、`result.approval` | 待审批终态。交给[宿主审批流程](tool-approval.md#appresume)，无需等待 `run.finish` |
| `run.error` | `code`，浏览器可能还有 `status`、`requestId` | 失败终态。丢弃未确认的文本，保留脱敏诊断信息 |

### HTTP 与取消

[POST /v1/app](composed.openapi.json) 默认返回 JSON。发送 `Accept: text/event-stream` 请求 SSE。网络帧中的 `status` 对应 `run.start`，`progress` 传递检索、工具和公开文本进度，`heartbeat` 由客户端处理。客户端读完 `response` 和整个消息流后，才根据结果补齐未预览的文本、引用、用量与终态，或交付待审批记录。

HTTP 200 后仍可能收到 `error` 帧。连接建立前也可能失败，此时客户端可能直接收到 `run.error`。缺少完整终帧时按结果未知处理。客户端限制响应为 4 MiB，等待响应头和相邻读取的超时均为 90 秒。传入 `signal` 可限制总时长。用户主动取消时可能看到浏览器的 `CLIENT_ABORTED` 或服务端的 `ABORTED`。断线或取消都不会撤销已发出的业务写入。

## app.streamText

服务端只消费文本时使用。发生错误会抛出 `AppError`。配置了 `approvals` 的应用必须使用完整事件流，以免漏掉待审批单号。

```ts
for await (const text of app.streamText(session, question, { signal })) {
  process.stdout.write(text)
}
```

## 哪些内容可以提前展示

默认等到模型结果和宿主校验都完成后再交付文本。只有可公开、允许用户立即看到未校验内容的普通生成任务，才适合由服务端显式开启实时文本。组合应用配置 `knowledge`、`memory`、`approvals` 或非空的工具、Skills、插件列表时，同时开启 `publicText: true` 会在创建时触发 `INVALID_INPUT`。`generate` 始终等待结构校验。

## 底层 Agent 回调

底层 `createAgent` 也支持受信任的 `onEvent` 回调。以下例子在服务端使用已有的模型配置和已核验的身份，只处理一次公开请求。复用同一 Agent 时它的回调会收到该实例上所有请求的事件，不能把用户专属的响应流绑定到共享实例上。

```ts
import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({
  model,
  publicText: true,
  async onEvent(event) {
    if (event.type === 'text.delta') await appendPreview(event.text)
  },
})

try {
  const result = await agent.run('写一首关于春天的短诗', principal, signal)
  await replacePreview(result.text)
} catch (error) {
  await clearPreview()
  throw error
}
```

底层回调只接收 `text.delta`、`tool.start`、`tool.result`。工具开始后仍可能被拒绝，待审批的操作不会发出工具成功事件。回调返回 Promise 时，运行时等待消费完成再继续。回调失败会终止本轮，取消信号或超时可以中断等待。已经送出的内容无法收回，已经发出的业务写入也不会自动撤销。若状态未知，先按原请求查回执。

## 数据边界

- DSH 仍负责实际生成和最终结果。宿主在现有的模型回环代理里读取上游 SSE，不额外发起模型请求。DeepSeek Messages 仅观察文本块，OpenAI 兼容路由仅观察第一候选的 `delta.content` 字符串。离线脚本的一条字符串回复会产生一次文本事件。
- 运行时不转发原始帧、独立推理字段、工具参数或工具结果。若模型把私密内容直接写入可见文本字段，SDK 无法在提前发送前识别它。不要给含隐私或受限制材料的任务开启预览，也不要把开启预览的低层 Agent 传给 `askKnowledge`。
- 实时预览依赖上游发送增量，代理缓冲或仅返回最终结果的模型可能无法逐段显示。模型文本开始投递后若发生二次请求，或已投递的文本与最终回复不一致，运行会失败。以最终结果为准。
- 运行时协议探测不产生业务事件。原有单操作应用的 HTTP/SSE 进度与结果协议保持不变。
