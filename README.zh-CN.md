# DSH App SDK

[English](README.md) · [插件验证清单](examples/plugins.json) · [售后服务示例](examples/support.mjs) · [课程问答示例](examples/course.mjs) · [MIT](LICENSE)

在已有 Node.js 服务中使用 DeepSeek Harness。把只读业务方法注册为工具，启动时核对插件能力，并从有权访问的文档中生成带来源的回答。

`@yuhangwu97/dsh-app-sdk` 当前版本为 `0.1.0-dev.5`。独立社区项目，尚未发布到 npm。使用 ESM，实测 macOS arm64、Node 26.13.1、npm 11.20.0、DSH 0.2.2-rc.5。需要能启动子进程和监听本机回环端口的环境。安装依赖需要网络及约 1 GB 磁盘空间。

| 接入目标 | 示例与指南 |
| --- | --- |
| 多 Agent 协作处理售后 | [完整示例](examples/service-team.mjs) · [主管与专家](docs/agent-team.md#中文说明) |
| 会话记忆和用户偏好 | [存储、授权与清除](docs/memory.md) |
| 有依赖关系的工作流 | [DAG、重试与执行记录](docs/dag.md#中文说明) |
| 真实模型调用和效果检查 | [联调说明](docs/live-evaluation.md#真实模型联调) · [运行脚本](examples/live.mjs) |
| 持久化和混合检索 | [PostgreSQL 与 pgvector](docs/postgres.md#接入指南) · [模型用量](docs/model-usage.md) |
| 人工审批与恢复 | [运行示例](examples/checkpoint.mjs) · [状态与失败处理](docs/checkpoint.md) |
| 知识库整理与权限管理 | [Markdown 入库与更新](examples/knowledge.mjs) · [租户网关](docs/tenant-gateway.md#租户网关) |
| Workflow 编排 | [库存与配送分支](examples/workflow.mjs) · [并发和取消语义](docs/workflow.md) |
| 复用 DSH 插件 | [插件目录和原生配置](docs/plugin-catalog.md#项目接入) · [兼容性检查](docs/plugin-compatibility.md) |
| 导入已有文件 | [PDF、Word、Excel 入库](docs/documents.md#中文指南) |
| 从其他服务调用 | [HTTP 和 SSE](docs/http.md#中文说明) · [可运行的服务](examples/server.mjs) |

## 从源码运行

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run doctor
npm run plugins:report
npm run demo
npm test
npm run test:pack
```

`demo` 无需密钥。售后示例加载两款真实插件和订单工具，预期看到 `eligible: true` 和 `receipts: ['lookup_order']`。课程示例分别演示纯检索、生成回答与校验引用。两个示例的模型响应由本机脚本指定，避免测试花费及随机结果。`test:pack` 将 tarball 安装到独立目录，运行外部 TypeScript 类型检查、九个离线示例和带插件的 HTTP 调用，最后清理临时目录。

### 跨轮处理一笔售后请求

构建后运行 `node examples/service-team.mjs`。第一轮按用户要求只记录订单号。第二轮并行查退货政策和订单，物流专家调用订单工具与计算器插件，最终生成带政策来源的客服草稿。示例订单还剩 4 天退货期。可直接查看[网关、插件与委派配置](examples/server.mjs)。

## 真实模型联调

在本机启动支持流式响应和工具调用的模型服务，按实际地址和模型 ID 执行。

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:live -- --plugins
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:agents:live
```

`test:agents:live` 用两个租户的随机工单号检查跨轮召回，再由物流专家调用订单工具取回各自的取件码。已用本地 Qwen3-1.7B-4bit 在内存和 PostgreSQL 上跑通。[联调说明](docs/agent-team.md#中文说明)记录了保存整句提问导致模型沿用旧指令的问题和修正方式。

此前本地 Qwen3-1.7B-4bit 连续三轮通过 12 项检查，覆盖两个租户的问答与引用、订单工具选择和计算器调用。[联调记录](docs/live-evaluation.md) 列出了样本、判定方式和限制。DeepSeek 官方接口只做过模拟响应测试。需要实测时，清除兼容服务地址，在服务端注入 `DEEPSEEK_API_KEY`，执行 `npm run test:live`。这会把合成数据发给供应商，可能计费。

## 持久化知识库和审批

先按[数据库指南](docs/postgres.md)配置专用账号。将宿主的只读连接池、会话校验函数和模型配置传给 SDK。以下示例中的变量由业务服务提供。

```js
import { postgresKnowledge, createTenantGateway } from '@yuhangwu97/dsh-app-sdk'

const knowledge = postgresKnowledge({ tenant: 'school', reader: schoolReadPool })
const gateway = createTenantGateway({
  authenticate: session => sessionStore.validate(session),
  tenants: [{ tenant: 'school', knowledge, agent: { model: schoolModel } }]
})
const result = await gateway.ask(sessionId, '提交地点', '实验报告交到哪个教室？')
```

配置 `embedding` 可融合关键词和向量检索，`rerank` 可对已授权的候选段落重新打分。实测四条中文改写问题均召回目标段落，两个租户的真实问答均引用了正确资料。样本和阈值一起选取，不能推算业务准确率。[本机复测步骤](docs/postgres.md#local-evaluation)包含 `npm run test:postgres` 和 `npm run test:postgres:live`。

审批场景用 `approvalCheckpoint` 在两个业务步骤间保存待审内容，`postgresCheckpointStore` 支持进程重启后恢复。审批执行前由宿主检查权限，执行中断后需按幂等键核对下游结果。

## 将包引入现有应用

从源码目录执行 `npm pack`，在另一个项目中执行 `npm install --ignore-scripts /path/to/yuhangwu97-dsh-app-sdk-0.1.0-dev.5.tgz`。安装后运行以下命令生成独立的知识问答示例。初始化不会覆盖已有文件。

```sh
npx --no-install dsh-app doctor
npx --no-install dsh-app init
node dsh-example.mjs
```

如需验证业务工具，将以下代码保存在该项目的 `demo.mjs` 中即可运行。

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (p, args) => p.tenant === 'shop' && p.user === 'lin' && args.id === '41',
  execute: async () => ({ status: 'shipped' })
})
const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: '41' } }, '已发货') }
})
console.log(await agent.ready())
console.log(await agent.run('订单 41 发货了吗？', { tenant: 'shop', user: 'lin' }))
```

示例中的身份和授权条件是固定样本。实际接入时由认证后的宿主代码提供身份，并在数据源按此身份授权。`execute` 中使用 SDK 提供的 `signal` 取消在途请求。接入真实 DeepSeek 模型需要显式传 `model: { apiKey: process.env.DEEPSEEK_API_KEY }`。SDK 不自动读取现有 DSH 配置。

## 导入文档与提供 HTTP 接口

在应用里按需安装解析依赖。Word 和 Excel 使用 `npm install --save-exact fflate@0.8.4 saxes@6.0.0`，文字型 PDF 使用 `npm install --save-exact pdfjs-dist@6.5.438`。从服务端传入受信文件及读者名单，可将同一个示例中的内存库替换为带写入权限的 PostgreSQL 知识源。

```js
import { readFile } from 'node:fs/promises'
import { importDocument, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
const knowledge = markdownKnowledge()
await importDocument(knowledge, {
  tenant: 'school', id: 'lab', revision: '1', readers: ['lin'],
  filename: 'lab.docx', data: await readFile('./lab.docx')
})
```

在源码目录执行 `npm run serve -- --plugins` 可运行独立售后示例。服务仅监听本机，使用脚本模型。支持 `POST /v1/run`、`/v1/search`、`/v1/ask`、`/v1/chat`、`/v1/team`。SSE 返回处理状态、心跳和最终结果或错误，模型草稿不会逐字发出。[调用示例和权限说明](docs/http.md#中文说明)包含接入步骤。

## 引入社区插件

在已安装 SDK 的 npm 应用里搜索插件，预览变更，审查来源后安装。安装命令会固定版本、禁用安装脚本并生成 `plugins.json`。验证命令会实际运行插件。

```sh
npx --no-install dsh-app plugins search
npx --no-install dsh-app plugins install calculator clock --dry-run
npx --no-install dsh-app plugins install calculator clock
npx --no-install dsh-app plugins report plugins.json --markdown
```

如果原生 DSH 的 `sdk-minimal` 已经安装指定版本的计算器或时间插件，且未做自定义覆盖，可用 [loadProfilePlugins](docs/plugin-catalog.md#项目接入) 直接加载。以下用法适用于项目清单。

```js
import { createAgent, loadPlugins } from '@yuhangwu97/dsh-app-sdk'
const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
console.log(await createAgent({ plugins }).ready())
```

`loadPlugins` 解析本地清单并核对版本，不执行清单里的探针。`ready()` 在独立 DSH 进程中向模拟模型发送探针，不调用真实模型或业务函数。核对模型看到的工具名称集合及可选消息标记，不测试每个工具的具体行为。首次 `run()` 自动调用自检，成功报告在当前 Agent 对象中缓存。更新插件后重建对象。只支持指定入口和配置，复杂 bundle、UI 插件和依赖注入图未纳入兼容承诺。

## CLI 插件验证

`doctor` 启动无业务插件的 DSH 子进程，核对客户端和运行时版本。它不会验证在线模型账号。从源码目录执行 `node dist/cli.js plugins report examples/plugins.json --json` 会先逐个验证插件，再检查组合。即使个别失败也保留各项结果。只做组合检查可改用 `plugins verify`。验证器只运行项目中已经安装的插件，调用前务必审查代码和探针行为。

| 依赖 | 本例检查内容 |
| --- | --- |
| `dsh-plugin-calculator@0.2.1` | 出现 4 个计算工具，且调用表达式工具得到 `17*23 = 391` |
| `dsh-message-datetime@0.1.3` | 首次模型请求的消息中包含时钟标记 |

在独立 npm 项目里安装 [5 款目录插件](docs/plugin-catalog.md)，包括上述两款和任务清单、时间上下文、文本清理插件，已通过单项与组合检查。

清单从自身所在目录解析包，要求精确版本、可被 Node 解析的入口及可读取的 `package.json`。每项可指定一个可重复执行的合成样本探针。声明的工具集合和实际集合须完全相同。缺少插件、版本错误、出现额外工具或探针结果不符时，命令以非零状态退出。

## 接口边界

| 入口 | 已实现的行为 |
|---|---|
| `tool` | 字符串、数字、整数、布尔参数，宿主执行 Zod 校验与授权。返回 JSON 字节数上限 64000 |
| `createAgent` | 每次运行新建 DSH 进程、工作目录和本机工具通道，默认 60 秒超时。拒绝斜杠开头的输入。无跨次会话恢复 |
| `createAgentTeam` | 主管可委派给已授权的专家，整次请求共享模型调用上限，各自拥有独立工具集 |
| `createMemory` | 按租户、用户和会话读取历史，偏好按用户共享。宿主选择保留内容，支持 PostgreSQL |
| `dag<I>()` | 根据依赖调度节点，限制并发，对明确声明的幂等读取按策略重试，记录每步耗时与状态 |
| `estimateTokenCost` | 按业务方提供的费率估算费用。[用量与追踪](docs/model-usage.md)说明了缺失数据的处理方式 |
| `requiredTools` | 必须收到指定业务工具的成功回执。只约束工具名称，授权回调还需绑定目标资源与参数。不会校验自然语言结论 |
| `createTenantGateway` | 按服务端会话解析用户与租户，绑定模型、工具、插件、知识源和并发限制。提供 `run`、`search`、`ask` 和可选的 `chat`、`team` |
| `postgresKnowledge` | 持久化分段与权限，按版本替换，支持关键词和 pgvector 精确检索、排序融合、回查撤权 |
| `approvalCheckpoint` | 暂停、审批、拒绝、恢复及结果重放。可使用内存或 PostgreSQL 存储 |
| `usage` | 成功运行后汇总各轮输入、输出、缓存命中及总 Token 数。缺报时返回空值 |
| `markdownKnowledge` | 按标题和段落切分，支持中文相邻双字检索、文档读者权限、按版本更新和删除。进程重启后需重新导入 |
| `textKnowledge` | 内存文档按租户与用户过滤，再按空白切词的子串匹配数排序。无索引服务、向量和自动文件解析 |
| `askKnowledge` | 将可访问片段传给 Agent，要求返回 JSON，按本轮序号重建来源，再次检索并复核全部片段的权限、版本与正文。不能保证片段支持每个事实 |
| `workflow<I>()` | `step` 串行、`parallel` 有界并发、`branch` 条件分支。失败时通知并行任务取消，等待已启动任务结束。可在步骤间显式保存审批检查点，不自动重试 |

`AppError.code` 可区分 `PLUGIN_CAPABILITY_MISSING`、`UNEXPECTED_TOOL`、`MISSING_RECEIPT`、`DENIED`、`INSUFFICIENT_EVIDENCE` 等情况。`runtimeStatus` 只描述运行结果。工具回执不能替代业务事务和对账。检索或流程中自定义函数的错误由调用方处理。

## 适用范围

仅用于可信插件与只读开发试验。长期模型密钥由宿主持有。子进程里的插件能访问该进程的环境变量，以及本轮模型和业务工具通道的临时令牌。关闭部分内置工具、使用独立目录和按请求分配令牌，无法提供操作系统级隔离。不同客户不应共享本实验环境。部署前需另行验证网络出口、日志处理、容量、权限撤销、插件供应链、资源限制和模型质量。本项目采用 [MIT 许可证](LICENSE)。
