# 向量与混合检索

想核对制度编号时用关键词。需要检索同义改写时，选择经过业务语料评估的语义模型。混合模式合并两类排名，适合同时出现产品编号和自然语言问题的场景。

## 离线体验

在[企业知识库](library.zh-CN.md)保存一份文档，勾选当前管理员和一名员工。在「检索调试」中用同一问题切换「关键词」「向量」「混合」，对照前三段的来源编号、版本、匹配词数和余弦相似度。切换方式只影响本次调试。

以下示例可保存为 `search.mjs`，安装 SDK 后运行 `node search.mjs`。它只使用内存，不调用外部服务。

```js
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const tenant = 'east'
const admin = { tenant, user: 'lin' }
const instance = createEnterpriseConsole({
  tenant, store: memoryCheckpointStore(),
  vectors: { provider: 'local', mode: 'hybrid' },
})
await instance.bootstrap({
  members: [{ id: admin.user, name: '林可', department: 'IT', role: 'admin', active: true }],
  apps: [],
})
const version = await instance.apply(admin, {
  type: 'saveDocument', version: (await instance.view(admin)).version,
  id: 'travel', title: '差旅管理', expectedRevision: null, readers: [admin.user],
  markdown: '# 差旅管理\n\n报销申请须在返程后 30 天内提交。\n\n住宿报销需要发票。',
})
for (const mode of ['keyword', 'vector', 'hybrid']) {
  const result = await instance.inspect(admin, { type: 'search', version, query: '报销申请', mode })
  console.log(mode, result.scores)
}
```

本地 `term-hash-v1` 将规范化的词项、单个汉字和相邻汉字对映射到 1024 维。它能离线演示余弦相似度与混合排序，结果主要反映用词重合，也可能出现哈希碰撞。请勿据此评估语义模型的召回能力。

## 调试与正式运行

| 入口 | 行为 |
| --- | --- |
| 管理端 `POST /api/library/inspect` 或 `instance.inspect` | 显式传 `mode` 或 `rerank: true` 返回 `{version, passages, mode, scores}`，省略则按关键词检索并保留原来的 `{version, passages}` |
| 画布试运行、分段预览 | 企业库节点固定按关键词检索。分段预览只解析正文 |
| 已发布应用 | `retrieve` 节点设置 `source: 'library'` 时按服务端 `vectors.mode` 执行。省略来源则使用 `studio.knowledge` |
| 管理员 `GET /api/state` | `library.vectors` 显示服务类型、模型名、维度、阈值和正式模式。凭据和地址留在服务端 |

`scores` 和 `passages` 顺序相同。每条记录的 `id` 对应段落编号，`matches` 是命中的不同查询词数。向量模式仍显示词数作对照，初排仅使用余弦相似度 `similarity` 排序。纯关键词模式下相似度为 `null`。

混合模式分别取命中至少一词和相似度达到 `minSimilarity` 的段落。每路从第 1 名开始，每段的 `score` 为各入选排名的 `1 / (60 + 名次)` 之和。该分数用于本次排序，不代表答案置信度。调参时先用一组有标准来源的问题核对前三名，再决定是否提高阈值。混合模式下词项命中可以独立入选。

## 本地重排序

在「检索调试」勾选「本地重排序」或向 `instance.inspect` 提交 `{ type: 'search', version, query: '报销申请', mode: 'hybrid', rerank: true }`。比较 `scores[].originalRank` 与结果位置。它只对可读且已满足初排条件的前 20 个候选重排，不会召回阈值外的新段落。

`rerankScore` 由三项相加得到。初始排名从 1 开始，贡献 `0.45 / (1 + (初排位次 - 1) / 5)`。命中词占不同查询词的比例乘以 0.35。段落包含完整检索短语时另加 0.2。短语比较统一 NFKC、大小写与空白。分数只用于相对排序。重排在本地计算，不额外调用模型。

调试选项只影响该次检索。正式应用可设置 `vectors: { provider: 'local', mode: 'hybrid', rerank: true }`。画布仍按关键词试运行。若要使用自建精排模型，请在宿主知识源上配置 [rerankKnowledge](retrieval.md)。

## LibraryVectorOptions

每个租户创建一个控制台实例，将 `vectors` 作为 `createEnterpriseConsole` 的顶层选项。省略整个配置时使用本地适配器，正式应用默认按关键词检索。[生产部署](studio-deploy.zh-CN.md)使用脚手架时，在受保护的 `.studio/sessions.json` 中增加同名顶层对象，保留原有身份和授权配置，重新部署生效。

| 字段 | 取值 |
| --- | --- |
| `provider` | `local` 或 `openai`。本地只接受 `provider`、`mode`、`rerank` 和 `minSimilarity` |
| `mode` | `keyword`（默认）、`vector` 或 `hybrid` |
| `rerank` | 正式应用是否启用本地重排序，默认 `false` |
| `minSimilarity` | −1 至 1。本地默认 0.2，远程默认 0.35 |
| `baseURL` | 远程必填。可信的 HTTPS 服务根地址，可含版本路径，禁止附带用户名、密码、查询参数和片段 |
| `apiKey`、`model` | 远程必填。服务端 Bearer 凭据和准确模型标识，分别为 1–4096 和 1–128 个可见 ASCII 字符，不含空格 |
| `dimensions` | 远程必填，1–4096。校验模型的实际输出维度，不能通过该字段要求模型降维 |
| `timeoutMs` | 远程可选，100–60000 毫秒，默认 10000。一次检索共用该时间预算，外层取消或更短的超时优先 |

```js
const vectors = {
  provider: 'openai', mode: 'hybrid',
  baseURL: 'https://embedding.example.org/v1',
  apiKey: process.env.EMBEDDING_API_KEY,
  model: 'your-embedding-model', dimensions: 1536,
  minSimilarity: 0.35, timeoutMs: 10000,
}
const instance = createEnterpriseConsole({ tenant, store, vectors })
```

上面的 Node.js 代码使用宿主提供的租户、存储与环境变量。替换示例地址、模型和维度。在 JSON 配置中只写入实际值，环境变量表达式不会自动展开。服务端向 `baseURL + '/embeddings'` 提交 `{model, input: string[], encoding_format: 'float'}`，拒绝重定向。服务需返回 HTTP 200 和 JSON，包含相同的 `model` 及 `data: [{index, embedding}]`。按从 0 开始的唯一索引还原次序，拒绝缺项、越界、错误维度、非有限数和零向量。单批响应上限为 4 MiB。

## createLibraryVectors

此工厂供服务端复用，返回的 `info` 是可公开给管理员的配置摘要，`embedding` 可直接传给 [postgresKnowledge](postgres.md)。请先按 PostgreSQL 指南配置租户专用的读写连接池及表结构。写入服务使用独立的写入凭据，应用只接收只读适配器。

```js
import { createLibraryVectors } from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'

const { embedding } = createLibraryVectors(vectors)
const ingest = postgresKnowledge({ tenant, reader, writer, embedding })
await ingest.upsert({
  tenant, id: 'travel', revision: '1', readers: ['lin'],
  markdown: '返程后 30 天内提交报销申请。',
})
const knowledge = postgresKnowledge({ tenant, reader, embedding })
const host = createEnterpriseConsole({ tenant, store, studio: { knowledge } })
```

这条路径供「宿主默认」来源使用。宿主负责导入和更新，企业库正文不会自动同步到 pgvector。传入 `embedding` 后 PostgreSQL 适配器按自身的混合策略执行，独立于控制台 `mode`。更换模型、地址或维度后需重新索引。工厂的底层 `rank` 仅处理已授权分段，不能用作公开检索接口。

## 费用、权限与排障

- 开启远程服务前，确认允许传出查询和可读段落，设置供应商配额。向量调用可能单独计费，未计入对话模型网关账单。即使正式模式为关键词，管理员显式选择向量或混合调试也能触发远程请求。
- 企业库先按租户和当前读者过滤。可读段落按每批最多 32 段编码，随后单独编码查询。无可读段落时不外呼。外呼前后复核授权，文档变更后无法通过旧缓存继续检索。已发送的文本无法撤回。
- 每个实例最多缓存 4096 个段落向量，按租户、文档 ID 和段落全文摘要复用。[更新文档](library-import.zh-CN.md)后相同的段落无需重复编码，引用始终使用当前版本与位置。查询不缓存。[断点恢复](recovery.zh-CN.md)重验检索时可能再次发生向量调用。旧向量可能留到被淘汰或进程退出。重启、扩容和并发冷启动会增加调用量，大库请使用持久化索引。
- `INVALID_INPUT` 时检查配置和查询。`MODEL_LIMIT` 表示供应商返回 429，`MODEL_UNAVAILABLE` 时排查地址、凭据和服务可用性，`INVALID_OUTPUT` 时检查响应契约及大小，`ABORTED` 时检查取消和超时。向量服务异常不会自动重试或退回关键词。
