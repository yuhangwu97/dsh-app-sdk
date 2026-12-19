# 接入 Dify 和 RAGFlow 知识库

在 Node.js 服务端创建适配器。每个实例绑定一个租户和数据集，沿用上游的入库、索引和检索配置。连接地址、密钥和授权回调由宿主配置。`who` 由服务端从已认证的会话解析。

```ts
import { difyKnowledge, ragflowKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const dify = difyKnowledge({
  ...difyServerConfig,
  tenant: 'support',
  authorize: (who) => access.canSearchKnowledge(who),
  allowDocument: (who, id) => access.canReadDifyDocument(who, id),
})

const ragflow = ragflowKnowledge({
  ...ragflowServerConfig,
  tenant: 'support',
  authorize: (who) => access.canSearchKnowledge(who),
  documentIds: (who) => access.listReadableRagflowDocuments(who),
  allowDocument: (who, id) => access.canReadRagflowDocument(who, id),
})

const difyPassages = await dify.search('退款需要多久？', who, 5)
const ragflowPassages = await ragflow.search('退款需要多久？', who, 5)
```

`difyServerConfig` 和 `ragflowServerConfig` 提供各自的 `baseURL`、`apiKey` 和 `datasetId`。`baseURL` 可包含反向代理前缀，末尾省略 API 版本路径。

- Dify 查询最多 250 个 Unicode 码点。超限时在发送前整条拒绝并返回 `INVALID_INPUT`。向 `difyKnowledge` 提供 `documentIds` 配置也会返回 `INVALID_INPUT`。`allowDocument` 在宿主收到上游结果后过滤文档。
- RAGFlow 的 `documentIds(who)` 可同步或异步返回该用户有权读取的原始文档 ID。每次最多接收 100 项，每个 ID 长度为 1 至 512 个 UTF-16 代码单元，首尾无空白，排除控制字符、格式字符和孤立代理项。SDK 校验后去重，再通过 `document_ids` 发送。首次解析为空、无效或抛错时以 `DENIED` 结束，查询不会发往 RAGFlow。省略回调时仍按数据集查询，可通过 `allowDocument` 过滤结果。
- RAGFlow 返回请求范围之外的文档时，SDK 报 `INVALID_OUTPUT`。返回结果前会重新读取文档范围，范围为空、无效或已撤销任一待返回文档的权限时，SDK 报 `DENIED`。
- 两种适配器都会核对租户，并在请求前与返回前执行 `authorize`。授权回调和上游读取共用超时限制，超时时报 `ABORTED`。上游重定向会被拒绝。
