# 流式事件与文本预览

普通应用使用 [应用入口](app.md) 的 `app.stream()`。每次只发起一个请求，页面可以根据 `tool.start` 显示进度，用 `text.delta` 追加文本，再用 `run.finish` 返回的结果覆盖预览并展示引用。遇到 `run.error` 或断线时丢弃未确认的预览。收到 `approval.required` 时展示待审批记录，等待有权限的审核人处理。

## 从组合应用开始

构建主干源码后，在仓库根目录执行以下任一命令。示例默认使用离线脚本。若已获准向模型发送示例中的公开提示词并接受调用费用，可在服务端配置 `DEEPSEEK_API_KEY` 后加上 `USE_DEEPSEEK=1`。

```sh
node examples/stream.mjs
node examples/stream.mjs --text
```

[完整示例](../examples/stream.mjs) 使用同一个应用。按需选用 `stream` 或只返回文本的 `streamText`，避免对同一问题重复请求。使用审批工具的应用须选用 `stream` 来处理审批事件。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = createApp({ tenant, authenticate, model, publicText: true })
for await (const event of app.stream(session, question, { signal })) {
  if (event.type === 'text.delta') appendPreview(event.text)
  if (event.type === 'run.finish') replacePreview(event.result.text)
  if (event.type === 'run.error') clearPreview()
}
```

## 哪些内容可以提前展示

默认等到模型结果和宿主校验都完成后再交付文本。只有可公开、允许用户立即看到未校验内容的普通生成任务，才适合由服务端显式开启实时文本。需要依赖知识证据、会话记忆、审批、工具、Skills、插件、结构化输出或人工复核时，请保留默认行为。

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

| 底层事件 | 可见字段 | 时机 |
| --- | --- | --- |
| `text.delta` | `text` | 公开文本模式下，收到完整的可见文本增量后 |
| `tool.start` | `name` | 宿主校验会话、定位工具之后，调用工具之前。工具仍可能拒绝执行 |
| `tool.result` | `name` | 工具成功返回且宿主复核通过后。待审批的操作不会发出成功事件 |

回调返回 Promise 时，运行时等待消费完成再继续。回调失败会终止本轮，取消信号或超时可以中断等待。已经送出的内容无法收回，已经发出的业务写入也不会自动撤销。若状态未知，先按原请求查回执。

## 数据边界

- DSH 仍负责实际生成和最终结果。宿主在现有的模型回环代理里读取上游 SSE，不额外发起模型请求。DeepSeek Messages 仅观察文本块，OpenAI 兼容路由仅观察第一候选的 `delta.content` 字符串。离线脚本的一条字符串回复会产生一次文本事件。
- 运行时不转发原始帧、独立推理字段、工具参数或工具结果。若模型把私密内容直接写入可见文本字段，SDK 无法在提前发送前识别它。不要给含隐私或受限制材料的任务开启预览，也不要把开启预览的低层 Agent 传给 `askKnowledge`。
- 实时预览依赖上游发送增量，代理缓冲或仅返回最终结果的模型可能无法逐段显示。模型文本开始投递后若发生二次请求，或已投递的文本与最终回复不一致，运行会失败。以最终结果为准。
- 运行时协议探测不产生业务事件。原有单操作应用的 HTTP/SSE 进度与结果协议保持不变。
