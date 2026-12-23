# 错误处理

[English](errors.md)

DSH App SDK 在宿主运行时、HTTP/SSE 网关和浏览器客户端中使用同一套错误模型。每次失败都是 `DshError`，带有稳定的错误码、不含密钥的提示、文档链接、可重试标记和 HTTP 状态码。

`AppError` 是 `DshError` 的别名（同一个类对象）。已有代码中的 `new AppError(...)`、`instanceof AppError`、子类化以及 `CODE · detail` 消息格式继续有效。

```ts
import { AppError, DshError } from '@yuhangwu97/dsh-app-sdk'

AppError === DshError // true
new AppError('DENIED') instanceof DshError // true
```

## 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `code` | `DshErrorCode` | 下表中的稳定机器可读错误码。 |
| `message` | `string` | `CODE` 或 `CODE · detail`。`detail` 是宿主提供的上下文，绝不是上游原始响应体或密钥。 |
| `detail` | `string \| undefined` | 可选的第二个构造参数，仅用于日志，不会混入 `hint` 或 `docUrl`。 |
| `hint` | `string` | 对应错误码的稳定可操作默认提示；可按实例覆盖。 |
| `docUrl` | `string` | 指向本文对应 `### CODE` 章节的链接。 |
| `retryable` | `boolean` | 在不改变请求的前提下重试能否成功。将其视为建议；见[重试](#重试)。 |
| `status` | `number` | 网关使用的 HTTP 状态码；按错误码提供默认值，可覆盖。 |
| `requestId` | `string \| undefined` | 错误跨请求边界时由网关/客户端设置的相关 ID。 |
| `cause` | `unknown \| undefined` | 仅用于日志的底层失败；绝不会序列化到 `message`、`hint` 或 HTTP 响应中。 |

构造函数为 `new DshError(code, detail?, options?)`（或 `new AppError(...)`）：

```ts
const error = new DshError('TENANT_BUSY', 'maxConcurrent=2', {
  hint: 'Wait for the current request to finish, then retry.',
  requestId: 'req_123',
  cause: upstreamError,
})
```

选项会覆盖各错误码的默认值；当 `hint`、`docUrl`、`retryable` 和 `status` 的运行时类型错误或值无效（例如状态码不在 400–599 之间）时会被忽略。省略或无效的值回退到默认值，因此错误总是携带完整元数据。未知错误码为兼容性而接受，并回退到通用提示和 500 状态码；网关会将其映射为 `RUNTIME_FAILED`。

`DSH_ERROR_CODES`、`DSH_ERROR_DEFAULTS` 和 `isDshErrorCode()` 从 `@yuhangwu97/dsh-app-sdk/contracts` 导出，供需要完整表的工具使用。

## 捕获与分支

```ts
import { DshError, createAgent } from '@yuhangwu97/dsh-app-sdk'

try {
  await agent.run('Refund order A41')
} catch (error) {
  if (!(error instanceof DshError)) throw error

  switch (error.code) {
    case 'DENIED':
      // Check the principal's grants before asking again.
      break
    case 'MODEL_UNAVAILABLE':
    case 'TENANT_BUSY':
      // Retry only an idempotent read, with backoff.
      break
    case 'MISSING_RECEIPT':
      // A required business tool did not confirm execution.
      break
    default:
      console.error(error.code, error.hint, error.docUrl, error.requestId)
  }
}
```

- 根据 `code` 分支，不要根据消息文本分支。
- 向运维人员和开发者展示 `hint` 与 `docUrl`；不要解析 `message`。
- 使用 `retryable` 和 `status` 决定传输策略，不要依赖 `instanceof` 继承关系。
- 在浏览器客户端中，`ClientError`（从 `@yuhangwu97/dsh-app-sdk/client` 导出）继承 `DshError`，保留相同的 `code`/`status`/`requestId` 结构，且 `message === code`。不会来自服务端的客户端专用错误码为 `CLIENT_ABORTED`、`INCOMPLETE_STREAM`、`INVALID_RESPONSE`、`NETWORK_ERROR`、`RESPONSE_TOO_LARGE`、`TOKEN_ERROR` 和 `UPLOAD_FAILED`；它们回退到通用提示，且不接受网关响应返回这些错误码。

## 重试

只有可能属于临时故障的错误 `retryable` 才为 true：`MODEL_UNAVAILABLE`、`RUNTIME_FAILED`、`TENANT_BUSY` 和 `TIMEOUT`。

- 只有幂等读取才适合重试。Agent 运行、Team 运行或工具调用在失败前可能已经产生业务副作用；不要自动重放。
- 需要审批的写入使用回执与显式核对（`durableWorkflow`、`approvalCheckpoint`、`createToolApprovals`）。写入已派发后遇到 `MISSING_RECEIPT`、`TOOL_FAILED` 或 `RUNTIME_FAILED`，必须按下游记录核对，不能直接重试。
- `QUOTA_EXCEEDED`、`MEMORY_CONFLICT` 和 `REVISION_CONFLICT` 需要先改变状态才能重试成功；请先重新读取配额窗口、会话或版本。
- `ABORTED` 表示调用方取消或截止时间已到；若工作仍需要，请发起新请求。

## HTTP 映射

网关只接受下表中的错误码，并按默认状态码返回 `{"error":{"code":"...","completed"?:...}}`。未知错误码和非 `DshError` 失败会变成 `RUNTIME_FAILED` 并返回 500，因此上游原始错误与详情不会到达客户端。`UNAUTHORIZED`、`NOT_FOUND`、`METHOD_NOT_ALLOWED`、`BODY_TOO_LARGE` 和 `UNSUPPORTED_MEDIA_TYPE` 由 HTTP 边界本身抛出；`TIMEOUT` 表示请求截止时间已到。

## 错误码参考

| 错误码 | HTTP | 可重试 | 提示 |
| --- | ---: | :---: | --- |
| `ABORTED` | 504 | 否 | 请求已取消或截止时间已到；若工作仍需要，请发起新请求。 |
| `BODY_TOO_LARGE` | 413 | 否 | 将请求体减小到配置上限以内。 |
| `DELEGATION_LIMIT` | 502 | 否 | 提高委派预算或减少团队分配的任务。 |
| `DENIED` | 403 | 否 | 当前认证主体无权访问该资源；核对授权或联系管理员。 |
| `INSTALL_FAILED` | 500 | 否 | 检查包可用性、固定版本和网络访问，然后重新安装插件。 |
| `INSUFFICIENT_EVIDENCE` | 422 | 否 | 添加有权使用的知识源或缩小问题范围；绝不在缺少已校验引用时回答。 |
| `INVALID_INPUT` | 400 | 否 | 检查请求字段和值范围，然后使用修正后的输入重试。 |
| `INVALID_OUTPUT` | 502 | 否 | 模型或工具返回的数据未通过架构校验；重试前先检查输出架构。 |
| `MEMORY_CONFLICT` | 409 | 否 | 重新加载会话记忆，并基于当前版本重试。 |
| `METHOD_NOT_ALLOWED` | 405 | 否 | 使用本文档为该路由规定的 HTTP 方法。 |
| `MISSING_RECEIPT` | 502 | 否 | 在完成运行前确认所需业务工具已执行并返回回执。 |
| `MODEL_LIMIT` | 502 | 否 | 提高模型调用预算或减少工具步骤数量。 |
| `MODEL_UNAVAILABLE` | 502 | 是 | 稍后重试，或检查供应商端点和模型路由配置。 |
| `NOT_CONFIGURED` | 503 | 否 | 配置所需的凭据、模型、知识源或可选 DSH 依赖。 |
| `NOT_FOUND` | 404 | 否 | 检查端点路径；只有文档中列出的网关路由可用。 |
| `PLUGIN_CAPABILITY_MISSING` | 500 | 否 | 安装声明的 DSH 插件版本并确认其工具已注册。 |
| `PLUGIN_CONFLICT` | 409 | 否 | 移除或重命名冲突的插件或工具，然后重试。 |
| `QUOTA_EXCEEDED` | 429 | 否 | 等待配额窗口重置或提高租户额度。 |
| `REVISION_CONFLICT` | 409 | 否 | 重新加载最新版本并基于该版本提交变更。 |
| `RUNTIME_FAILED` | 500 | 是 | 检查宿主日志和可选 DSH 安装；仅在临时故障后重试幂等请求。 |
| `TENANT_BUSY` | 429 | 是 | 等其他请求结束后重试，或提高该租户的 `maxConcurrent`。 |
| `TIMEOUT` | 504 | 是 | 稍后重试；若操作幂等，可提高配置的超时时间。 |
| `TOOL_FAILED` | 502 | 否 | 业务工具在返回已校验回执前失败；重试前先检查工具结果。 |
| `UNAUTHORIZED` | 401 | 否 | 在 Authorization 请求头中提供有效的 Bearer 会话令牌。 |
| `UNEXPECTED_TOOL` | 500 | 否 | 在清单中声明插件注册的全部工具，或移除多余工具。 |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | 否 | 发送 `application/json`，可带 UTF-8 字符集，且不使用内容编码。 |

### ABORTED

调用方的 `AbortSignal` 已触发，或运行/请求截止时间已到。运行时会停止进行中的模型调用和工具回调。若工作仍需要，请发起新请求；不要把部分完成的工作当作回执。

### BODY_TOO_LARGE

HTTP 请求体超过 `maxBodyBytes`（默认 65,536 字节；任务、收件箱、会话和模型成本监听器有更大的上限）。请减小负载。`Content-Length` 在读取前检查，流式读取时再次强制限制大小。

### DELEGATION_LIMIT

Agent Team 在所需任务完成前达到 `maxDelegations`。提高预算或减少团队分配的任务。这不代表已有回执，不要自动完成工作流。

### DENIED

当前主体无权访问该租户、资源、工具或操作。授权会在整个请求中反复检查；撤销授权或角色会产生相同的错误码。核对授权或联系管理员。不要用同一凭据重试。

### INSTALL_FAILED

插件或包安装步骤失败。检查包可用性、固定版本、网络访问和安装目标，然后重新安装。安装失败时不会信任或加载任何插件代码。

### INSUFFICIENT_EVIDENCE

`askKnowledge` 没有生成回答、回答未通过校验，或引用与模型看到的段落不再匹配（内容或版本已变化）。添加有权使用的知识源或缩小问题范围；绝不在缺少已校验引用时回答。网关返回 422。

### INVALID_INPUT

字段缺失、类型错误、超过上限，或暴露了不支持的架构形状。检查请求字段和值范围，然后使用修正后的输入重试。包括不支持的工具有参数架构和过大的参数。

### INVALID_OUTPUT

模型、工具、连接器或网关返回的数据未通过架构校验（例如 `askKnowledge` 在模型没有返回所需 JSON 形状时返回 `INVALID_OUTPUT`）。重试前先检查输出架构和工具返回值。

### MEMORY_CONFLICT

会话记忆更新与另一次写入发生竞争。重新加载会话记忆，并基于当前版本重试。网关返回 409。

### METHOD_NOT_ALLOWED

该路由存在，但不接受此 HTTP 方法。使用文档中的方法（网关操作用 `POST`；启用的健康与指标端点用 `GET`）。响应包含 `Allow` 请求头。

### MISSING_RECEIPT

`requiredTools` 中声明的工具未执行，或插件调用在模型结束前没有产生预期的工具回执。在完成运行前确认所需业务工具已执行并返回回执。

### MODEL_LIMIT

Agent、Team 或持久化步骤达到 `maxModelCalls` 预算。提高模型调用预算或减少工具步骤数量。这是策略限制，不是供应商故障。

### MODEL_UNAVAILABLE

上游模型端点不可达、返回非 2xx 响应，或拒绝回环桥接请求。稍后重试，或检查供应商端点和模型路由配置。仅重试幂等请求；网关将其映射为 502（见 [HTTP 映射](#http-映射)）。

### NOT_CONFIGURED

缺少所需的凭据、模型、知识源、宿主回调或可选 DSH 依赖。配置所需的凭据、模型、知识源或可选 DSH 依赖。网关返回 503。

### NOT_FOUND

HTTP 路径不是文档中列出的网关路由。检查端点路径；只有文档中列出的网关路由可用。

### PLUGIN_CAPABILITY_MISSING

声明的 DSH 插件未安装、固定版本不兼容，或预期工具不在已注册清单中。安装声明的 DSH 插件版本并确认其工具已注册。

### PLUGIN_CONFLICT

插件或工具名与宿主工具、另一个插件或 SDK 保留 ID 冲突。移除或重命名冲突的插件或工具，然后重试。

### QUOTA_EXCEEDED

共享租户配额、预算或大小额度已耗尽。等待配额窗口重置或提高租户额度。不要自动重试写入。

### REVISION_CONFLICT

文档、审批或应用版本自读取后已变化；对于部分同步响应，已完成的片段会随冲突一起返回。重新加载最新版本并基于该版本提交变更。

### RUNTIME_FAILED

发生宿主侧运行时、DSH 子进程、沙箱或意外回调失败。检查宿主日志和可选 DSH 安装；仅在临时故障后重试幂等请求。详情绝不包含上游原始错误响应体。

### TENANT_BUSY

该租户达到 `maxConcurrent` 个活动操作。等其他请求结束后重试，或提高该租户的 `maxConcurrent`。网关返回 429。

### TIMEOUT

请求截止时间已到（网关 `timeoutMs`、运行超时或客户端空闲超时）。稍后重试；若操作幂等，可提高配置的超时时间。超时的写入不等于失败的写入；重试前先核对。

### TOOL_FAILED

业务工具在产生已校验回执前抛出错误或返回错误。失败的工具可能已经产生副作用。重试前先检查工具结果；需要审批的写入必须核对回执。

### UNAUTHORIZED

HTTP `Authorization` 请求头缺失或格式错误，或会话不是 Bearer 令牌。在 Authorization 请求头中提供有效的 Bearer 会话令牌。网关还会发送 `WWW-Authenticate: Bearer`。

### UNEXPECTED_TOOL

模型调用了不在宿主允许工具清单中的工具，或插件注册了未声明的工具。在清单中声明插件注册的全部工具，或移除多余工具。

### UNSUPPORTED_MEDIA_TYPE

请求体不是 `application/json`（可选 `charset=utf-8`），或使用了 gzip 等内容编码。发送 `application/json`，可带 UTF-8 字符集，且不使用内容编码。

## 安全说明

- `hint` 与 `docUrl` 默认值是根据错误码生成的固定字符串；绝不包含请求数据、凭据、提示词、工具结果、文件路径或供应商错误。
- `detail` 只包含在 `message` 中。宿主应避免在 `detail` 中写入密钥和上游原始响应体；SDK 在 HTTP 边界把意外错误折叠为 `RUNTIME_FAILED`，并且只暴露 `{ error: { code, completed? } }`。
- 浏览器客户端和服务端共用同一个错误模块，不导入 Node.js 模块，因此两套环境使用相同的错误码与默认值。
- 记录日志时优先使用 `code`、`requestId` 和 `hint`；将 `cause` 视为敏感的诊断数据。
