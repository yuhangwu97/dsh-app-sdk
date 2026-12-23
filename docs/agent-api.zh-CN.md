# Agent 与业务工具 API

下文使用 Node.js 服务端 SDK 0.12.0 查询一笔订单，说明如何核对身份、工具、回执和用量。安装方式和 HTTP 接入分别见 [Node.js 接入指南](node-api.zh-CN.md)与[网关协议](http.md#中文说明)。

## createAgent

`createAgent(config?: AgentOptions)` 同步返回包含 `ready` 和 `run` 的对象。构造阶段检查工具名、插件 ID、技能和调用限制。使用 DSH 时，探测或运行需要写入临时目录、监听回环端口和创建子进程的权限。选择 `protocol: 'host'` 时，SDK 在应用进程内运行。接入方式和适用的源码构建见[宿主运行时指南](host-runtime.md#中文说明)。

**最小可运行示例**。将以下内容保存为 `order.mjs`，执行 `node order.mjs`。脚本模型指定调用步骤，实际执行本机 DSH 和业务工具。无需模型密钥。

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const row = { id: 'A41', tenant: 'shop', owner: 'lin', status: 'shipped' }
const lookup = tool({
  name: 'lookup_order',
  description: '查询当前用户的订单状态',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, args) =>
    who.tenant === row.tenant && who.user === row.owner && args.id === row.id,
  execute: () => ({ status: row.status })
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted(
    { tool: 'lookup_order', args: { id: 'A41' } },
    '订单 A41 已发货。'
  ) }
})
const who = { tenant: 'shop', user: 'lin' }
const report = await agent.ready()
const result = await agent.run('订单 A41 发货了吗？', who)
console.log(report.profile, report.tools.join(', '))
console.log(result.runtimeStatus, result.receipts.join(', '))
console.log(result.text)
```

预期输出如下。第一行来自注册清单，第二行来自本次运行，第三行是预设的模型回复。

```text
sdk-minimal lookup_order
completed lookup_order
订单 A41 已发货。
```

## AgentOptions

所有字段均可省略。直接调用 `createAgent().ready()` 可检查空运行时。执行 `run` 需要可用的 [Model](#model)。

| 字段 | 类型与默认值 | 生效范围 |
| --- | --- | --- |
| `tools` | `readonly BusinessTool[]`，空数组 | 由宿主管理的业务工具。与插件工具共用名称空间 |
| `plugins` | `readonly Plugin[]`，空数组 | 仅 DSH 支持。每项需声明工具或非空 `contextIncludes`。ID 唯一，保留 `business-tools` 和 `app-llm-pi-ai` |
| `skills` | `readonly Skill[]`，空数组 | 最多 8 个由 [loadSkill](skills.md#中文说明) 加载的不同名称的技能。指令会置于用户请求前，不授予工具权限 |
| `model` | `Model`，默认无有效密钥 | 选择本地脚本、DeepSeek、OpenAI 兼容服务或宿主适配器 |
| `requiredTools` | `readonly string[]`，空数组 | 每次运行必须成功执行的业务工具名 |
| `maxModelCalls` | 正安全整数，默认 8 | 单次运行的模型请求上限。示例中选取工具和生成结论各算一次 |
| `maxTokens` | 正安全整数，默认未设置 | DSH 转发模型请求时覆盖每次请求的 `max_tokens`。宿主适配器每步收到该值，并据此限制输出 |
| `timeoutMs` | 整数 1 至 2,147,483,647，默认 60,000 | DSH 的能力探测和运行分别计时。宿主模式的模型调用和 SDK 权限检查共用本轮时限，包括返回前复核 |
| `checkAccess` | `() => Promise<void>`，默认无 | 运行中可多次执行的只读权限检查。撤权时抛出 `new AppError('DENIED')`，返回布尔值不会拒绝请求 |
| `onTrace` | `TraceSink`，默认无 | 每次 `run` 结束后接收独立的 [RunTrace](#runtrace) 副本 |

同名工具、未知的必调工具或越界预算会触发 `INVALID_INPUT`。已构造的 Agent 会保留配置快照。更换模型、技能或插件后，重新构造并检查新对象。

## Model

从下列配置中选择一种。直接导入 SDK 时，宿主显式传入密钥；也可以使用 `'deepseek'` 简写或省略 `model`，此时从宿主进程读取 `DEEPSEEK_API_KEY`。SDK 不会自动加载 `.env` 文件。

| 配置 | 必填字段 | 可选字段与默认值 |
| --- | --- | --- |
| 本地脚本 | `script(request, index)` | 从第 0 次请求开始，同步返回文本或 `{ tool, args }`。可用示例中的 `scripted(...steps)` |
| DeepSeek | 非空 `apiKey` | `protocol` 省略或填 `'deepseek'`，`name` 默认 `deepseek-v4-flash` |
| OpenAI 兼容 | `protocol: 'openai'`、`baseURL`、`name`，非回环地址还需 `apiKey` | `contextWindow` 默认 32,768，最大 2,000,000。`maxTokens` 默认取 4,096 和窗口大小的较小值，最大 1,000,000 且不超过窗口 |
| 宿主适配器 | `protocol: 'host'`、非空 `name` 和 `step` 函数 | 每步返回最终文本或一个已注册的工具调用请求，供应商连接和凭据由适配器管理 |

兼容服务的窗口和输出限制均为正安全整数。这里的 `model.maxTokens` 描述模型条目，顶层 `AgentOptions.maxTokens` 控制实际转发的单次请求。请让两者符合服务端限制。

宿主模式下，单次工具参数和结果各限 64,000 UTF-8 字节，最终文本限 4 MiB。DSH 插件与 `conversations.nativeQuestions` 仅在 DSH 模式可用。模型步骤、用量及动态表单见[宿主运行时指南](host-runtime.md#中文说明)。

**切换到 DeepSeek**。在服务端注入密钥后，用下段代码替换示例中的 `const agent = ...`。模型会收到问题和工具结果，调用可能计费。

```js
const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey?.trim()) throw new Error('Missing DEEPSEEK_API_KEY')
const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { apiKey },
  maxModelCalls: 4,
  maxTokens: 1024
})
```

**兼容服务示例**。将以下对象作为 `model`。把名称和地址替换成服务端批准的值。SDK 会在基础地址之后追加 `/chat/completions`。

```json
{
  "protocol": "openai",
  "baseURL": "http://127.0.0.1:8080/v1",
  "name": "local-model",
  "contextWindow": 32768,
  "maxTokens": 4096
}
```

仅 `127.0.0.1`、`localhost` 和 `[::1]` 允许使用 HTTP 或省略密钥。其他地址要求 HTTPS 和密钥。地址不得包含用户信息、查询参数或片段。密钥和目标地址应来自服务端配置。

## tool

`tool(spec)` 同步返回 `BusinessTool`。以下字段全部必填。示例中仅开放 `id` 参数，租户和用户来自宿主。

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `name` | `string` | 1 至 64 个字符，以英文字母开头，其余可用英文字母、数字和下划线 |
| `description` | `string` | 说明适用场景和作用。避免在描述中填写内部凭据 |
| `input` | Zod 对象 | 描述模型可以提交的参数。调用时递归拒绝未声明的对象字段 |
| `output` | Zod 模式 | 校验并筛选返回值。序列化后必须是有效 JSON，最多 64,000 字节 |
| `authorize(principal, data)` | 同步或异步返回布尔值 | 只在返回 `true` 时继续执行。按租户、用户、资源和动作授权 |
| `execute(data, context)` | 同步或异步返回业务结果 | 接收校验后的参数。用 `context.principal` 到数据源复核权限，把 `context.signal` 传给下游 |

**输入模式限制**。支持字符串、数字、整数、布尔值、闭合对象和元素类型明确的数组。根对象以下最多嵌套 4 层对象或数组，每个对象最多 32 个字段，整份模式最多 64 个字段。禁止 `__proto__`、`constructor` 和 `prototype`。引用、联合、元组或开放对象可能无法转换为 DSH 支持的参数模式。

## BusinessTool.invoke

`await lookup.invoke(args, context)` 可直接调用宿主工具。它执行参数校验、授权、可选的权限复核、业务操作和输出校验，返回 **JSON 字符串**。调用方提供 `Context`，包含必填的 `principal`、`signal` 以及可选的 `checkAccess`。

```js
const json = await lookup.invoke({ id: 'A41' }, {
  principal: who,
  signal: new AbortController().signal
})
console.log(JSON.parse(json).status)
```

沿用首例的 `lookup` 和 `who`，结果为 `shipped`。直接调用不会产生 Agent 运行回执。传入 `{ id: 'B12' }` 时，示例的 `authorize` 会拒绝该订单，抛出 `DENIED`，不会执行查询。

## loadSkillSet

`loadSkillSet(root: string | URL, names: readonly string[]) → Promise<readonly Skill[]>` 在本机可信目录中按顺序读取 1–8 份已审核的 `<name>/SKILL.md`，返回冻结数组。名称采用 NFKC 规范形式，须与目录和文件头一致，不可重复。拒绝路径跳转、链接、非法名称和无效文件，整组失败抛出 `INVALID_INPUT`。不自动扫描目录，不执行脚本，不增加工具权限。

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadSkillSet } from '@yuhangwu97/dsh-app-sdk/runtime'

const skills = await loadSkillSet('./.dsh/skills', ['policy-review', 'review-plan'])
const reviewer = createAgent({ skills, model })
```

以上示例复用[企业项目中的技能](ecosystem.zh-CN.md)，`model` 由服务端配置。只加载单个文件可用 `loadSkill`，只列出候选头信息可用 `listSkills`。见[格式与安全边界](skills.md)。

## requiredTools

声明 `requiredTools: ['lookup_order']` 后，每次成功运行至少需要一条该名称的业务工具回执。仅允许引用同一配置中 `tools` 的名称。若模型直接返回一句话而跳过查询，`run` 会抛出 `MISSING_RECEIPT`。

回执只记录工具名。绑定具体订单仍需 `authorize`，确认写入仍需业务系统自己的事务记录。涉及写操作且结果未知时，按原请求号核对后再决定是否重试。

## agent.ready

`await agent.ready()` 返回 `Promise<Report>` 解析后的报告。宿主模式直接读取本地配置的业务工具清单。DSH 模式用本地脚本探测实际注册的工具和插件上下文。加载插件会执行插件代码，请先[审查并批准插件](community.zh-CN.md)。

同一实例的并发检查共享一个 Promise。成功报告会缓存，失败后可再次调用。独立的 DSH Agent 会复用已发起的 `ready()` 检查，配置了插件时会自动发起检查。无插件且未调用 `ready()` 时，DSH 直接启动，在转发首个模型请求前核对完整工具清单。宿主模式可直接运行。模型凭据、连通性和业务授权仍需分别确认。

## Report

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `profile` | `'sdk-minimal'` 或 `'host'` | DSH Harness 配置或进程内宿主运行时 |
| `tools` | `string[]` | DSH 探测到的工具名或宿主模式注册的业务工具名，已排序 |
| `plugins` | `string[]` | DSH 插件 ID，按配置顺序排列。宿主模式为空数组 |

## identity

`identity({ tenant, user })` 返回只读的 `Principal` 副本，仅保留 `tenant` 和 `user`。两者均需为非空白字符串，缺失时抛出 `DENIED`。这个函数检查身份结构，宿主仍需验证登录会话和租户归属。

## agent.run

`agent.run(input, who, signal?)` 返回 Promise。DSH 每次运行使用新的进程和临时目录。宿主模式在应用进程内为每轮建立独立的工具历史。跨轮保留信息可使用[会话记忆](memory.md)。

| 参数 | 要求 | 含义 |
| --- | --- | --- |
| `input` | 必填字符串 | 用户请求。拒绝空白内容和忽略前导空白后以 `/` 开头的输入 |
| `who` | 必填 `Principal` | 从当前已验证会话取得的租户和用户 |
| `signal` | 可选 `AbortSignal` | 默认使用未取消的信号。客户端断开时可取消。已在进行的 DSH 共享探测可能先完成 |

宿主模式下，取消或超时会停止等待模型和只读权限检查，返回 `ABORTED`。已启用公开文本的无工具运行会在发送文本前检查权限，并在返回前复核。权限回调应自行设置 I/O 超时。SDK 会等待已启动的业务工具结束，超时无法回滚已提交的业务操作。

**成功返回值**

| 字段 | 类型 | 如何解读 |
| --- | --- | --- |
| `text` | `string` | 最终回复。涉及写入时，另查业务记录 |
| `runtimeStatus` | `string` | 当前实现只在 `completed` 且回复非空时返回成功 |
| `receipts` | `string[]` | 宿主业务工具成功回执，按完成顺序记录 |
| `executedTools` | `string[]` | DSH 根据调用与结果事件关联工具名，可包含插件工具。宿主模式下与 `receipts` 相同 |
| `modelCalls` | `number` | 本轮实际模型请求次数，能力检查单独计算 |
| `usage` | `ModelUsage` 或 `null` | 所有请求的汇总用量，缺失时不能按零计费 |
| `trace` | `RunTrace` | 本次调用的追踪信息 |

## ModelUsage

`inputTokens` 含缓存读写，`outputTokens` 包含推理输出，`totalTokens` 为两者之和。`cacheReadTokens` 是输入用量的子集，任一次未报告缓存读取数时为 `null`。任一轮统计缺失、中断或数值不一致时，整个 `usage` 可为 `null`。详见[用量与追踪](model-usage.md)。

## RunTrace

`onTrace(trace)` 在成功、失败和取消时都可收到记录。字段包括 `traceId`、`spanId`、`role`、`status`、`durationMs`、`modelCalls`、`usage` 和 `operations`。单 Agent 的角色为 `agent`，状态为 `succeeded`、`failed` 或 `cancelled`。

每个操作记录 `kind`、可选工具名 `tool`、相对开始时间 `offsetMs`、持续时间 `durationMs` 和状态。SDK 不等待观察回调完成，回调错误也不会改变运行结果。需要强制留痕时请使用[业务审计](audit.md)。

## AppError

`AppError` 是 `DshError` 的别名（`AppError === DshError`）；每个错误还提供 `hint`、`docUrl`、`retryable`、`status` 及可选的 `requestId` 与 `cause`，完整错误码见 [错误处理](errors.zh-CN.md)。捕获异常后优先判断 `error instanceof DshError`（或 `AppError`）并读取 `error.code`。以下片段替换首例的 `agent.run` 和后续打印语句，演示将客户端取消传给 SDK。

```js
import { AppError } from '@yuhangwu97/dsh-app-sdk'

const controller = new AbortController()
// 在宿主的请求断开回调中调用 controller.abort()
try {
  const answer = await agent.run('查询 A41', who, controller.signal)
  console.log(answer.text)
} catch (error) {
  if (!(error instanceof AppError)) throw error
  console.error(error.code)
}
```

| 错误码 | 优先处理 |
| --- | --- |
| `INVALID_INPUT` / `INVALID_OUTPUT` | 核对配置、工具模式、请求参数及返回字节数 |
| `DENIED` | 检查会话、资源归属和授权回调，保持拒绝 |
| `NOT_CONFIGURED` / `MODEL_UNAVAILABLE` | 核对模型凭据、服务地址和上游可用性 |
| `MODEL_LIMIT` | 检查工具循环和调用次数预算 |
| `PLUGIN_CAPABILITY_MISSING` / `UNEXPECTED_TOOL` | 比较批准清单、插件版本、工具名和上下文标记 |
| `MISSING_RECEIPT` | 查明必调业务工具为何未返回成功回执 |
| `TOOL_FAILED` / `RUNTIME_FAILED` | 区分业务工具异常、子进程错误与未完成的回复 |
| `ABORTED` | 核对主动取消和超时，已发出的外部操作可能仍会完成 |
