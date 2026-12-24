# 测试 Agent 与应用

[English](testing.md)

`@yuhangwu97/dsh-app-sdk/testing` 是用于 Agent 与应用测试的小型测试工具集。它保留 `scripted` 与 `frames`，并新增 `cassetteModel`、`recordModel`、`replayModel` 与 `expectToolCall`。该子路径暴露六个运行时值；回放、`scripted` 与 `dsh-app test` 无需模型密钥、网络访问或运行中的服务端。录制可通过 `upstream` 选择调用真实 DeepSeek 或 OpenAI 兼容模型（或使用自己的宿主模型），随后离线、无密钥回放。

```js
import { scripted, cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'
```

| 导出 | 用途 |
| --- | --- |
| `scripted(...steps)` | 返回宿主模型（`protocol: 'host'`、`name: 'scripted'`），由固定 `Step` 列表构成：每次调用返回文本或 `{ tool, args }`；直接传 `model: scripted(...)`（旧 `model: { script: scripted(...) }` 仍接受；原始 `{ script: fn }` 仍是 DSH） |
| `frames(step, index)` | 把单个 `Step` 序列化为 DeepSeek/Anthropic 兼容 SSE 响应，供 HTTP 替身使用 |
| `cassetteModel(file, options?)` | 宿主模型，把具体步骤录制到 JSON cassette（来源为宿主模型/步骤或真实 DeepSeek/OpenAI 兼容模型），或离线回放 |
| `recordModel(file, upstream)` | `cassetteModel(file, { mode: 'record', upstream })` 的快捷方式；`upstream` 可为 `'deepseek'`、`'deepseek-<name>'`、供应商 `Model` 或宿主模型/步骤 |
| `replayModel(file)` | `cassetteModel(file, { mode: 'replay' })` 的快捷方式 |
| `expectToolCall(name)` | 断言已完成运行的宿主回执包含 `name` |

该子路径导出的类型：`ModelRequest`、`Step`、`Script`、`HostModel`、`HostStep`、`CassetteMode`、`CassetteModelOptions`。`Step` 为 `string | { tool: string; args: Record<string, unknown> }`。

`scripted(...steps)` 现在返回 `HostModel`（`protocol: 'host'`、`name: 'scripted'`）：直接传 `model: scripted(...)`（推荐）。旧的 `model: { script: scripted(...) }` 包装仍经 `parseHostModel` 接受；原始 `{ script: fn }` 仍是 DSH 路径。宿主/scripted 步骤按 `results.length` 索引（套件中用量 10/5/15）；超出步骤列表返回 `'No more scripted steps'`；宿主/scripted 下未声明工具返回 `UNEXPECTED_TOOL`（原始 DSH scripted 仍为 `TOOL_FAILED`）；直接 HostModel 与 DSH 插件组合仍为 `INVALID_INPUT`，而 `createAgent` 包装 + 插件保留 DSH 旧路径；trace 模型标签为 `script`。无 DSH 示例已验证（`tool-approval` auto/approve/reject/lost-reply；composed openapi-approval/stream/tenant/usage-monitor）。迁移：写成 `model: scripted(...)`；包装保持兼容。

## 选择测试层级

| 层级 | 适用场景 | 确定性 | 网络 |
| --- | --- | --- | --- |
| `scripted(...)` | 已知并手写确切的模型步骤 | 最高 | 无 |
| `cassetteModel` 回放 | 步骤来自真实宿主模型，按原样回放 | 高 | 无 |
| `cassetteModel` 录制 | 从真实供应商（`'deepseek'`/`'deepseek-<name>'`、OpenAI 兼容 `Model` 或宿主模型/步骤）刷新 cassette | 不确定（录制一次） | 仅录制时访问供应商；回放时不访问 |
| 直接使用宿主模型 | 测试需要按请求定制逻辑（`request.results`、`request.tools`、`request.signal`） | 自行决定 | 无 |

`protocol: 'host'` 的模型是进程内适配器：`{ protocol: 'host', name, step }`。每次调用返回 `{ text }` 或 `{ tool, args }`，可选带 `usage`。SDK 在其外层校验工具、授权与回执。`cassetteModel` 返回的正是这样的宿主模型，因此可以传给任何接受模型的位置：`createAgent({ model })`、组合 `createApp({ model })` 或集成预设。

## 录制与回放

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Look up an order and its delivery age',
  input: z.object({ id: z.string() }),
  output: z.object({ days: z.int() }),
  authorize: (who, args) => who.tenant === 'shop' && args.id === 'A41',
  execute: () => ({ days: 4 }),
})

// Record once from a real model: DeepSeek shorthand (reads DEEPSEEK_API_KEY), or
// { protocol: 'openai', baseURL, name, apiKey? }, or your own host model/step.
const recorder = createAgent({
  model: cassetteModel('test/cassettes/order.json', { mode: 'record', upstream: 'deepseek' }),
  tools: [lookup],
  requiredTools: ['lookup_order'],
})
const recorded = await recorder.run('Check order A41', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(recorded)
```

对 OpenAI 兼容端点，把 `{ protocol: 'openai', baseURL: 'https://api.example.com/v1', name: 'model-name', apiKey: process.env.MODEL_KEY }` 作为 `upstream`（客户端会追加 `/chat/completions`；回环端点可省略 `apiKey`）。宿主模型或步骤函数（`{ protocol: 'host', name, step }` 或 `async (request) => ...`）仍与之前一样可用。

提交 cassette 后，之后每次运行都回放它；不需要模型密钥或网络：

```js
const agent = createAgent({
  model: cassetteModel('test/cassettes/order.json'), // default mode: 'replay'
  tools: [lookup],
  requiredTools: ['lookup_order'],
})
const result = await agent.run('Check order A41', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(result)
```

`model: cassetteModel(...)` 在 `createApp` 配置中的用法相同，包括启用知识、记忆或审批的组合应用。

### `cassetteModel(file, options?)`

`file` 是本地路径（相对 `process.cwd()` 解析）或 `file:` URL（URL 对象或 `file:` 字符串）。其他 URL 协议、空路径与 NUL 字节以 `INVALID_INPUT` 拒绝；cassette 绝不会通过网络获取。

| 选项 | 类型 | 行为 |
| --- | --- | --- |
| `mode` | `'replay' \| 'record' \| 'auto'` | 默认 `'replay'` |
| `upstream` | `HostModel \| HostStep \| 'deepseek' \| 'deepseek-<name>' \| Model` | 录制来源：宿主模型/步骤、DeepSeek 简写（使用 `DEEPSEEK_API_KEY`；`'deepseek-<name>'` 选择模型名），或非宿主供应商 `Model`——DeepSeek `{ apiKey, name?, protocol?: 'deepseek' }` 或 OpenAI 兼容 `{ protocol: 'openai', baseURL, name, apiKey?, contextWindow?, maxTokens? }`。回放时绝不调用。脚本模型（`{ script }`）与未知字符串/配置以 `INVALID_INPUT` 拒绝；缺少 DeepSeek 密钥时在构造 `record`/`auto` 模型时以 `NOT_CONFIGURED` 失败（回放绝不失败）。 |

模式语义：

- **`replay`**（默认）——在调用 `cassetteModel` 时读取并严格校验 cassette，绝不调用 `upstream`。cassette 缺失时抛出带录制提示的 `NOT_CONFIGURED`；cassette 格式错误或过大时抛出 `INVALID_OUTPUT`。回放模式允许传入 `upstream` 但会忽略。
- **`record`**——需要 `upstream`（缺少时抛出 `INVALID_INPUT`）。每个成功的上游步骤都会校验、追加并持久化；文件从第一个录制步骤开始**被替换**。运行失败会保留已录制的步骤，使部分录制可见。
- **`auto`**——文件存在时回放；不存在时录制（需要 `upstream`）。既没有文件也没有 `upstream` 时抛出带提示的 `NOT_CONFIGURED`。已存在但无效的 cassette 始终以 `INVALID_OUTPUT` 失败关闭；`auto` 绝不会静默地在损坏文件上重新录制。

`recordModel(file, upstream)` 与 `replayModel(file)` 是等价的快捷方式。新建的父目录使用 `0700` 权限；cassette 与临时文件使用 `0600` 权限，每个录制步骤都会写入同目录临时文件并重命名到目标位置。

### 错误与失败模式

`cassetteModel` 使用 `AppError`（与 `DshError` 是同一个类；见[错误处理](errors.zh-CN.md)）。`error.code` 稳定；`error.message` 携带可操作的详情。

| 情况 | 发生时机 | 错误码 |
| --- | --- | --- |
| cassette 文件缺失（`replay`，或没有 `upstream` 的 `auto`） | `cassetteModel(...)` | `NOT_CONFIGURED` |
| 不是 UTF-8 JSON、`version` 错误、`steps` 为空、未知键、步骤或 usage 无效、args 不是 JSON 对象 | 回放/`auto` 的 `cassetteModel(...)`；录制的每个步骤 | `INVALID_OUTPUT` |
| 文件为空、不是普通文件或大于 1 MiB | 回放/`auto` 的 `cassetteModel(...)` | `INVALID_OUTPUT` |
| 已录制步骤多于运行请求 | `step` 调用 | `INVALID_OUTPUT`，附重新录制说明 |
| 录制结果会超过 1 MiB | 出问题的录制步骤之后 | `INVALID_OUTPUT`；该步骤不被保留 |
| `file`、`mode` 或 `upstream` 无效（包括 `{ script }`、未知简写或畸形供应商配置） | 构造时 | `INVALID_INPUT` |
| `'deepseek'`/`'deepseek-<name>'` 或 DeepSeek `Model` 缺少 API 密钥（仅录制/`auto`） | 构造时 | `NOT_CONFIGURED` |
| 上游返回的不是步骤（文本或工具+参数，可选 usage） | 录制步骤 | `INVALID_OUTPUT` |
| 录制请求被取消（`AbortSignal`） | 录制步骤 | `ABORTED` |
| 供应商端点不可达、非 2xx 响应或网络错误 | 录制步骤 | `MODEL_UNAVAILABLE`（固定消息；不转发供应商响应体、URL 或密钥） |
| 供应商响应不是 JSON / 不是有效的文本或工具调用响应 / 大于 4 MiB | 录制步骤 | `INVALID_OUTPUT` |
| cassette 目录无法写入 | 录制步骤 | `RUNTIME_FAILED` |

已有 cassette 的全部校验都在创建模型时、任何 Agent 或应用运行前完成，因此坏的 cassette 会立即以提示让测试失败。运行期间，抛出 `DshError`/`AppError` 的宿主步骤会保留其固定错误码（例如 cassette 回放越界会带提示返回 `INVALID_OUTPUT`）；其他宿主步骤失败都报告为 `MODEL_UNAVAILABLE`，其他错误详情绝不转发。运行请求的步骤多于 cassette 时请重新录制。

### Cassette 格式

Cassette 是小型严格 JSON 文档：

```json
{
  "version": 1,
  "steps": [
    {
      "tool": "lookup_order",
      "args": { "id": "A41" },
      "usage": { "inputTokens": 10, "outputTokens": 5, "totalTokens": 15, "cacheReadTokens": null }
    },
    { "text": "Order A41 has 4 days left." }
  ]
}
```

读取、录制写入与 `recordModel` 都强制以下规则：

- 顶层必须恰为 `{ version: 1, steps: [...] }`；未知键会被拒绝。`steps` 含 **1–10,000** 条，文件最多 **1 MiB** UTF-8 JSON。
- 每个步骤是 `{ text }` 或 `{ tool, args }`，不能同时包含两者。`text` 与 `tool` 必须是非空白字符串；`args` 必须是普通 JSON 对象（JSON 往返完全一致；不含函数、`undefined`、`NaN` 或类实例）。
- 可选的 `usage` 要么缺失，要么是完整的 `{ inputTokens, outputTokens, totalTokens, cacheReadTokens }` 对象：非负安全整数、`totalTokens === inputTokens + outputTokens`、`cacheReadTokens` 为 `null` 或不超过 `inputTokens`。零 token 的 usage 与宿主运行时一致，存为缺失。
- **只保存模型输出。** 提示词、请求元数据、工具结果、系统指令、API 密钥与环境值绝不写入。回放返回已录制的文本或工具调用（以及存在时的 usage），不返回其他内容。
- 工具参数与最终文本按原样保存，可能包含合成测试数据。保持 cassette 使用合成数据，提交前审查，绝不要把真实凭据放进工具参数。复制到 CI 的 cassette 不需要密钥。

录制会在每个成功步骤后写入文件，因此崩溃仍会留下有效（可能部分）的 cassette。两个 Agent 或运行不得同时共享一个 cassette 模型实例：请把每个模型视为串行——步骤按录制顺序回放。

## 断言

### `expectToolCall(name)`

```js
const result = await agent.run('Check order A41', who)
expectToolCall('lookup_order')(result)
```

`expectToolCall(name)` 为任何携带宿主 `receipts` 的已完成结果返回同步断言函数——Agent `run` 结果、`app.run` 或 `app.generate`（`CompletedRun`）。它要求 `result.receipts` 是字符串数组（否则 `INVALID_INPUT`），包括尚未执行工具的待审批结果。回执缺失时抛出 `AppError`，错误码为 `MISSING_RECEIPT`，消息中包含预期工具与已记录的回执。回执是宿主侧的执行凭证；优先于只断言模型文本。

```js
import assert from 'node:assert/strict'
assert.throws(() => expectToolCall('refund')(result), { code: 'MISSING_RECEIPT' })
```

## `dsh-app test`

```sh
dsh-app test [pattern] [--json]
```

`dsh-app test` 使用 Node 内置测试运行器发现并运行 Agent 测试，无需模型密钥或网络访问。

**发现。** 从 `process.cwd()` 开始，查找 `**/*.agent.test.mjs`、`**/*.agent.test.js` 与 `**/*.agent.test.ts`，跳过 `node_modules`、`dist`、`.git` 及隐藏文件/目录。文件按路径排序；最多收集 500 个文件（匹配更多时返回 `INVALID_INPUT`——请缩小 pattern），遍历深度不超过 32。只运行精确的 `.agent.test.<ext>` 后缀文件；普通 `*.test.mjs` 文件与非测试辅助文件会被忽略。

**Pattern。** 不传 pattern 时运行所有已发现文件。不含通配符的 pattern 匹配相对 POSIX 路径的子串（`orders` 运行 `test/orders.agent.test.mjs`）。含 `*`、`**` 或 `?` 的 pattern 是简单锚定 glob，匹配相对路径或文件名（`tests/*.agent.test.mjs`、`**/orders*`）。

**执行。** 文件以 `node --test --test-reporter=spec <files>` 在子进程中运行，子进程继承环境变量，但排除 Node 内部测试运行器上下文变量（因此从另一个 `node --test` 运行中调用 `dsh-app test` 也能工作）。子进程输出流到 **stderr**。与其他 CLI 命令一样，stdout 只携带一个 JSON 结果：

```sh
$ dsh-app test --json
{"ok":true,"files":3}   # stdout; test details went to stderr
```

结果为 `{ ok, files }`，指定 pattern 时加上 `pattern`，失败或没有文件时加上 `hint`。退出码：

| 情况 | 退出码 | 结果 |
| --- | --- | --- |
| 所有已发现测试通过 | `0` | `{ "ok": true, "files": n }` |
| 任一测试失败（或运行器被终止） | `1` | `{ "ok": false, "files": n, "hint": "..." }` |
| 未指定 pattern 且未找到 Agent 测试 | `0` | `{ "ok": true, "files": 0, "hint": "Name agent tests ..." }` |
| 指定 pattern 但未匹配 | `1` | `{ "ok": false, "files": 0, "pattern": "...", "hint": "..." }` |
| 参数无效（两个 pattern，或 `--json` 以外的参数） | `1` | stderr 输出 JSON 错误：`{ "ok": false, "code": "INVALID_INPUT", ... }` |

pattern 未匹配任何文件会被有意判定为失败，避免重命名或拼错的测试静默通过；尚无 Agent 测试的项目以 `files: 0` 和提示成功返回。`--json` 选择紧凑 JSON（不传时结构相同）。`.ts` 测试依赖 Node 内置类型剥离：Node.js 22+ 无需构建即可运行可擦除的 TypeScript（类型注解、接口、`import type`），但不支持 enum、namespace、装饰器或 `tsconfig` 路径映射——导入按 Node 的 ESM 规则解析。

示例 `test/orders.agent.test.mjs`：

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

test('order lookup cites its receipt', async () => {
  const lookup = tool({
    name: 'lookup_order',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ days: z.int() }),
    authorize: () => true,
    execute: () => ({ days: 4 }),
  })
  const agent = createAgent({
    model: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Four days left.'),
    tools: [lookup],
    requiredTools: ['lookup_order'],
  })
  const result = await agent.run('Check order A41', { tenant: 'shop', user: 'lin' })
  assert.equal(result.text, 'Four days left.')
  expectToolCall('lookup_order')(result)
})
```

在项目根目录用 `npx --no-install dsh-app test` 运行（或在本仓库中先执行 `npm run build:core`，再运行 `node dist/cli.js test`）。

### CI 示例

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24
- run: npm ci --ignore-scripts
- run: npm run build
- run: npx --no-install dsh-app test --json
```

该步骤无需仓库密钥：`scripted` 步骤与回放 cassette 都是离线的。测试输出打印到 stderr；stdout 的 JSON 摘要可安全传给 `jq`。不要在 CI 中录制（`mode: 'record'`），请在本地或单独的显式授权任务中运行，并使用宿主模型已有的供应商凭据。

## 从真实供应商录制

`upstream` 可以是真实模型，因此可以录制一次并离线回放：

- `'deepseek'` 或 `'deepseek-<name>'`——DeepSeek 简写。在 `record`/`auto` 构造时读取 `DEEPSEEK_API_KEY`；发送 Anthropic 兼容请求（`x-api-key`、`anthropic-version: 2023-06-01`、`max_tokens` 为请求上限或 `4096`）。`'deepseek-<name>'` 选择模型名；`'deepseek'` 使用默认模型。
- OpenAI 兼容 `{ protocol: 'openai', baseURL, name, apiKey?, contextWindow?, maxTokens? }`——向 `baseURL` + `/chat/completions` 发送请求，提供密钥时带 `Authorization: Bearer <apiKey>`（回环端点可省略 `apiKey`）；`max_tokens` 来自请求/模型上限。
- 宿主模型/步骤（`{ protocol: 'host', name, step }` 或步骤函数）——不变，用于自定义或合成上游。

录制根据 Agent 的宿主步骤重建供应商请求：一条包含输入的用户消息，然后为每个累积的工具结果构造 assistant 工具调用消息和工具结果消息，并附带请求中的工具定义。只持久化模型输出（`{ text }`、`{ tool, args }` 与可选 `usage`——提示词、工具结果、API 密钥与环境值绝不保存）。供应商 usage 映射为 cassette 的四个计数：Anthropic `input_tokens`/`output_tokens`/`cache_read_input_tokens`（缓存写入计入 input）与 OpenAI `prompt_tokens`/`completion_tokens`/`total_tokens` 及可选 `prompt_tokens_details.cached_tokens`；零或不一致的 usage 会被省略或以 `INVALID_OUTPUT` 拒绝。`replay` 绝不读取密钥或调用供应商。

## 局限

- **仅宿主模式 Agent。** Cassette 以宿主模型（`protocol: 'host'`）回放。宿主模型不能与 DSH 插件组合（`INVALID_INPUT`：宿主模型不能使用 DSH 插件），因此录制/回放适用于宿主模式 Agent 以及不带 DSH 插件的组合应用；带插件的 DSH 运行不能以这种方式录制。完全合成的 DSH 运行请使用 `scripted()`。
- **Cassette 不含提示词或密钥。** Cassette 只保存输出（文本、工具名与参数、可选 usage）。回放不会把提示词、系统指令、工具定义、结果或 `maxTokens` 与录制比较，也不捕获供应商流式响应（每个步骤是一次非流式请求）。
- **请求不参与匹配。** 回放按录制顺序返回步骤，忽略提示词、工具列表、`results` 与 `maxTokens`。因此修改指令、工具或授权规则可能在不报错的情况下回放过期步骤——请断言回执与引用，并在提示词或工具变化时重新录制。
- **不必消费每个步骤。** 提前停止的测试（例如出错后）可能留下未使用的尾部 cassette 步骤；只有超过末尾才会失败。
- **仅串行。** 步骤按调用顺序录制与回放。并发运行不得共享一个 cassette 模型实例。
- **有意限界。** 1 MiB 与 10,000 步让 cassette 保持可审查；超大工具参数请使用 `scripted` 或宿主步骤。
- **无沙箱。** `dsh-app test` 使用你的环境执行本地测试代码；只运行你信任的测试。
- **运行时错误映射。** 宿主步骤的 `DshError`/`AppError` 错误码原样传递（cassette 回放越界返回 `INVALID_OUTPUT`）；其他宿主步骤失败都报告为 `MODEL_UNAVAILABLE`。cassette 校验错误在创建模型时（或直接调用 `step` 时）以其精确错误码抛出。

## 相关

- [Agent 与工具 API](agent-api.zh-CN.md)——宿主模型、工具、`agent.run` / `agent.stream` / `agent.generate`
- [错误处理](errors.zh-CN.md)——`DshError` 错误码、提示与 `MISSING_RECEIPT`
- [Agent 指南](agent-guide.zh-CN.md)——Agent 与应用的离线优先工作流
- [组合应用](composed-app.md)——`createApp`、`run`、`generate` 与回执
- [迁移 0.12 → 1.0](migration-0.12-to-1.0.md)——测试变更与 codemod
