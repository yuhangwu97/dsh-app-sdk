# Tenant gateway

[中文说明](#租户网关) · [OAuth 企业身份接入](enterprise-identity.md) · [Runnable example](../examples/tenant.mjs) · [Regression tests](../test/tenant.test.mjs)

Use this gateway in a trusted Node.js service. The caller supplies a session handle. The host maps that handle to an authenticated tenant and user. Bind models, allowed plugins, business tools and the knowledge adapter at startup. Keep all of these settings out of client payloads.

```ts
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const index = markdownKnowledge()
index.upsert({
  tenant: 'school', id: 'lab', revision: '1', readers: ['lin'],
  markdown: '# Lab handbook\nThe lab opens at 09:00.'
})

const gateway = createTenantGateway<string>({
  authenticate: session => sessionStore.validate(session),
  tenants: [{
    tenant: 'school',
    agent: { model: { apiKey: schoolModelKey }, maxModelCalls: 3 },
    knowledge: index,
    maxConcurrent: 2
  }]
})
const passages = await gateway.search(sessionId, 'lab', 3)
const result = await gateway.ask(sessionId, 'lab', 'When does the lab open?')
```

Supply your own `sessionStore`, `schoolModelKey` and `sessionId`. The session store must return `{ tenant, user }` or `null`, and support repeated checks. Use `gateway.run(sessionId, input, signal)` for ordinary Agent requests. Keep `ask` configurations read-only. The model can see every passage supplied and can request the configured tools. Prefer a separate gateway with no tools for pure document Q&A.

| Event | Outcome |
| --- | --- |
| Unknown tenant, failed authentication or session reassignment | `DENIED` |
| In-flight requests reach the configured limit | `TENANT_BUSY`, other tenants keep their slots |
| A passage disappears, changes or falls out of the visible results | `INSUFFICIENT_EVIDENCE` for the whole answer |
| No knowledge source | `NOT_CONFIGURED` |
| Model request budget exceeded | `MODEL_LIMIT` before forwarding another request |

The gateway checks identity before retrieval, before model dispatch, around host tool calls and before returning. During `ask` it rechecks every passage sent to the model, including uncited text. A custom search adapter must enforce both tenant and reader permissions, return stable identifiers and revisions, and provide consistent ordering. Adapters with `reload(ids, principal)` can recheck sources by ID, as in [the PostgreSQL adapter](postgres.md). For other adapters, a fresh search can reject an answer if rankings change. Access checks cannot recall data already sent. The host must enforce resource permissions at the data source and handle cancellation in its own calls.

`markdownKnowledge()` indexes ATX headings, paragraphs and fenced code in memory. Search matches normalized words and adjacent Han character pairs. A new document without `readers` is tenant-visible. An empty list grants access to nobody. To update, pass the current revision as the second argument of `upsert` and assign a fresh revision. Omitting `readers` on update preserves the restriction. Keep write methods in the trusted ingestion service. See [the update and deletion example](../examples/knowledge.mjs).

## Validate an answer against its citations

`validateAnswer` (introduced in `0.1.0-dev.11` and shipped in [`@yuhangwu97/dsh-app-sdk@0.1.0`](distribution.md)) adds an optional hook to the tenant configuration and to `askKnowledge` options. Older `dev.10` archives ignore it. Test the deployed build with an intentionally incorrect answer before relying on this policy.

For a service that must quote one approved policy paragraph verbatim, the host can use the following rule.

```ts
import type { TenantConfig } from '@yuhangwu97/dsh-app-sdk/gateway'

const validateAnswer: TenantConfig['validateAnswer'] = ({ answer, citations }) =>
  citations.length === 1 &&
  citations[0].id === 'returns#p1' &&
  citations[0].text === answer
```

Set `validateAnswer` on that tenant alongside `knowledge`. A response saying “30 days” fails if the cited paragraph says “7 days”. This deliberately strict rule also rejects paraphrases. Choose a rule appropriate for your business.

The trusted callback receives `{ principal, query, question, answer, citations, signal }`. Citations are read-only, deduplicated snapshots of the cited passages with ID, revision and text. Only a synchronous or asynchronous `true` passes. An exception or any other value produces `INSUFFICIENT_EVIDENCE`. Honor the optional cancellation signal and keep the callback free of side effects. The SDK rechecks **all** supplied passages before validation and again after acceptance. Public citations still contain only ID and revision. Without a validator, the SDK checks sources but makes no factual assessment.

The built-in Markdown index can reload up to 50 passages by ID under the current tenant and reader permissions. This avoids a full search on each recheck. A custom wrapper that adds access rules to `search` must enforce those rules in `reload` as well, or omit `reload` to repeat the search.

## Recheck operation grants

`authorizeOperation` (introduced in `0.1.0-dev.11` and shipped in `0.1.0`) adds per-operation authorization to each tenant's configuration. Older `dev.10` packages predate this check and ignore the extra property. Verify the deployed version and test a denied request before relying on the check.

```ts
const gateway = createTenantGateway<string>({
  authenticate: token => sessionStore.validate(token),
  tenants: [{
    tenant: 'school',
    agent: { model: { apiKey: schoolModelKey } },
    knowledge: index,
    authorizeOperation: ({ tenant, user }, operation) =>
      grants.hasPermission(tenant, user, operation)
  }]
})
```

Provide a server-side `grants` service. Key grants by tenant, user and the exact route operation (`run`, `team`, `chat`, `search`, `ask` or `sync`). When configured, the hook must return or resolve to boolean `true`. Any other value or an exception gives `DENIED`. It runs before quota consumption and at subsequent session checks, including the final response check. Keep it side-effect free. Revocation can suppress a result but cannot undo a completed write. Quota already spent is retained. Omitting the hook preserves existing access behavior.

An `ask` grant lets the model read authorized passages even if direct `search` is denied. Apply document ACLs, ingestion rules and business tool permissions independently. See [operation and revocation tests](../test/tenant-controls.test.mjs).

## Local isolation checks

The 2026-12-13 local regression passed 21 PostgreSQL 16.16 and pgvector integration cases using a fresh temporary database. A two-worker check covered separate PID, network and mount namespaces, read-only roots, rejection of the other tenant’s credential, read/write permissions and answers with citations. It reused a dev.8 image, then repeated the checks with the current compiled code and missing runtime dependencies mounted read-only. The deployment image for a customer environment still needs its own isolation and recovery tests.

## Before serving different customers

This preview supports tests within a single trust domain. Temporary directories, per-run tokens and process-local limits do not isolate the filesystem or network. Plugins run code under the worker's OS identity and can access its temporary capabilities. A timed-out tool can keep running if the host ignores cancellation.

- Isolate customer workers with separate identities, credentials, storage, network egress policies and resource limits. Audit every plugin and its dependencies.
- Enforce access in persistent storage. Test concurrent session changes, document deletion, cache invalidation and recovery from backup across replicas.
- Add distributed quotas, request timeouts, usage accounting, log redaction and audit trails. Validate these with real deployment identities under load.

## 租户网关

业务服务只接收会话凭据。`authenticate` 必须在服务端核验有效期、撤销状态和租户归属，失败返回 `null`。按租户固定模型、插件、工具与知识源，禁止从请求体覆盖这些配置。可直接运行 [示例](../examples/tenant.mjs) 检查同名用户和同名文档，以及注销后拒绝读取。

[`@yuhangwu97/dsh-app-sdk@0.1.0`](distribution.md#中文说明)（自 `dev.11` 起）支持按租户配置 `authorizeOperation(principal, operation)`，用法见上方示例。旧版 `dev.10` 安装包会忽略这个新字段，部署后应核对版本并测试拒绝场景。权限服务按租户、用户和具体操作（`run`、`team`、`chat`、`search`、`ask`、`sync`）查询当前授权。配置后只接受布尔值 `true`，其他返回值和异常均按 `DENIED` 处理。省略该回调时保留既有行为。

网关在扣减配额前、请求中的会话复核点和返回前检查操作权限，回调应无副作用。执行中撤权可阻止返回结果，无法撤销已完成的写入，已扣额度也不会退回。允许 `ask` 即使禁止直接 `search`，模型仍能读取已授权片段。文档可见范围、知识写入和工具调用须分别授权。

`search` 只检索，`run` 运行 Agent，`ask` 将检索片段交给模型生成带引用的回答。网关在检索、转发模型请求、业务工具调用及返回结果等环节复核身份。问答期间复查所有送给模型的片段，包括未引用的片段。权限撤销、片段版本或正文变化、重新检索导致原片段查不到，都会使本轮回答失败。支持 `reload` 的知识源可直接按段落 ID 回查，避免反复计算查询向量。已经发送给供应商的数据无法追回。每次查询仍需在存储层按租户和读者授权。

`markdownKnowledge()` 是进程内索引。新增时省略 `readers` 表示租户内可见，空数组表示无人可读。更新需同时提供旧版本和新的版本号，省略读者会沿用原权限。文档增删仅交给宿主的可信写入服务。[示例](../examples/knowledge.mjs) 包含按标题分段、中文搜索、更新和删除。按 ID 回查时最多读取 50 个片段，每次按当前租户及读者权限过滤。自定义适配器如在 `search` 中增加授权规则，也应在 `reload` 实施相同检查，或省略该方法并重新检索。

`0.1.0`（自 `dev.11` 起）支持为租户的 `ask` 或直接调用的 `askKnowledge` 配置 [`validateAnswer`](#validate-an-answer-against-its-citations)。旧版 `dev.10` 安装包会忽略该字段。上面的示例仅接受逐字引用指定退货政策的回答，原文写 7 天时会拒绝 30 天，也会拒绝改写。服务端回调收到身份、查询词、问题、候选答案、去重后的只读引用原文及可选取消信号。仅返回或异步解析为布尔值 `true` 时通过，其他返回值和异常均产生 `INSUFFICIENT_EVIDENCE`。回调执行前和通过后都会复核全部片段，包括未引用的片段。公开回执仍只含答案和引用的 ID、版本。省略回调时不评判答案的事实准确性。

每个网关实例对每个租户默认允许 2 个在途请求，超过返回 `TENANT_BUSY`。业务工具必须自行处理取消。临时目录和令牌尚不能隔离文件系统与网络。插件有权使用子进程能访问的资源。预览阶段仅限同一信任域试用。多客户上线前还需验证独立运行身份、存储及网络隔离、跨实例配额、凭据轮换、日志脱敏、故障恢复和高并发撤权。

## Admission and outcomes / 配额与请求记录

A tenant can define a shared [quota](quota.md) and an optional `onAudit` observer. The gateway checks local concurrency before consuming shared quota. It verifies the session again after waiting for the store. Every operation mapped to the tenant produces one outcome, including requests rejected for overload. The observer receives a random request ID, operation, duration in milliseconds and a status of `succeeded`, `failed`, `denied`, `cancelled` or `throttled`. The event describes the gateway operation only. It cannot confirm delivery to the caller. Requests that never resolved to a configured tenant have no tenant event.

The observer runs on a best-effort basis. A failed callback does not change the gateway response. Use an independent durable audit log for decisions with business consequences.

可在租户配置中同时设置 `quota` 和 `onAudit`。先检查单实例并发，再扣减共享额度，等待存储后重新验证登录会话。已匹配到租户的每次网关操作都会生成一条结果事件，包括限流。事件仅含随机请求标识、操作名、耗时和状态，不记录会话凭证、用户、问题、模型答复或文档内容。无法识别租户的请求不会触发租户回调。回调失败不影响请求，关键审批记录应由业务端独立持久化。

2026-12-13 在临时 PostgreSQL 16.16 与 pgvector 实例完成 21 项集成检查。双租户隔离检查覆盖进程、网络和挂载命名空间、只读根目录、跨租户凭证拒绝、读写权限与带引用问答。先复用 dev.8 本地镜像，再以只读挂载本轮编译代码与缺少的运行依赖复验。客户生产镜像及其环境仍需单独验证隔离与恢复。

## Measure runtime overhead / 运行时开销

After building, run `node scripts/benchmark-gateway.mjs`. Each path gets one warm-up and seven serial measurements with a fixed local answer. The gateway and team check the actual first tool inventory inline for runs without plugins. Plugin runs retain their separate capability and context check. Each run has its own worker and access checks. Measure provider latency, remote authentication, retrieval and concurrency separately before sizing a deployment.

构建后执行 `node scripts/benchmark-gateway.mjs`。脚本使用本地固定回答，每条路径预热一次后串行测量七次。网关和团队在未配置插件时直接检查首次模型请求携带的工具清单。启用插件后仍单独检查能力和上下文。每次执行保留独立进程和权限复核。部署前还需测量真实模型、远程鉴权、检索及并发负载。
