# 使用 DSH App SDK 的项目 Agent 指南

[English](agent-guide.md)

把本文件复制到项目中作为 `AGENTS.md`（或把规则合并到现有 Agent 指令中），让编码 Agent 写出符合 SDK 实际 API 与安全边界的代码。更短的机器可读入口是 [`llms.txt`](../llms.txt) 与 [`dsh-app-sdk` 技能](../skills/dsh-app-sdk/SKILL.md)。

## 版本约定

- 包：`@yuhangwu97/dsh-app-sdk`（核心）、`@yuhangwu97/dsh-app-studio`（Studio）、`@yuhangwu97/dsh-app-plugin-kit`（plugin-kit）与 `@yuhangwu97/dsh-app-client`（浏览器客户端），均为 `0.12.0`。核心已发布到 npm，其余三个在首次 npm 发布完成前暂以 [GitHub Release 归档](distribution.md)提供。核心/宿主/无 DSH 使用支持 Node.js **22+**；DSH 支持的运行时（`scripted`/DeepSeek/OpenAI 模型、DSH 插件）需要 **Node.js `^24.22.3 || >=26.13.1`**（DSH 0.3 引擎范围，Node 25 不支持）并推荐使用。ESM。CLI：`dsh-app`（核心）、`dsh-plugin`（plugin-kit）。在 DSH 0.3 引擎范围之外的 Node 版本（Node 22、Node 24 低于 24.22.3、Node 25）上，npm 会以 `EBADENGINE` 跳过可选 DSH 包；`dsh-app doctor` 在缺少可选 DSH 时仍可运行（`dshInstalled: false`、`client`/`runtime` 为 null、`profile: 'host'`），并报告 `nodeMinimum`（`>=22`）、`dshNodeMinimum`（`^24.22.3 || >=26.13.1`）、`nodeSupportsDsh` 与 `warnings`。可选 `@deepseek-ai/*` DSH 包固定为 `0.3.0-rc.4`（本次升级时 npm `latest`/`next` 均为该版本）；官方示例插件 `@deepseek-ai/dsh-tool-todo` 与 `@deepseek-ai/dsh-time-context` 使用同一版本（`main`）。**版本说明：** npm 上已发布的 `0.12.0`（以及 `v0.12.0` Release 归档）把这些可选 DSH 依赖和 `examples/dsh-plugins.json` 中的官方预设固定为 `0.2.2-rc.5`，其 DSH 运行时需要 Node.js `>=24.9.0`（`dsh-app doctor` 报告 `dshNodeMinimum: '>=24.9.0'`）。DSH `0.3.0-rc.4` 与 `^24.22.3 || >=26.13.1` 描述的是 `main`（未发布），将随下个版本发布；Node.js 24.24+ 同时满足两者。
- **`0.12.0`** 新增 `createAgent({ instructions })`、`model: 'deepseek'` / `'deepseek-<name>'` 简写、`agent.run` 的可选 `who`、`agent.stream()` / `agent.generate()`、返回 `DshApp` 并支持位置参数 `app.generate(session, input, { output })` 的异步统一 `createApp`、`dsh.extensions.json` 与 `dsh-app add skill|mcp|plugin`、`dsh-app migrate`、统一 `DshError`（[错误处理](errors.zh-CN.md)）、cassette 测试工具与 `dsh-app test`（[测试](testing.zh-CN.md)）、拆分到 `@yuhangwu97/dsh-app-studio` 的 Studio、合并到 `src/runtime/dsh-adapter/**` 的 `@deepseek-ai/*` 导入，以及 18 个运行时导出的根入口（其余在子路径上；见[迁移 0.12 → 1.0](migration-0.12-to-1.0.md)）。
- **`0.11.0` 及更早版本** 暴露更大的 0.12 前根入口（171 个运行时值），且使用对象 `model` 和必填的 `who`；维护固定于 `< 0.12.0` 的项目时，请编写对应版本的代码并查阅迁移指南。不要声称这些项目支持 `0.12.0` 功能。
- **`@yuhangwu97/dsh-app-plugin-kit` `0.12.0`** 是插件作者/CI 包：`dsh-plugin test`（清单或已安装 profile 校验）、`report`（JSON/Markdown）、`badge`（SVG）、`matrix`（跨 DSH × SDK 版本的自包含 HTML），以及编程辅助函数；核心 `/tooling` 导出同一校验/报告引擎。`dsh-plugin` 校验运行 DSH 支持的运行时，需要 Node.js `^24.22.3 || >=26.13.1`；见 [plugin-kit](plugin-kit.zh-CN.md)。
- **`@yuhangwu97/dsh-app-studio` `0.12.0`** 是独立 Studio 包：管理控制台、连接器设计、模型网关/账本、队列/定时任务/Webhook，以及企业/生产验收器。控制台与企业 API 已从 `@yuhangwu97/dsh-app-sdk/tooling` 迁到 `@yuhangwu97/dsh-app-studio`；核心 `/tooling` 保留插件目录/搜索/安装/调用、试点、调试器与 `add`/`migrate`/`test` 辅助函数。见 [Studio 包](studio-package.zh-CN.md)。

## 选择入口

| 需要 | 使用 | 导入 |
| --- | --- | --- |
| 一个 Agent、宿主业务工具、一次运行 | `createAgent`、`tool`、`z` | `@yuhangwu97/dsh-app-sdk` |
| 组合应用：知识、记忆、工具、审批、结构化输出、HTTP 处理器 | `await createApp(...)`（异步，返回 `DshApp`） | 根入口（或应用侧重导入用 `/app`） |
| 浏览器调用组合应用 | `createClient`、`createReactChat` / `createVueChat`（`DshChat`） | `@yuhangwu97/dsh-app-sdk/client` |
| 需要宿主认证的多租户服务端 | `createTenantGateway` + `createHttpHandler` | `@yuhangwu97/dsh-app-sdk/gateway`（不在根入口） |
| 一起加载已审查的 Skill、DSH 插件、清单与 MCP 工具 | `loadExtensions`（或 `extensions: './dsh.extensions.json'`） | 根入口（或 `/app`） |
| 工作流、持久化运行与团队 | `workflow()`、`workflow({ durable })`（持久化运行、审批关卡、显式重试/回执核对）、`createAgentTeam`、`memoryCheckpointStore` | 根入口（或 `/orchestration`） |
| DAG、底层持久化构建器、审批检查点 | `dag`、`durableWorkflow`、`approvalCheckpoint` | `@yuhangwu97/dsh-app-sdk/orchestration`（不在根入口；`durableWorkflow` 与 `dag` 是底层/高级接口——优先使用 `workflow({ durable })` 或 `workflow()`） |
| 知识检索与带引用回答 | `markdownKnowledge`、`textKnowledge`、`askKnowledge` | 根入口（或 `/knowledge`） |
| 插件加载器 | `loadPlugins`、`loadApprovedPlugins` | `@yuhangwu97/dsh-app-sdk/runtime`（不在根入口） |
| 能力层：原生 web、通知、工具型 DSH 插件接入 | `createCapabilityRuntime`、`nativeWebProvider`、`dshPluginProvider`、`webTools`、`notifyChannel`；`dsh.capabilities.json` 策略；`dsh-app capabilities` CLI | `@yuhangwu97/dsh-app-sdk/capabilities`（不在根入口） |
| 离线测试 | `scripted`、`cassetteModel`、`expectToolCall` | `@yuhangwu97/dsh-app-sdk/testing` |
| 类型化错误 | `DshError`（`AppError` 别名） | 根入口（见[错误处理](errors.zh-CN.md)） |
| CLI、插件市场、试点与调试器辅助 | `dsh-app`、插件安装/搜索、`startAppDebugger` | `@yuhangwu97/dsh-app-sdk/tooling`（不在根入口） |
| Studio 控制台、连接器设计、模型网关/账本、队列/定时任务/Webhook、企业/生产验收器 | `createEnterpriseConsole`、`createConsoleHandler`、`createModelGateway`、`verifyEnterprise`、`verifyProduction` 等 | `@yuhangwu97/dsh-app-studio`（独立包） |
| 插件作者/CI 校验与兼容性报告 | `dsh-plugin test`、`dsh-plugin report`、`dsh-plugin badge`、`dsh-plugin matrix`；核心 `/tooling` 上的辅助函数 | `@yuhangwu97/dsh-app-plugin-kit`（独立包 / `npx dsh-plugin`） |
| 持久化工作流构建器类型 | `DurableWorkflowBuilder`、`DurableConfig`、`DurableRunResult`、`DurableStepOptions`、`DurableApprovalReview`、`DurableParallelOptions`、`DurableBranchOptions` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| PostgreSQL 知识与检查点 | `postgresKnowledge`、`postgresCheckpointStore` | `/postgres`（不在根入口） |

根入口只暴露 18 个运行时值：`AppError`、`askKnowledge`、`createAgent`、`createAgentTeam`、`createApp`、`createMemory`、`DshError`、`identity`、`loadDshPlugin`、`loadExtensions`、`loadSkill`、`markdownKnowledge`、`mcpTool`、`memoryCheckpointStore`、`textKnowledge`、`tool`、`workflow`、`z`（外加精选类型）。`AppError` 是 `DshError` 的别名。0.12 根入口导出的其他内容移到核心子路径，控制台/企业符号移到 `@yuhangwu97/dsh-app-studio`。`package.json` 有 61 个 `exports` 条目：根入口 + 15 个子路径（含 `/capabilities`）+ `./package.json` + 44 个显式的 `./internal/<path>.js` Studio 桥接条目（不是公开 API；没有 `./internal/*` 通配符）。[迁移指南](migration-0.12-to-1.0.md)列出每个符号，`dsh-app migrate [dir] [--write] [--await]` 会把 0.12 根导入与 Studio 符号的核心 `/tooling` 导入改写到 `@yuhangwu97/dsh-app-studio`（拆分混合导入；核心 `/tooling` 符号保持不变）。`@yuhangwu97/dsh-app-sdk/internal/*.js` 是 Studio 的兄弟包桥接，不是公开 API。

## 生成代码的规则

1. **为每个工具授权。** `tool({ name, description, input, output, authorize, execute })` 要求 `authorize(principal, args)` 返回 `true`。检查租户、用户、资源与参数值；绝不要从模型输出推导权限。
2. **凭据保留在服务端。** 模型密钥、数据库连接池与业务凭据留在宿主代码中。浏览器只使用短期业务 Bearer 会话。绝不要把密钥放进提示词、工具描述、日志或错误。
3. **绝不自动重试写入。** 对非幂等操作，在工具上使用 `approval` 并配置 `createApp({ approvals: { name, version, store } })`，然后用 `readReceipt` / `app.resume(..., { decision: 'reconcile' })` 核对不确定结果。结果未知时不要重发请求。
4. **用 `requiredTools` 要求回执。** 必需工具必须出现在 `result.receipts` 中；跳过它会导致 `MISSING_RECEIPT`。
5. **不要绕过引用校验。** `askKnowledge` 与启用知识的 `createApp` 会重新校验段落；处理 `INSUFFICIENT_EVIDENCE`，不要回退到无依据的回答。
6. **不要用 `createAgent` 搭建多租户服务。** 它是单 Agent、宿主可信的 Layer 1 API。请使用带有 `authenticate`、配额与审计的 `createTenantGateway` 或 `createApp`。
7. **18 个符号根入口之外的内容使用子路径，控制台/企业 API 使用 Studio 包。** 在 `0.12.0+` 中根入口不导出 tooling、PostgreSQL、gateway、connector、governance、orchestration 额外内容或运行时加载器；请从 `/tooling`、`/postgres`、`/gateway`、`/connectors`、`/governance`、`/orchestration`、`/runtime`、`/knowledge`、`/contracts`、`/app` 或 `/capabilities` 导入。控制台/企业 API（`createEnterpriseConsole`、`createConsoleHandler`、`createModelGateway`、`verifyEnterprise`、`verifyProduction`、`studioMetrics` 等）来自 `@yuhangwu97/dsh-app-studio`，不是核心 `/tooling`。应用代码绝不要导入 `@yuhangwu97/dsh-app-sdk/internal/<path>.js`（44 个白名单 Studio 桥接条目，不是公开 API）。升级现有 0.12 代码时运行 `dsh-app migrate [dir] [--write] [--await]` 并审查输出。
8. **在审查之前把插件、Skill 与 MCP 服务器视为不可信。** `dsh-app add plugin` 用 `--dry-run` 预览，并需要 `--trust` 才会安装并执行代码；`--trust --config <file>`（或 `--config=<file>`）还会把固定版本的插件登记到扩展配置的 `plugins[]` 中（遇到重复 ID/来源/工具或无效配置时失败关闭；配置写入失败时插件仍保留在 `plugins.json` 中并报告 `INVALID_INPUT`）；`dsh-app add skill` 与 `dsh-app add mcp` 校验单个条目，并仅在探测后写入 `dsh.extensions.json`（`add mcp` 在写入前拒绝跨服务器的本地工具名冲突与无效现有配置）。第三方代码与 MCP 服务器以工作进程的 OS 权限运行。请固定精确版本，避免在请求处理函数中安装，并隔离不受信任的扩展。
9. **等待 `createApp` 并使用位置参数 `generate`。** `createApp` 是异步的，返回一个 `DshApp`；请调用 `await createApp(...)`。结构化输出为 `app.generate(session, input, { output, ... })`（0.12 的对象形式已移除）。单操作应用上的 `generate`、`stream`、`streamText`、`approvalStatus` 与 `resume` 会抛出 `NOT_CONFIGURED`。
10. **用 `DshError` 表示失败。** `DshError`（根入口；`AppError` 是别名）带有稳定的 `code`、可操作的 `hint`、`docUrl`、`retryable` 标记与 HTTP `status`（外加可选 `requestId`）；按 `code`/`retryable` 分支。绝不转发上游原始消息、数据库或校验消息、提示词或 PII。见[错误处理](errors.zh-CN.md)与 `src/contracts/errors.ts`。
11. **离线测试。** 用 `scripted` 处理固定步骤；用 `cassetteModel` 录制/回放模型步骤（从 `'deepseek'`、OpenAI 兼容模型或宿主模型/步骤录制一次，然后无密钥回放；仅宿主模式 Agent，不使用 DSH 插件）；用 `expectToolCall(name)` 断言回执；用 `dsh-app test` 运行 `**/*.agent.test.{mjs,js,ts}`。见[测试](testing.zh-CN.md)。
12. **Studio 命令需要 Studio。** `dsh-app console`、`verify --enterprise`、`verify --production`、`diagnose knowledge|knowledge-access` 与 `init enterprise` 会动态加载 `@yuhangwu97/dsh-app-studio`；缺少时以 `NOT_CONFIGURED` 失败：`<command> requires @yuhangwu97/dsh-app-studio. Install the Studio package: npm install @yuhangwu97/dsh-app-studio`。请与核心 SDK 一起安装匹配版本（`0.12.0` 使用 `npm install --save-exact https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`）。核心 npm 包不包含 `docs/`、`apps/` 或大多数示例；文档链接指向 GitHub。见 [Studio 包](studio-package.zh-CN.md)。

## 标准示例

### `createAgent`（0.12.0）

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  instructions: 'Answer from order data only.',
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: 'deepseek', // or 'deepseek-<name>'; needs DEEPSEEK_API_KEY on the server
})

const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
console.log(result.text, result.receipts)

for await (const event of agent.stream('Has order A41 shipped?', { who: { tenant: 'shop', user: 'lin' } })) {
  if (event.type === 'run.error') break
}

const typed = await agent.generate('Summarize order A41', {
  output: z.object({ shipped: z.boolean() }),
  who: { tenant: 'shop', user: 'lin' },
})
console.log(typed.data.shipped)
```

- `run(input, who?, signal?)`：`who` 默认为 `{ tenant: 'local', user: 'local' }`；真实服务请传入已校验的 `Principal`。
- `stream(input, { who?, signal? })` 产生 `run.start`、运行时事件（例如 `text.delta`）、`usage`、`run.finish`，或带错误码的 `run.error`。
- `generate(input, { output, who?, signal? })` 返回 `{ ...result, data }`；模型输出无效时抛出 `INVALID_OUTPUT`，不会重试。

### `createAgent`（0.11.0 及更早版本）

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && who.user === 'lin' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Order A41 shipped.') },
})
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
```

在 `0.11.0` 及更早版本中，使用 `{ apiKey: process.env.DEEPSEEK_API_KEY }`（外加可选 `name`）连接真实 DeepSeek 模型。`scripted()` 保持测试离线。

### 扩展配置（0.12.0）

```sh
dsh-app add skill ./skills/refunds --config dsh.extensions.json
dsh-app add mcp https://mcp.example.internal/mcp --id orders --tools lookup_order
```

```js
import { createAgent, loadExtensions } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({
  extensions: './dsh.extensions.json', // skills, plugins, manifests and mcp entries
  instructions: 'Answer from order data only.',
  model: 'deepseek',
})
const extensions = await loadExtensions('./dsh.extensions.json')
```

`dsh.extensions.json` 允许 `version: 1`、`skills`、`plugins`、`manifests` 与 `mcp`；相对路径（包括 MCP 服务器的 `cwd`）按配置文件目录解析，未知键会失败关闭。编程式 `tools` 无法用 JSON 表达：请在代码中通过 `ExtensionOptions` 传入。MCP 工具默认租户为 `local`；生产宿主应通过编程式 `mcpTool` 授予自定义策略。`createApp` 组合配置也接受 `extensions`（在校验前合并 tools/skills/plugins，处理重复/必需/审批校验）。`createAgent({ extensions })` 加载或合并失败会在下次调用时重试而不是缓存；成功状态在 Agent 生命周期内缓存。相对 MCP `cwd` 按配置文件目录解析（编程式条目保留其 `cwd`）；MCP 连接与工具调用遵守 `AbortSignal`（被取消的操作以 `ABORTED` 失败）；MCP SDK 仅在使用 MCP 扩展时惰性加载。

### 需要审批的写入

```js
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

// Host functions: check resource access, submit idempotently, and read the
// authoritative receipt without performing a write.
const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision.',
  input: z.object({ id: z.string(), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, args) => canAccessOrder(who, args),
  approval: {
    // Optional; default true. false executes directly with deterministic keys.
    required: ({ revision }) => revision > 1,
    // Exactly one of `summary` (canonical) or `message` (alias).
    summary: ({ id, revision }) => `Refund order ${id} at revision ${revision}`,
    reviewer: (who, args, review) => canReview(who, args, review.owner),
  },
  execute: submitRefund,
  readReceipt: readRefundReceipt, // or approval.reconcile / top-level reconcile (exactly one)
})

const app = await createApp({ tenant: 'shop', authenticate, model, tools: [refund], approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() } })
```

申请人与审批人必须是不同用户。写入结果不确定时，调用 `app.resume(reviewerSession, runId, { decision: 'reconcile' })`，不要重新提交。`approval.required` 默认 `true`；返回 `false` 的谓词会直接执行写入（不写持久化记录、不挂起；确定性的 `idempotencyKey`/`runId` 由租户、审批名称或工具名、工具与规范化参数派生；输出经校验 ≤64 KiB，并在 `requiredTools` 中计为已完成回执）。没有审批作用域时，`required: false` 仍会在授权/访问检查与输出校验后直接执行，而 `required: true` 以 `NOT_CONFIGURED`（`approval`）失败。请给出且仅给出一个回执读取函数（`readReceipt`、`approval.reconcile` 或顶层 `reconcile`）与一个 `summary`/`message`。带 `plan` 的自定义规划路由还必须声明 `planRoute`；缺少 `planRoute` 的 `plan` 会抛出 `INVALID_INPUT`。

### 社区插件（0.12.0）

```sh
dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # resolve and preview; executes nothing
dsh-app add plugin dsh-calc-tool@0.1.0 --trust     # after reviewing source and dependencies
```

`dsh-app add plugin` / `add skill` / `add mcp` 在 `0.12.0` CLI 中可用：运行 `npx --no-install dsh-app add ...`（源码检出中用 `node dist/cli.js add ...`）。`add skill` 与 `add mcp` 更新 `dsh.extensions.json`；`add plugin` 预览或安装固定插件，`add plugin --trust --config <file>` 会把插件登记到 `dsh.extensions.json`。然后用 `createAgent({ extensions: './dsh.extensions.json' })`、`createApp({ extensions: './dsh.extensions.json' })` 或 `loadExtensions('./dsh.extensions.json')` 加载扩展配置，或从 `@yuhangwu97/dsh-app-sdk/runtime` 用 `loadPlugins('./plugins.json')`（或带允许清单的 `loadApprovedPlugins`）加载项目清单并把 `plugins` 传给 `createAgent`。在 `0.11.0` 中，使用 `dsh-app plugins install <selector> --trust`。完整指南：[社区插件](community.zh-CN.md)、[DSH 插件](dsh.md#中文说明)、[扩展](app-extensions.md)、[迁移 0.12 → 1.0](migration-0.12-to-1.0.md)。

### 错误

```js
import { DshError } from '@yuhangwu97/dsh-app-sdk'

try {
  await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
} catch (error) {
  if (!(error instanceof DshError)) throw error
  console.error(error.code, error.retryable, error.status, error.hint)
}
```

`DshError` 暴露 `code`、`detail`、`hint`、`docUrl`、`retryable`、`status` 与可选 `requestId`；`AppError` 是同一个类。错误码覆盖 20 个 SDK 失败以及仅 HTTP 的错误码（`UNAUTHORIZED`、`NOT_FOUND`、`METHOD_NOT_ALLOWED`、`BODY_TOO_LARGE`、`UNSUPPORTED_MEDIA_TYPE`、`TIMEOUT`）。见[错误处理](errors.zh-CN.md)。

### 测试

- 用 `@yuhangwu97/dsh-app-sdk/testing` 的 `scripted(...)` 处理固定的确定性步骤；示例使用相同模式。
- 用 `/testing` 的 `cassetteModel(file, options)` 默认回放已录制的 cassette；用 `{ mode: 'record', upstream }` 或 `recordModel(file, upstream)` 录制一次，其中 `upstream` 可为 `'deepseek'` / `'deepseek-<name>'`（读取 `DEEPSEEK_API_KEY`）、OpenAI 兼容的 `{ protocol: 'openai', baseURL, name, apiKey? }` 模型，或宿主模型/步骤，然后用 `cassetteModel(file)` 或 `replayModel(file)` 离线、无密钥回放。Cassette 是宿主模型（`protocol: 'host'`）：仅宿主模式 Agent，不使用 DSH 插件；只保存模型输出（`{ version: 1, steps: [...] }`，1–10,000 步，最大 1 MiB），回放按顺序匹配、不重查提示词或工具，因此请用 `expectToolCall('tool_name')(result)` 断言回执（缺少时抛 `MISSING_RECEIPT`）。录制错误：无效/脚本/未知 `upstream` → `INVALID_INPUT`；缺少 DeepSeek 密钥 → `NOT_CONFIGURED`；取消 → `ABORTED`；供应商/网络失败 → `MODEL_UNAVAILABLE`；响应格式错误 → `INVALID_OUTPUT`。运行 `dsh-app test [pattern] [--json]` 发现并运行 `**/*.agent.test.{mjs,js,ts}`。见[测试](testing.zh-CN.md)。
- `dsh-app dev ./debug.mjs` 监视本地入口模块并原地热重载其默认导出目标：同一 origin 与页面令牌，重载通知输出到 stderr，重载失败保留上一个目标并打印警告，重载成功后会尽力关闭上一个目标的应用，`handle.close()` 幂等并关闭当前目标的应用，仅入口模块重载（静态导入保持缓存；带查询参数的模块无法由 Node 驱逐，长时间会话请重启调试器；不带模块的离线模式不变）。见[本地调试器](dev-tools.md)。
- 在 `node examples/<name>.mjs` 或导入已构建包的测试前运行 `npm run build`（构建核心、Studio 包与工作台；仅核心用 `npm run build:core`）。
- 在本仓库中：`npm run build`、`npm run check:layers`、`npm run audit:surface` 与 `node --test test/<name>.test.mjs`。见 [CONTRIBUTING.md](../CONTRIBUTING.md)。
- 优先使用离线测试；真实供应商测试需要显式参数与密钥，可能产生费用，且必须使用合成数据。

## 延伸阅读

- [README](../README.md) · [llms.txt](../llms.txt) · [能力层](capabilities.zh-CN.md) · [Agent 与工具 API](agent-api.zh-CN.md) · [组合应用](composed-app.md) · [工具审批](tool-approval.md) · [知识 API](knowledge-api.zh-CN.md) · [扩展](app-extensions.md) · [错误处理](errors.zh-CN.md) · [测试](testing.zh-CN.md) · [Studio 包](studio-package.zh-CN.md) · [plugin-kit](plugin-kit.zh-CN.md) · [迁移 0.12 → 1.0](migration-0.12-to-1.0.md) · [示例](../examples/README.md) · [安全策略](../SECURITY.md)
