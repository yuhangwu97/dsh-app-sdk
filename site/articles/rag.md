客服问「订单 A42 还有几天可以退？」政策保存在 Dify，签收日期归订单系统管。如果客服在等待回复时失去了政策的阅读权限，已经写好的草稿还能发出去吗？我们用这个问题串起检索、授权和引用复核。

## 拆开检索词和客户问题

在[售后集成示例](../../examples/integrations.mjs)里，宿主先核验业务会话，用当前租户绑定的知识库检索。一次问答有两个不同的输入。

```js
const result = await gateway.ask(
  session,
  'returns',
  'How many days remain for order A42?',
)
```

检索服务只收到关键词 `returns`。模型会看到具体问题和允许阅读的段落。经过单独授权，订单工具查到签收已过 3 天。模型拿到的是天数，客户地址留在订单系统与工具处理层。最后，计算器插件用 7 天的退货期限减去 3 天，草稿给出「还剩 4 天」。

这条路径不用搬迁索引。原平台继续负责文档更新、切分和排序，SDK 通过只读适配器取回段落。Go 与 Python 应用仍可携带业务会话调用同一个网关。

## 在宿主端接入已有数据集

以下函数放在 Node.js 服务端。由应用注入租户配置和查询当前权限的 `acl`，将返回值赋给该租户的 `knowledge`。每个适配器绑定一个租户和一个数据集。

```js
import { difyKnowledge, ragflowKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

function connectPolicy(config, acl) {
  const { provider, tenant, baseURL, apiKey, datasetId } = config
  if (provider !== 'dify' && provider !== 'ragflow') {
    throw new Error('Unsupported provider')
  }
  const connect = provider === 'dify' ? difyKnowledge : ragflowKnowledge
  return connect({
    tenant, baseURL, apiKey, datasetId,
    authorize: who => acl.canSearch(who, datasetId),
    allowDocument: (who, id) => acl.canRead(who, datasetId, id),
  })
}
```

`baseURL` 填服务根地址，可含代理前缀。SDK 会追加请求路径。地址、密钥和数据集均由宿主指定。

| 接入点 | Dify 内部知识库 | RAGFlow |
| --- | --- | --- |
| 请求路径 | `/v1/datasets/{datasetId}/retrieve` | `/api/v1/retrieval` |
| 召回范围 | 使用知识库保存的检索配置 | 单个数据集第一页，`page_size` 取调用方指定的上限 |
| 正文来源 | `segment.content`，有非空答案时另起一行拼接 `answer` | 取同一数据集的 `chunk.content`，忽略高亮字段 |

适配器在发送请求前和返回结果前调用 `authorize`。中间用 `allowDocument` 检查原始文档 ID。同一次检索中，一份文档的多个片段共享一次权限判断。省略这项检查意味着获准检索的用户能看整个数据集。

**为什么设了 5 条却只返回 1 条？** 如果上游只给出 5 个候选，其中 4 个来自受限文档，过滤后就剩 1 个。SDK 保留原排序，不自动翻页。由于过滤发生在宿主收到候选之后，先把服务密钥的可读范围缩到业务所需的数据集。

## 给一条引用做复核

[本地用例](../../test/integrations.test.mjs)中，模拟 Dify 服务先返回内部员工政策，再返回用户可读的退货条款。模型只能看到第二条。它在本次请求中的编号是 `1`，宿主把这个编号换回可追溯的来源。

```json
{
  "id": "dify:handbook:returns#window",
  "revision": "sha256:8be12113c6872165cd0cfbd6dcd2e399301262db6de748d0aa0319f976fbd2f6"
}
```

`handbook` 是数据集，`returns` 是文档，`window` 是片段。远程适配器对最终段落文本计算 SHA-256。只改相似度分数，`revision` 不变。把条款从 7 天改为 10 天，即使片段 ID 保持不变，哈希也会变化。业务端可用 `ragDocumentId(id)` 取回原始文档 ID，打开原文前仍须鉴权。

[问答实现](../../src/knowledge/answer.ts)会在返回草稿前核对模型看过的**全部片段**。模型可能受没有标注引用的文字影响。只要其中一段消失，或其 `id`、`revision`、`text` 无法同时匹配，SDK 就会报 `INSUFFICIENT_EVIDENCE`。在示例中，如果查询订单时撤销文档权限，网关还会在下一轮模型调用前拦下请求。已经发送给模型的内容无法收回。

### 内部检索服务如何减少重复搜索

自研 RAG 可以实现 [Knowledge 接口](../../src/contracts/knowledge.ts)。`search(query, who, limit)` 返回当前用户有权查看的 `{ id, revision, text }` 列表。片段 ID 要稳定，正文更新时同步更新版本。

如果检索排名波动较大，原片段即使没变也可能掉出前几名。可实现 `reload(ids, who)`，按片段 ID 读取当前版本并重新核验权限。缺少这个方法时，SDK 会重复原查询。内置 Dify 和 RAGFlow 适配器走重复检索路径，估算问答延迟和配额时要计入复核请求。

## 在本机复现，再接真实实例

在源码仓库根目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。以下用例无需模型密钥或客户数据。

```sh
npm ci --ignore-scripts
npm run build
node --test test/rag.test.mjs test/integrations.test.mjs
```

重点核对三种结果。正常查询应返回 4 天及对应引用。无权检索数据集时，应得到 `DENIED`，检索服务收不到请求。生成期间条款更新或文档被隐藏时，旧草稿应被拦下。

上述测试使用本地 HTTP 模拟服务。售后流程运行了 DSH、内存连接的 MCP 工具、计算器插件和脚本模型。RAGFlow 由单独的协议用例覆盖。

接真实实例时，按[部署验收配置](../../docs/rag.md)在服务端注入 `DSH_RAG_*` 变量，指定一条获准发送的查询和预期文档的**原始 ID**，运行 `npm run test:rag:live`。这个命令用合成身份做一次检索。通过后，还应使用真实业务会话复测可读、不可读、撤权和内容更新四种情况，再开放问答。
