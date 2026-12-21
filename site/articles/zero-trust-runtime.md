把 `DEEPSEEK_API_KEY` 和数据库连接串直接放进 Agent 进程环境变量，看起来省事，却让每一次工具调用、每一段第三方插件代码和每一条意外日志都站在密钥旁边。DSH App SDK 把宿主进程和 DeepSeek Harness（DSH）拆成两个零信任边界：敏感凭据和业务权限永远留在宿主，子进程只拿到一次性的本地回环令牌。

## 为什么环境继承和进程内执行会漏出密钥

传统 Agent 框架常把模型 SDK、工具函数和扩展模块跑在同一个 Node.js 进程里，直接读取 `process.env`。一旦进入企业环境，这种做法同时放大了三类风险：

1. **隐式环境泄漏：** 第三方插件初始化或子进程默认继承整个 `process.env`，模型 API Key、数据库密码和内网服务令牌会暴露给不受信任的代码。
2. **内置工具越权：** 通用 Harness 自带 shell 和文件读写能力，提示词注入或配置漂移可能让模型直接读 `/proc/self/environ`、工作目录或临时文件。
3. **工具清单漂移：** 插件依赖升级或配置变更后，运行时注册的工具可能多出未审批的能力，或者静默覆盖原有业务工具。

SDK 的应对方式不是靠提示词约束模型，而是在 [`src/runtime/runner.ts`](../../src/runtime/runner.ts) 中建立物理进程边界，用按次创建的 `127.0.0.1` 回环桥接代理所有模型请求与工具回调：

```text
+-----------------------------------------------------------------------+
| Trusted Host Process (Node.js)                                        |
|  - Real model API keys, DB pools, user sessions, authorize()          |
|  - Ephemeral 127.0.0.1:<port> HTTP bridge (AbortSignal-bound)         |
|    ├─ POST /v1/messages (or /v1/chat/completions)                     |
|    │    Bearer/x-api-key = modelToken -> checkAccess ->               |
|    │    checkToolInventory -> inject real apiKey -> upstream SSE      |
|    └─ POST /invoke                                                    |
|         Bearer = token -> checkAccess -> tool.invoke() -> checkAccess |
+----------------------------▲-----------------------▲------------------+
                             | (APP_MODEL_TOKEN)     | (APP_TOKEN)
+----------------------------|-----------------------|------------------+
| Isolated DSH Child Process (cwd/HOME/TMPDIR = mkdtemp dsh-app-*)      |
|  - Sanitized env only (no real keys, no host process.env)             |
|  - 0600 service.patch.yml: disables persistent-bash / persistent-pwsh |
|    / tool-fs / tool-working-directory                                 |
|  - Injects src/runtime/dsh-adapter/bridge.js (schema metadata + /invoke proxy)    |
+-----------------------------------------------------------------------+
```

## 临时工作目录、禁用内置工具与双令牌回环桥

每次调用 `runOnce()` 时，宿主都会先通过 `mkdtemp(join(tmpdir(), 'dsh-app-'))` 创建独占临时目录，并将其同时设为子进程的 `cwd`、`processCwd`、`dshHome`、`HOME` 和 `TMPDIR`。运行结束后，无论成功还是异常，`finally` 块都会关闭监听、强制断开全部连接、终止子进程并递归删除临时目录。

子进程的环境变量采用白名单构造，不继承宿主的其他变量：只传入 `HOME`、`PATH`、`TMPDIR`、清空的 `DSH_PRIMARY_RUNTIME`、只读临时卷所需的 `NARB_DISABLE_NATIVE_CACHE`（仅在宿主显式设为 `1` 时透传），以及回环地址 `APP_BRIDGE` / `DEEPSEEK_BASE_URL` 和两枚由 `randomUUID()` 生成的独立一次性令牌：

| 凭据 / 路由 | 用途 | 校验方式 | 请求体上限与失败行为 |
| --- | --- | --- | --- |
| `APP_MODEL_TOKEN` / `DEEPSEEK_API_KEY` | 子进程访问宿主模型代理（`/v1/messages` 或 `/v1/chat/completions`） | `x-api-key` 或 `Authorization: Bearer` 精确匹配 | 最大 `4,000,000` 字节；校验 `payload.model === target.name`（不符抛 `DENIED`）、拦截重定向（`redirect: 'error'`）并计数 `maxModelCalls`（超限抛 `MODEL_LIMIT`） |
| `APP_TOKEN` | [`bridge.js`](../../src/runtime/dsh-adapter/bridge.js) 回调宿主 `POST /invoke` | `Authorization: Bearer` 精确匹配且非探测模式 | 最大 `64,000` 字节；未知工具抛 `DENIED`，任何回调异常立即触发 `done.abort()` 阻止同轮其余工具继续派发 |

真正的上游 `model.apiKey` 仅在宿主发起 `fetch(target.url)` 时才写入请求头；子进程看到的只是随机 UUID。如果上游不可达或返回非 200，宿主会取消响应流并统一映射为 `MODEL_UNAVAILABLE`，不向调用方泄漏上游鉴权细节。接入 OpenAI 兼容模型时，[`src/runtime/model.ts`](../../src/runtime/model.ts) 的 `openAiAdapter()` 还会固定写入 `retryPolicy: { mode: 'normal', maxRetries: 0 }` 与 `compat: { supportsStore: false }`，防止子进程暗中重试绕过 `maxModelCalls` 计数，也避免上游默认留存对话内容；非回环地址强制要求 `https:` 和服务端 API Key。

在启动子进程前，`patchFile()` 会以 `0600` 权限写入 `service.patch.yml`，无条件禁用 DSH 的四个内置高危服务：

- `persistent-bash`
- `persistent-pwsh`
- `tool-fs`
- `tool-working-directory`

业务工具的实现代码同样不进入子进程。宿主只把工具的 `name`、`description` 和编译后的 `parameters` 放进补丁配置，注入 34 行的 [`src/runtime/dsh-adapter/bridge.js`](../../src/runtime/dsh-adapter/bridge.js)。该模块在子进程内注册同名代理工具，执行时只做一件事：携带 `APP_TOKEN` 向 `APP_BRIDGE + '/invoke'` 发起 `POST`（禁止重定向，绑定执行中止信号）。所有鉴权逻辑、数据库连接与业务副作用始终留在宿主进程内。

对于按包声明的 DSH 插件，`patchFile()` 还会对比 `realpath(actual)` 与 `realpath(name)`：若 DSH 安装目录内恰好存在同名包，绝不静默加载旧副本，而是回退到经绝对路径解析的自插入入口，失败则抛 `PLUGIN_CAPABILITY_MISSING`。

## 模型请求前的工具清单防注入

禁用内置服务还不够，宿主必须在模型真正看到工具列表之前验证实际生效的能力集合。[`src/runtime/runner.ts`](../../src/runtime/runner.ts) 的 `checkToolInventory()` 会在宿主代理转发每一次模型请求之前执行：

1. 从请求体的 `payload.tools` 提取所有待暴露的工具名（兼容 Anthropic `tool.name` 与 OpenAI `tool.function.name`）。
2. 检查每个名称是否都在宿主白名单 `allowedTools`（业务工具 + 已审批插件声明的工具）内，且无重复定义；任何多出或重名的工具都会立刻抛出 `UNEXPECTED_TOOL`，请求不会发往模型。
3. 当 `requireAll` 为真（无插件的受控首轮请求）时，还要求白名单中的工具全部到齐，缺失即抛 `PLUGIN_CAPABILITY_MISSING`。

[`src/runtime/agent.ts`](../../src/runtime/agent.ts) 把这一检查和启动探测结合在一起：

- **预探测（`ready()` / `probeRuntime()`）：** [`src/runtime/probe.ts`](../../src/runtime/probe.ts) 启动一次使用本地脚本模型的探测运行（`probe = true`，此时 `/invoke` 一律返回 HTTP 403），读取首轮模型请求中的工具清单和上下文，核验插件声明的 `tools` 与 `contextIncludes` 标记。
- **单次请求前置防护：** `scopedAgent` 在运行前会深拷贝工具与插件配置（`snapshotAgent`），拒绝以 `/` 开头的斜杠命令输入（抛 `INVALID_INPUT`），将 Agent Skills 限制在最多 8 个且显式声明其不授予额外权限。
- **执行回执与脱敏轨迹：** 运行结束后，如果配置了 `requiredTools`，宿主核对的是自己在 `/invoke` 成功后记录的 `receipts`，而不是模型输出文本；未真正执行目标工具时抛 `MISSING_RECEIPT`。返回的 `executedTools` 仅按 `toolCallId` 关联并公开工具名，绝不暴露参数、提示词或原始返回值。

### 常见拦截错误码速查

所有运行时边界失败都会折叠为 [`src/contracts/errors.ts`](../../src/contracts/errors.ts) 中的固定 `AppError` 错误码：

| 错误码 | 触发位置 | 排查重点 |
| --- | --- | --- |
| `UNEXPECTED_TOOL` | `checkToolInventory()` / `inspect()` | 子进程向模型暴露了未批准或重复的工具名；检查插件升级与补丁叠加 |
| `PLUGIN_CAPABILITY_MISSING` | `patchFile()` / `checkToolInventory()` | 预期工具缺失、插件入口不可读、或包名与 DSH 内置副本发生 `realpath` 冲突 |
| `MODEL_LIMIT` | `runner.ts` 模型代理 | 单次运行的模型轮次超过 `maxModelCalls`（默认 `8`） |
| `MISSING_RECEIPT` | `agent.ts` 运行收尾 | 模型完成了回复，但 `requiredTools` 中至少一个工具未在宿主 `/invoke` 成功执行 |
| `INVALID_INPUT` / `INVALID_OUTPUT` | `tool.ts` / `agent.ts` | 斜杠前缀输入、嵌套深度超 4 层、开放对象、禁用键或工具返回超过 `64,000` 字节 |

## 有界嵌套 Schema 与严格出入参边界

子进程发回 `/invoke` 的参数来自模型生成，必须视为不可信输入。[`src/runtime/tool.ts`](../../src/runtime/tool.ts) 在定义工具时即通过 `z.toJSONSchema(spec.input, { io: 'input' })` 把 Zod Schema 编译为有界 JSON Schema 子集，并在调用期再次在宿主执行完整校验：

- **类型与结构上限：** 只允许标量（`string`、`integer`、`number`、`boolean`，拒绝 `NaN`/`Infinity`/`-0`）、闭合对象（必须 `additionalProperties: false`，不允许开放对象）和带明确 `items` 的数组；嵌套深度上限 `MAX_SCHEMA_DEPTH = 4`，单对象最多 `MAX_OBJECT_KEYS = 32` 个字段，整棵参数树总键数不超过 `MAX_TOTAL_KEYS = 64`。
- **禁用危险键与复杂组合器：** 拒绝 `__proto__`、`constructor`、`prototype` 防止原型污染；拒绝 `$ref`、`anyOf`、`oneOf`、`allOf`、`not`、`prefixItems`、`patternProperties`、`propertyNames` 及循环引用，避免模型接口或子进程解析器产生歧义。
- **宿主双侧校验：** 调用 `invoke()` 时，先递归执行 `assertStrictKeysInMap()` 与 `spec.input.strict().safeParse(args)`（失败抛 `INVALID_INPUT`），再冻结主体身份调用 `spec.authorize(principal, data)`（必须严格返回 `true`，否则 `DENIED`）和 `context.checkAccess?.()`；执行后用 `spec.output.safeParse()` 校验返回值，并将 JSON 序列化后的输出硬性限制在 `64,000` 字节以内（超限抛 `INVALID_OUTPUT`）。

```ts
import { z } from 'zod'
import { tool } from '@yuhangwu97/dsh-app-sdk'

export const refundOrder = tool({
  name: 'refund_order',
  description: 'Issue a bounded refund for a verified order line item.',
  input: z.strictObject({
    orderId: z.string().regex(/^ORD-[0-9]{6}$/),
    items: z.array(z.strictObject({ sku: z.string().min(1), qty: z.int().positive() })).max(10),
  }),
  output: z.strictObject({ receiptId: z.string(), cents: z.int().nonnegative() }),
  authorize: (principal, data) => orders.canRefund(principal, data.orderId),
  execute: (data, ctx) => orders.refund(ctx.principal, data, ctx.signal),
})
```

## 隔离收益与冷启动开销的真实权衡

每次运行独立起停 DSH 子进程、写入补丁文件和清理临时目录，确实会带来可观的固定延迟。根据[负载与恢复实测](../../docs/production-checks.md)（Node.js 24.22.3、Apple silicon、本地脚本模型、8 租户 4 客户端、每租户并发上限 2）的同机实测数据：

| 路径 | 吞吐（成功请求/秒） | P50 / P95 / P99（毫秒） | 主要开销来源 |
| --- | ---: | ---: | --- |
| 纯进程内内存检索 | 7,707.38 | 8 / 16 / 23 | 仅宿主内存计算与鉴权 |
| 脚本模型问答（完整 DSH 子进程） | 5.37 | 597 / 1,707 / 2,283 | 临时目录、子进程启动与初始化、回环桥接与回收 |

这组对比直接决定了架构选型：

1. **适合 Agent 推理路径：** 当上游 LLM 流式响应本身需要 1.5–8 秒时，数百毫秒的进程级凭据隔离开销是可接受的安全换取。
2. **不适合毫秒级纯查询：** 只需要检索知识库或查单据的接口应直接走 `gateway.search()` 或普通业务 API，不要为确定性查询拉起 DSH 子进程。
3. **认清回环桥接的边界：** 如 [`SECURITY.md`](../../SECURITY.md) 与[双租户隔离验收](../../docs/isolation-check.md)所述，回环桥接隔离的是**宿主凭据与宿主工具逻辑**，不是操作系统级沙箱。通过 `--trust` 加载的第三方 JS 插件仍在子进程内运行，具备该子进程对应 OS 用户的全部文件系统与网络访问权限。运行第三方插件时，必须把不同租户放进独立 Linux 容器（独立 PID/网络/挂载命名空间、只读根文件系统、非特权 UID、丢弃 Capabilities、`no-new-privileges`）；同一容器内互不信任的插件之间也没有沙箱隔离。

## 生产上线安全检查清单

| 检查项 | 推荐配置 | 验证入口 |
| --- | --- | --- |
| 密钥与数据库连接 | 仅保留在宿主进程与受管密钥库，不写入 `plugins.json` 或容器公开环境 | [`SECURITY.md`](../../SECURITY.md) |
| 业务工具边界 | 所有嵌套对象均使用 `z.strictObject()`，在 `authorize` 内校验资源归属与操作范围 | [`src/runtime/tool.ts`](../../src/runtime/tool.ts) |
| 模型调用预算 | 显式设置 `maxModelCalls`、`maxTokens` 与 `timeoutMs`，并在模型商侧加设硬消费上限 | [`src/runtime/agent.ts`](../../src/runtime/agent.ts) |
| 第三方插件隔离 | 生产默认关闭插件；必须启用时按租户拆分只读根容器并限制出口网络 | [`docs/isolation-check.md`](../../docs/isolation-check.md) |
| 架构与生产门禁 | 发布前运行分层检查、隔离验收及六项生产验收，保留提交号与 JSON 报告 | [`docs/architecture.md`](../../docs/architecture.md)、[`docs/production.md`](../../docs/production.md) |
