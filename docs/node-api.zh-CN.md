# Node.js 接入指南

组合式应用请看[应用开发速查](reference.zh-CN.md#typescript-应用开发速查)和[订单助手示例](composed-app.md)。下文演示直接使用 Agent 和业务工具。

在已有 Node.js 服务中嵌入 SDK，先用本地数据跑通订单查询，再接入有读者权限的退货政策。两个示例均可独立运行，无需模型密钥。想直接运行带界面的应用，请看[快速开始](quickstart.zh-CN.md)。

## 将包引入现有应用

使用 **Node.js 22+** 和 npm。使用 `scripted`/DeepSeek/OpenAI 模型或 DSH 插件运行 Agent 时需要 DSH 运行时，要求 **Node.js `^24.22.3 || >=26.13.1`**（推荐）；核心/宿主模式在 Node.js 22+ 即可。`npx --no-install dsh-app doctor` 会报告 `nodeMinimum`、`dshNodeMinimum`、`nodeSupportsDsh` 与 `warnings`。运行 Agent 时，宿主需要允许启动 DSH 子进程、写临时目录以及监听本机回环端口。下文都在安装 SDK 的项目根目录操作。

在已有项目中运行以下命令直接从 [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0) 安装。在空目录试用时，先执行 `npm init -y`。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
```

如需离线归档与 SHA-256 校验，请查看[安装与分发说明](distribution.md#中文说明)，并保留 `package-lock.json`。下面使用 ESM，文件扩展名为 `.mjs`。TypeScript 项目可直接使用包内的类型声明。

## 运行第一个业务工具

将代码保存为 `order.mjs`。这里用 `scripted` 固定模型要发出的工具请求和最后一句回复。DSH 会启动，SDK 会实际执行参数校验、资源授权和订单查询。

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const order = { tenant: 'shop', owner: 'lin', id: 'A41', status: 'shipped' }
const lookup = tool({
  name: 'lookup_order',
  description: '查询当前用户的订单发货状态',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, args) =>
    who.tenant === order.tenant && who.user === order.owner && args.id === order.id,
  execute: () => ({ status: order.status })
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: {
    script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, '订单 A41 已发货。')
  }
})

const who = { tenant: 'shop', user: 'lin' }
const result = await agent.run('订单 A41 发货了吗？', who)
console.log(result.text)
console.log(result.runtimeStatus, result.receipts.join(', '))
```

执行 `node order.mjs`，预期输出两行。

```text
订单 A41 已发货。
completed lookup_order
```

第一行由脚本预设。第二行中的 `lookup_order` 表明宿主收到了成功执行的业务工具回执。切换到真实模型后，回复会变化，业务系统仍应检查回执和原始业务记录。

### 绑定真实身份和订单权限

| 示例位置 | 业务系统需要做什么 |
| --- | --- |
| `who` | 从服务端已验证的会话解析租户和用户，忽略客户端自行声明的身份 |
| `input` | 只允许模型填写订单号等业务参数。SDK 会拒绝额外字段 |
| `authorize(who, args)` | 同时核对租户、用户和目标订单。返回 `false` 时不会调用 `execute` |
| `execute(args, { principal, signal })` | 用同一身份访问订单服务，在数据源复核权限，向下游传递取消信号 |
| `output` | 只返回允许进入模型上下文的字段，例如发货状态 |
| `requiredTools` | 指定本轮必须成功调用的宿主业务工具。这里填工具名，插件工具不能填入此项 |

首次调用 `agent.run()` 会自动检查工具集合。希望在接收流量前发现配置问题时，可先调用 `await agent.ready()`。检查成功后结果缓存在当前 Agent 对象中，更新插件或权限配置后应重建对象。

## 写入并检索有权限的资料

将以下代码单独保存为 `policy.mjs`，执行 `node policy.mjs`。文档只允许 `shop` 租户中的 `lin` 阅读。

```js
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'

const knowledge = markdownKnowledge()
knowledge.upsert({
  tenant: 'shop',
  id: 'returns',
  revision: 'v1',
  readers: ['lin'],
  markdown: '普通商品退货期限为签收后 7 天。'
})

const who = { tenant: 'shop', user: 'lin' }
const [hit] = await knowledge.search('退货期限', who)
if (hit) console.log(hit.id, hit.revision, hit.text)
```

预期打印 `returns#p1 v1 普通商品退货期限为签收后 7 天。`。`#p1` 表示第一段，`v1` 是写入方提供的版本。无可见命中时返回空数组，应用应提示用户补充关键词或联系资料管理员。

- **控制读者范围**时需注意，新建文档时省略 `readers` 会让同租户全员可见。更新时省略则沿用已有读者，传空数组会撤销全部读者。
- **更新已发布的内容**时，用 `knowledge.upsert(newDocument, 'v1')` 替换当前版本。新文档应沿用租户和文档 ID，提供完整正文及新版本号。遇到版本冲突时先回读，再决定是否重试。
- **保留资料**需要持久化存储，内存索引在进程退出时丢失。持续导入可用[增量同步](sync.md)，已有检索系统可用 [Dify 或 RAGFlow](rag.md#中文说明)。

## 导入文档与提供 HTTP 接口

处理 Word、Excel 或 PDF 前，先按[本地资料导入指南](documents.md#中文指南)安装对应解析依赖。例如，将 `lab.docx` 放在项目根目录，再把下面的片段追加到 `policy.mjs`，复用上面的 `knowledge` 和 `who`。

```js
import { readFile } from 'node:fs/promises'
import { importDocument } from '@yuhangwu97/dsh-app-sdk/knowledge'

await importDocument(knowledge, {
  tenant: who.tenant, id: 'lab', revision: '1', readers: [who.user],
  filename: 'lab.docx', data: await readFile('./lab.docx')
})
```

向其他语言的应用提供检索时，按[后端接入教程](service.zh-CN.md)配置 `createTenantGateway` 和 `createHttpHandler`。客户端使用业务会话调用 `POST /v1/search`，服务端决定租户、读者和可执行操作。[HTTP 与流式响应](http.md#中文说明)列出了消息格式、状态和错误码。

## 引入社区插件

在已安装 SDK 的项目里执行 `npx --no-install dsh-app plugins search dsh-calc-tool` 查找计算器。按[社区插件接入](community.zh-CN.md)审查插件代码、依赖和配置，完成安装。已有 npm 项目可[复用锁定的插件版本](plugin-compatibility.zh-CN.md)。

假设项目根目录已有经审核的 `plugins.json`，其中包含 `dsh-calc-tool@0.1.0`，工具清单只有 `calc`。下列代码会执行第三方代码，只在受限工作进程中使用。

```js
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'
import { loadApprovedPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const plugins = await loadApprovedPlugins(new URL('./plugins.json', import.meta.url), {
  trust: true,
  allow: { 'dsh-calc-tool@0.1.0': ['calc'] }
})
const result = await callPluginTool(plugins, 'calc', { expression: '17 * 23' })
console.log(result.text)
```

结果应包含 `391`。同一个 `plugins` 数组也可以传给 `createAgent({ model, plugins })`。批准清单会核对精确版本和完整工具集合。运行时再核对实际注册结果。已有 DSH 配置可参考[内置插件目录](plugin-catalog.md#项目接入)或[原生运行时](dsh.md#中文说明)。

## CLI 插件验证

在安装 SDK 的目录中按需选择命令。运行涉及插件的命令前先审核代码和探针。

| 命令 | 用途 |
| --- | --- |
| `npx --no-install dsh-app doctor` | 检查 DSH 子进程和版本，不验证模型账号 |
| `npx --no-install dsh-app plugins list --json` | 读取已安装插件的清单与入口，不启动插件 |
| `npx --no-install dsh-app plugins report plugins.json --markdown` | 实际运行各个插件并检查组合，展示各项结果和声明的探针 |

## 持久化知识库和审批

按[数据库指南](postgres.md#接入指南)配置专用账号，给 `postgresKnowledge` 传入租户和对应的只读连接池。可选 `embedding` 用于混合检索，`rerank` 用于重排已授权的候选段落。

涉及实际写入时，用 [approvalCheckpoint](checkpoint.zh-CN.md) 保存待审内容。`postgresCheckpointStore` 支持进程重启后恢复。审批执行前由宿主检查权限，执行中断后按幂等键核对下游结果。

## 接口边界

### Agent 与授权

| 入口 | 已实现的行为 |
| --- | --- |
| `createAgent` | 每次运行新建 DSH 进程、工作目录和本机工具通道，默认 60 秒超时。拒绝斜杠开头的输入。无跨次会话恢复 |
| `tool` | 支持标量、受限的嵌套对象及数组。宿主校验参数和权限，返回 JSON 最多 64,000 字节 |
| `requiredTools` | 必须收到指定业务工具的成功回执。只约束工具名称，授权回调还需绑定目标资源与参数。不会校验自然语言结论 |
| `createTenantGateway` | 按服务端会话解析用户与租户，绑定模型、工具、插件、知识源和并发限制。按配置提供 `run`、`search`、`ask`、`chat`、`team`、`sync` |
| `createTenantQuota` | [请求配额](quota.md)可在多个网关间共享 |
| `usage` | 成功运行后汇总各轮输入、输出、缓存命中及总 Token 数。缺报时返回空值 |
| `estimateTokenCost` | 按业务方提供的费率估算费用。[用量与追踪](model-usage.md)说明了缺失数据的处理方式 |

### 知识与检索

| 入口 | 已实现的行为 |
| --- | --- |
| `markdownKnowledge` | 按标题和段落切分，支持中文相邻双字检索、文档读者权限、按版本更新和删除。进程重启后需重新导入 |
| `textKnowledge` | 内存文档按租户与用户过滤，再按空白切词的子串匹配数排序。无索引服务、向量和自动文件解析 |
| `postgresKnowledge` | 持久化分段与权限，按版本替换，支持关键词和 pgvector 精确检索、排序融合、回查撤权 |
| `syncKnowledge` | [按来源增量同步](sync.md)，支持预演与版本检查 |
| `evaluateRetrieval` | [对比检索质量](retrieval.md)，同时检查受限段落是否被召回 |
| `askKnowledge` | 按本轮序号重建来源，复核全部片段的权限、版本与正文。可配置 [`validateAnswer`](tenant-gateway.md#validate-an-answer-against-its-citations) 按业务规则校验答案与引用原文 |

### 会话与流程

| 入口 | 已实现的行为 |
| --- | --- |
| `createMemory` | 按租户、用户和会话读取历史，偏好按用户共享。宿主选择保留内容，支持 PostgreSQL |
| `createAgentTeam` | 主管可委派给已授权的专家，整次请求共享模型调用上限，各自拥有独立工具集 |
| `workflow<I>()` | `step` 串行、`parallel` 有界并发、`branch` 条件分支。失败时通知并行任务取消，等待已启动任务结束。可在步骤间显式保存审批检查点，不自动重试 |
| `dag<I>()` | 根据依赖调度节点，限制并发，对明确声明的幂等读取按策略重试，记录每步耗时与状态 |
| `approvalCheckpoint` | 暂停、审批、拒绝、恢复及结果重放。可使用内存或 PostgreSQL 存储 |
| `workflow({ durable })`（低层 `durableWorkflow`） | [持久化流程](durable.md)支持多级审批和显式重试；`workflow({ durable })` 是流式构建器，`durableWorkflow` 是 `/orchestration` 的低层导出 |

## 常见错误

捕获 SDK 抛出的 `AppError` 后读取 `code`。检索器或流程中自定义函数的异常由调用方处理。

| 错误码 | 优先核对 |
| --- | --- |
| `INVALID_INPUT` | 工具参数、重名工具、文档版本或以斜杠开头的 Agent 输入 |
| `DENIED` | 登录会话、租户和资源归属。不要在失败后放宽授权 |
| `PLUGIN_CAPABILITY_MISSING` / `UNEXPECTED_TOOL` | 已安装版本及实际工具清单是否与声明一致 |
| `MISSING_RECEIPT` | `requiredTools` 中的业务工具是否成功执行。不要仅凭回复文本认定操作成功 |
| `INSUFFICIENT_EVIDENCE` | 是否有当前用户仍可读取且版本一致的依据 |

## 真实模型联调

获准将用户问题和工具结果发给供应商后，在服务端注入 `DEEPSEEK_API_KEY`。将 `order.mjs` 中整个 `model` 配置替换为 `model: { apiKey: process.env.DEEPSEEK_API_KEY }`，保留工具和授权策略。重新运行会调用在线模型，可能计费。SDK 不会自动读取现有 DSH 配置。

[模型联调记录](live-evaluation.md)说明了历史样本、模型和验证范围。它们无法代表当前账号的连通性或实际订单数据上的准确率。

## 适用范围

本页示例使用本地数据与只读工具。子进程中的插件可以读取该进程的环境变量，以及本轮模型和业务工具通道的临时令牌。独立工作目录不能提供操作系统级隔离。接入多租户前，按[企业接入与验收](enterprise-guide.zh-CN.md)核对权限撤销、网络出口、日志脱敏、容量、供应链和资源限制。项目采用 [MIT 许可证](../LICENSE)。
