# Query an existing Dify or RAGFlow dataset

[中文说明](#中文说明) · [Tenant gateway](tenant-gateway.md) · [Retrieval evaluation](retrieval.md) · [Protocol tests](../test/rag.test.mjs)

Use `difyKnowledge` or `ragflowKnowledge` in the Node.js host to search one existing dataset without importing or re-embedding its documents. Both implement the SDK's read-only `Knowledge` interface. The provider keeps its search engine, ingestion pipeline and ranking policy.

## Try a read with one allowed document

Build the SDK from source. Save this example as `check-rag.mjs` in the repository root. Configure the four environment variables on the server, choose a known document and run `node check-rag.mjs`. The sample calls the retrieval service only. It prints identifiers and hashes, which can also be sensitive.

```js
import { difyKnowledge, ragflowKnowledge, ragDocumentId } from '@yuhangwu97/dsh-app-sdk/knowledge'

function required(name) {
  const value = process.env[name]
  if (!value) throw Error('Missing ' + name)
  return value
}

const expected = required('RAG_DOCUMENT_ID')
const options = {
  baseURL: required('RAG_BASE_URL'),
  apiKey: required('RAG_API_KEY'),
  datasetId: required('RAG_DATASET_ID'),
  tenant: 'store',
  authorize: who => who.tenant === 'store' && who.user === 'lin',
  allowDocument: (who, documentId) => who.user === 'lin' && documentId === expected,
}

const knowledge = difyKnowledge(options) // For RAGFlow use ragflowKnowledge(options)
const hits = await knowledge.search('return policy', { tenant: 'store', user: 'lin' }, 5)
console.log(hits.map(({ id, revision }) => ({ id, documentId: ragDocumentId(id), revision })))
```

Replace the sample identities and policy with current permissions from your application. Bind `knowledge` to the matching tenant in [createTenantGateway](tenant-gateway.md). Business services can use the existing `/v1/search` and `/v1/ask` routes. A search sends the query to the provider. An answer can also send selected passages to the configured model. Review both data flows.

## Provider contracts

Set `baseURL` to the service root, for example `https://intranet.example/knowledge`. The SDK preserves proxy prefixes and appends the API path. Keep the version suffix out of the base URL.

| Adapter | Request | Supported evidence |
| --- | --- | --- |
| [Dify](https://docs.dify.ai/en/api-reference/knowledge-bases/retrieve-chunks-from-a-knowledge-base-test-retrieval) | `POST /v1/datasets/{datasetId}/retrieve` with `query` | Internal datasets with `records[].segment`, including `id`, `document_id` and `content`. A nonblank Q&A `answer` is appended on a new line. |
| [RAGFlow](https://ragflow.io/docs/http_api_reference#retrieve-chunks) | `POST /api/v1/retrieval` with `question`, one `dataset_ids` entry, `page: 1`, `page_size: limit` and `include_knowledge_compilation: false` | `code: 0` and `data.chunks[]` with matching `dataset_id`, `document_id`, `id` and `content`. Highlights and aggregate metadata are ignored. |

Dify uses the saved retrieval configuration. Its configured top K may be smaller than the SDK limit. External Dify records without segment IDs are unsupported. RAGFlow limits the first result page and excludes compiled knowledge by request. Check whether your installed version honors that flag. Both adapters preserve order, filter documents and cap the result to 1–50 passages, five by default. Filtering may leave fewer passages or none. No additional page is fetched.

## Access and failure behavior

- Use server-held Bearer credentials with the narrowest available access. Dify needs a [knowledge base API key](https://docs.dify.ai/en/api-reference/guides/get-started). Never let callers choose the endpoint, dataset, tenant or service key. Use HTTPS. HTTP works by default on `localhost`, `127.0.0.1` and `[::1]`. Setting `allowInsecureHttp: true` explicitly allows plaintext HTTP elsewhere. Only use it on an appropriately protected network. Redirects are rejected.
- Each instance pins a tenant. `authorize(who)` must return true before the request and before results leave the adapter. `allowDocument(who, documentId)` receives the raw document ID once per distinct document considered in that search. False hides it. Omit this callback only when every authorized user can read all documents. Both callbacks can be asynchronous. A thrown error or non-boolean decision denies the request. Filtering happens in the trusted host after retrieval, so restrict the service credential and the upstream dataset as well.
- The source ID is `provider:datasetId:encodedDocumentId#encodedChunkId`. It exposes identifiers. `ragDocumentId(id)` decodes a canonical ID and grants no permission. Revisions are SHA-256 hashes of the returned text. The SDK checks every passage supplied to the model before returning an answer. By default it repeats the search, so changes to permissions, content or ranking can invalidate the evidence. Account for revalidation requests in latency and quota estimates.
- Defaults are `timeoutMs: 10000` per search and `maxResponseBytes: 2097152` (maximum 16 MiB). The deadline includes authorization and reading the body. Host callbacks should enforce their own timeouts because the SDK cannot stop their internal work. RAGFlow accepts up to 16,384 UTF-16 units. Dify queries must also fit 250 Unicode code points. For RAGFlow, supply a server-side `documentIds(who)` callback to limit the request to 1–100 authorized documents. An empty list denies the request. Each response may contain up to 1,000 records.
- Access failures yield `DENIED`, timeouts `ABORTED`, and network or HTTP failures `RUNTIME_FAILED`. Invalid JSON, unexpected response shape, duplicate source IDs and mismatched datasets yield `INVALID_OUTPUT`. The SDK returns no provider error text or partial batch.

After building, run `node --test test/rag.test.mjs` for local HTTP fixtures. These tests cover request and response contracts. Verify your own deployment separately with a known document, a restricted document, a revoked session and an edited passage before enabling answers.

## Reload evidence by ID

Add `reloadPassages` to the server options if your host can read the current visible passages from the same source by exact ID. In this example `readCurrentVisiblePassages` is your host function. Use the same option with `ragflowKnowledge`.

```js
const knowledge = difyKnowledge({
  ...options,
  reloadPassages: (sources, who, signal) => readCurrentVisiblePassages(sources, who, signal),
})
```

- The callback receives the authenticated principal, an abort signal, and at most 50 distinct references with `id`, `provider`, `datasetId`, `documentId` and `chunkId`. The SDK validates the canonical IDs and pins the provider and dataset before the call. The adapter's API key stays in the adapter. Implement the read against a trusted source for the same dataset and apply its current visibility rules, including segment withdrawal. Read fresh content and permissions for every call. Pass the abort signal to your read and bound its time and response size at the source.
- Return one `{ id, text }` per requested passage in any order. Use the original canonical `id` and the exact UTF-8 text that search would expose, including the newline and nonblank answer for Dify Q&A. The SDK computes `revision` from that text. Extra fields, including a supplied `revision`, are rejected.
- The SDK checks the tenant, `authorize`, `allowDocument` and any RAGFlow `documentIds` scope before and after the read. The same `timeoutMs` applies to the whole batch and `maxResponseBytes` caps its UTF-8 JSON size. Missing, withdrawn, duplicate, unexpected and malformed rows block the batch. Callback failures also block revalidation.

When configured, this callback powers `Knowledge.reload` for answer and [protected history](app-presets.md) revalidation. Pass the adapter instance to the knowledge registry. A wrapper that adds access rules to `search` must enforce them for `reload` too. The SDK still compares the current passages with the saved evidence and checks the history source binding. Changes in search ranking alone no longer invalidate a passage that remains visible and unchanged. With the callback omitted, revalidation continues to replay the original search where the query is available. A failed ID reload never triggers a search. Older evidence can use the callback when its binding and exact passages still match. Removing it can make history unavailable when the original query cannot be replayed.

## 中文说明

在 Node.js 宿主中用 `difyKnowledge` 或 `ragflowKnowledge` 直接检索一个已有数据集，保留原系统的入库、向量化与排序配置。适配器只提供读取能力。业务服务仍通过网关的 `/v1/search` 和 `/v1/ask` 调用。

### 先查一份已授权的资料

构建 SDK 后，把文首代码保存为仓库根目录的 `check-rag.mjs`。在服务端配置 `RAG_BASE_URL`、`RAG_API_KEY`、`RAG_DATASET_ID`、`RAG_DOCUMENT_ID`。最后一项填允许测试的原始文档 ID。根据服务选择适配器，把查询词换成这份资料里的关键词，运行 `node check-rag.mjs`。示例仅发起检索，输出来源标识、文档 ID 和内容哈希。请按敏感数据要求处理这些输出。

- `baseURL` 填服务根地址，可带反向代理前缀，例如 `https://intranet.example/knowledge`。SDK 自动追加 API 路径。默认只允许 HTTPS 及本机 `localhost`、`127.0.0.1`、`[::1]` 的 HTTP。内网确需明文 HTTP 时显式设置 `allowInsecureHttp: true`，密钥和数据会以明文传输。适配器拒绝重定向。
- [Studio 生产配置](studio-deploy.zh-CN.md#用已有-dify-或-ragflow-数据集发布制度问答)支持按应用选择来源。[服务端适配器](knowledge-providers.zh-CN.md)支持在 RAGFlow 请求前注入获准的文档集合，并在检索后复核。Dify 查询上限为 250 个 Unicode 码点，超出直接拒绝。
- [Dify 内部知识库](https://docs.dify.ai/en/api-reference/knowledge-bases/retrieve-chunks-from-a-knowledge-base-test-retrieval)使用知识库密钥。请求只发送查询词，沿用已配置的召回条数。要求结果包含段落及文档 ID，问答段落会拼接非空答案。缺少段落标识的外部知识库格式暂不支持。
- [RAGFlow](https://ragflow.io/docs/http_api_reference#retrieve-chunks)请求单个数据集第一页的原始片段，要求返回匹配的数据集 ID。请确认部署版本支持关闭知识编译结果。两种适配器都保留原排序，过滤后最多返回指定数量，默认 5 条，可设 1 到 50 条。权限过滤后结果可能不足，SDK 不会自动翻页。

### 接入业务权限

给每个租户配置独立适配器，在[租户网关](tenant-gateway.md#租户网关)绑定对应的 `knowledge`。服务地址、访问密钥和数据集由宿主固定，客户端只持有业务会话。上游会收到查询词，调用问答时模型也可能收到已授权的片段。上线前核对数据流向。

`authorize(who)` 必填，在发送查询前和返回结果前检查身份。可选的 `allowDocument(who, documentId)` 对每次检索涉及的文档逐一判断，返回 false 时隐藏该文档。省略它意味着已授权的用户可读整个数据集。两者都支持异步，抛错或未返回布尔值时拒绝请求。文档过滤发生在检索之后，宿主可能已经收到受限原文，应同时收窄上游密钥权限。

来源 ID 包含服务类型、数据集、文档和片段标识。`ragDocumentId(id)` 解码原始文档 ID，读取原文仍须单独鉴权。`revision` 由返回文本的 SHA-256 哈希生成。问答会核对模型见过的所有片段，默认重跑原检索，权限撤销、内容修改或排名变化都可能导致证据失效。容量规划应计入复核请求。

默认每次检索限时 10 秒，响应上限 2 MiB，可通过 `timeoutMs` 和 `maxResponseBytes` 调整。超时、非成功响应、文档标识不符、重复来源和格式错误均会报错，错误信息隐藏底层响应。构建后运行 `node --test test/rag.test.mjs` 可执行本机 HTTP 模拟测试。测试只核对协议。请在自己的 Dify 或 RAGFlow 实例上复测允许访问、无权访问、撤权和内容更新四种情况。

### 按来源 ID 批量复核

如果宿主能按片段 ID 从同一来源读取当前可见正文，参照[最小示例](#reload-evidence-by-id)给 `difyKnowledge` 或 `ragflowKnowledge` 加上 `reloadPassages`。示例中的 `readCurrentVisiblePassages` 由宿主实现。

- 回调获得当前主体、中止信号和最多 50 个互不重复的来源引用。SDK 在调用前校验 `id`、`provider`、`datasetId`、`documentId` 和 `chunkId`，适配器密钥不传给回调。宿主每次从可信来源读取即时正文和权限，按来源规则排除停用或已撤权的片段。在读取端设置超时和响应大小限制，并传递中止信号。
- 每个请求片段返回一条 `{ id, text }`，顺序不限。`id` 使用请求中的规范来源 ID，`text` 与搜索公开的正文完全一致。Dify 问答片段有非空答案时，正文后接一个换行和原答案。SDK 用正文计算 `revision`，额外字段（含回调传入的 `revision`）会被拒绝。
- SDK 在读取前后检查租户、`authorize`、`allowDocument` 和配置的 RAGFlow `documentIds` 范围。整批复用 `timeoutMs`，并按 UTF-8 JSON 大小执行 `maxResponseBytes`。缺失、撤回、重复、额外或格式错误的结果，以及回调失败，都会阻断复核。

配置后，问答和[受保护历史](app-presets.md)通过 `Knowledge.reload` 按 ID 复核。请将适配器实例交给知识来源注册表。如果包装层给 `search` 增加了访问规则，`reload` 也须执行这些规则。历史仍要求来源绑定和证据一致。片段保持可见且正文未变时，排名变动不会影响复核。原有证据只要来源绑定和片段匹配，也可使用此回调。未配置时沿用原检索复核，且需有可用的原查询。按 ID 读取失败时整批报错。移除回调后，原查询无法重放的历史可能无法打开。

## Check a deployment / 实例验收

Use an approved test dataset with a known query and document. The live checker uses its own `DSH_RAG_*` settings. Inject the API key through a server-side secret store and export the other variables before running the command from a source checkout with dependencies installed.

请选用已批准的测试数据集、一条已知查询和对应的原始文档 ID。验收命令单独读取下列 `DSH_RAG_*` 环境变量。通过服务端密钥管理工具注入访问密钥，在已安装依赖的源码仓库根目录执行命令。

| Variable | Setting | 配置 |
| --- | --- | --- |
| `DSH_RAG_PROVIDER` | `dify`, `ragflow` or `custom` | 选择服务 |
| `DSH_RAG_BASE_URL` | Service root, or full retrieval URL for `custom` | 服务根地址，自建服务填完整 URL |
| `DSH_RAG_DATASET` | Dataset ID | 知识库或数据集 ID |
| `DSH_RAG_API_KEY` | Server-held API key | 仅保存在服务端的密钥 |
| `DSH_RAG_QUERY` | A test question suitable for sending upstream | 允许发送到检索服务的测试问题 |
| `DSH_RAG_EXPECTED_DOCUMENT` | Exact upstream document ID | 预期文档的原始 ID，不能填片段或引用 ID |
| `DSH_RAG_EXPECTED_REVISION` | Optional `sha256:` plus 64 lowercase hex digits for one expected passage | 可选。预期文档中一段已核准原文的摘要 |
| `DSH_RAG_ALLOW_HTTP` | Optional. Set to `1` only for approved plaintext HTTP outside loopback. | 可选。仅在允许非回环明文 HTTP 时设为 `1` |

```sh
npm run test:rag:live
```

The source command also reads `.env.local` if present. With the SDK installed as a dependency, export the variables and run the packaged checker directly. 源码命令也会读取本地已有的 `.env.local`。在已安装 SDK 的项目中，先导出环境变量，再直接运行包内脚本。

```sh
node node_modules/@yuhangwu97/dsh-app-sdk/scripts/check-rag.mjs
```

To collect one JSON report on standard output, use the following command after building. Use it in place of the text command above. Each configured run can incur one upstream retrieval charge.

构建后可改用以下命令，将单份 JSON 报告写到标准输出。与上面的文本命令二选一。每次运行最多发起一次上游检索，可能产生费用。

```sh
node --env-file-if-exists=.env.local scripts/check-rag.mjs --json
```

- Require exit status zero and `passed: true`. The default text output stays `PASS dify retrieval` , `PASS ragflow retrieval` or `PASS custom retrieval`. On failure the checker exits with status 1. JSON includes the provider name if recognized, UTC start time, elapsed milliseconds, checks attempted, and a fixed error code and missing variable names when applicable. It omits addresses, keys, queries, identifiers, content and hashes.
- `scope: retrieval` checks the response from the configured endpoint. The host permits only the expected document and checks every returned citation ID. Other candidates may still reach the host. To check edited content, optionally supply the revision of one expected passage from a trusted reference. At least one of the first five permitted passages must match. Hash the exact UTF-8 text without adding a trailing newline. For Dify Q&A with a nonblank answer, hash the content followed by a newline and the answer. The revision and expected document ID stay local.
- `scope: host` checks synthetic access rules in the SDK. An unlisted user is denied before sending a query. The checker observes a second authorization after the expected document passes filtering, withdraws the reader grant and confirms that a new search is denied locally. It makes no provider-side permission changes. Verify actual end-user identities, provider access controls and model answers separately.

验收时同时检查退出码 0 和 `passed: true`。默认文本输出保持 `PASS dify retrieval` 、`PASS ragflow retrieval` 或 `PASS custom retrieval`。失败退出码为 1。报告只记录已识别的服务类型、UTC 开始时间、耗时、检查结果及必要的固定错误码和缺失变量名。不会输出地址、密钥、查询、标识、原文或摘要。

- `retrieval` 核对配置端点返回的结果。宿主只放行预期文档，逐条核对引用。其他候选仍可能到达宿主。资料更新后，可用独立核准的一段原文预先计算 `DSH_RAG_EXPECTED_REVISION`，要求返回的至多五段中至少一段匹配。按实际 UTF-8 文本计算 SHA-256，不额外添加行尾换行。Dify 问答有非空回答时，按正文、一个换行符及回答拼接后计算。预期文档 ID 和摘要只在本地比对。
- `host` 验证合成身份的本地授权。未获授权的用户在发出查询前即被拒绝。匹配预期文档后检查适配器是否复核访问权，再撤销读者权限并确认后续读取被本地拒绝。检查不会修改服务端权限。真实用户身份、服务端权限和模型答案仍须单独验收。日常回归的 [HTTP 模拟测试](../test/rag-live.test.mjs) 仅使用本机回环服务。

## Enterprise HTTP and federated retrieval

From the source build for 0.15.0, use `customRagKnowledge` with the full HTTPS retrieval URL. Plain HTTP is permitted on loopback for local validation. The server receives a Bearer key and a POST JSON body with `query`, `dataset_id`, `limit`, `tenant` and `user`. Treat the principal fields as trusted only after authenticating the SDK host. Return HTTP 200 with JSON, including the exact dataset even for zero hits.

```json
{"dataset_id":"handbooks","hits":[{"id":"returns-1","document_id":"returns","content":"Returns are accepted within 30 days."}]}
```

An existing endpoint with a different schema can use a server-side translation route. Supply an `authorize` callback and, when users have narrower access than the dataset, an `allowDocument` callback. Search permissions are checked on the SDK host. The enterprise RAG service should also enforce upstream access using the authenticated caller and principal.

```ts
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { customRagKnowledge, difyKnowledge, ragflowKnowledge, unifiedKnowledge }
  from '@yuhangwu97/dsh-app-sdk/knowledge'

const knowledge = unifiedKnowledge({
  tenant: 'alpha',
  local: markdownKnowledge(),
  sources: [difyKnowledge(difyConfig), ragflowKnowledge(ragflowConfig), customRagKnowledge(httpConfig)],
})
```

All three configurations must use the same tenant as the composite. Search accepts an optional fourth `signal?: AbortSignal` parameter (`knowledge.search(query, who, limit, signal)`), combining caller cancellation with each RAG adapter's `timeoutMs` via `AbortSignal.any`. By default, `unifiedKnowledge` interleaves results by rank in source order (`merge: 'round-robin'`), with the local index first, and fails the whole query if any source fails (`onSourceError: 'fail'`). You can opt into Reciprocal Rank Fusion (`merge: 'rrf'`, scoring `1 / (60 + rank + 1)` with first-seen tie-breaking), a host-injected `rerank(query, passages, who, signal)` callback (fail-closed `INVALID_OUTPUT` if any returned passage is invented, mutated, or duplicated; bounded by `limit`), and `onSourceError: 'degrade'` with `onDegraded({ ref, code })` to tolerate transient upstream errors while still failing closed on `DENIED`, `INVALID_INPUT`, `INVALID_OUTPUT`, caller abort, or when all sources fail. Identical citations from unnamed sources are deduplicated. If two instances reuse dataset or document IDs, pass each as `{ ref: "stable-source-name", knowledge: adapter }`. Named citations use `federated:<ref>:<original-passage-id>`, so callers can show which instance returned a passage. To call `ragDocumentId` on a remote citation, pass the original passage ID after the source prefix. The optional local index remains writable through the normal sync APIs. Provider documents stay in their source systems.

企业自建 RAG 可以配置完整的检索 URL。多源组合支持透传取消信号 `signal`、可选的 `merge: 'rrf'` 倒数排名融合、宿主注入的 `rerank`（严格校验证据不被篡改或编造），以及 `onSourceError: 'degrade'` 瞬态故障降级（鉴权/校验错误、调用方主动取消或全部来源失败仍严格报错）。只有本地索引接收 SDK 同步写入。工作台配置见 [Studio 私有部署](studio-deploy.md#external-knowledge)。
