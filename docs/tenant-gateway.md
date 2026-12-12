# Tenant gateway

[中文说明](#租户网关) · [Runnable example](../examples/tenant.mjs) · [Regression tests](../test/tenant.test.mjs)

Use this gateway in a trusted Node.js service. The caller supplies a session handle. The host maps that handle to an authenticated tenant and user. Bind models, allowed plugins, business tools and the knowledge adapter at startup. Keep all of these settings out of client payloads.

```ts
import { createTenantGateway, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'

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

## Before serving different customers

This preview supports tests within a single trust domain. Temporary directories, per-run tokens and process-local limits do not isolate the filesystem or network. Plugins run code under the worker's OS identity and can access its temporary capabilities. A timed-out tool can keep running if the host ignores cancellation.

- Isolate customer workers with separate identities, credentials, storage, network egress policies and resource limits. Audit every plugin and its dependencies.
- Enforce access in persistent storage. Test concurrent session changes, document deletion, cache invalidation and recovery from backup across replicas.
- Add distributed quotas, request timeouts, usage accounting, log redaction and audit trails. Validate these with real deployment identities under load.

## 租户网关

业务服务只接收会话凭据。`authenticate` 必须在服务端核验有效期、撤销状态和租户归属，失败返回 `null`。按租户固定模型、插件、工具与知识源，禁止从请求体覆盖这些配置。可直接运行 [示例](../examples/tenant.mjs) 检查同名用户和同名文档，以及注销后拒绝读取。

`search` 只检索，`run` 运行 Agent，`ask` 将检索片段交给模型生成带引用的回答。网关在检索、转发模型请求、业务工具调用及返回结果等环节复核身份。问答期间复查所有送给模型的片段，包括未引用的片段。权限撤销、片段版本或正文变化、重新检索导致原片段查不到，都会使本轮回答失败。支持 `reload` 的知识源可直接按段落 ID 回查，避免反复计算查询向量。已经发送给供应商的数据无法追回。每次查询仍需在存储层按租户和读者授权。

`markdownKnowledge()` 是进程内索引。新增时省略 `readers` 表示租户内可见，空数组表示无人可读。更新需同时提供旧版本和新的版本号，省略读者会沿用原权限。文档增删仅交给宿主的可信写入服务。[示例](../examples/knowledge.mjs) 包含按标题分段、中文搜索、更新和删除。

每个网关实例对每个租户默认允许 2 个在途请求，超过返回 `TENANT_BUSY`。业务工具必须自行处理取消。临时目录和令牌尚不能隔离文件系统与网络。插件有权使用子进程能访问的资源。预览阶段仅限同一信任域试用。多客户上线前还需验证独立运行身份、存储及网络隔离、跨实例配额、凭据轮换、日志脱敏、故障恢复和高并发撤权。

## Admission and outcomes / 配额与请求记录

A tenant can define a shared [quota](quota.md) and an optional `onAudit` observer. The gateway checks local concurrency before consuming shared quota. It verifies the session again after waiting for the store. Every operation mapped to the tenant produces one outcome, including requests rejected for overload. The observer receives a random request ID, operation, duration in milliseconds and a status of `succeeded`, `failed`, `denied`, `cancelled` or `throttled`. The event describes the gateway operation only. It cannot confirm delivery to the caller. Requests that never resolved to a configured tenant have no tenant event.

The observer runs on a best-effort basis. A failed callback does not change the gateway response. Use an independent durable audit log for decisions with business consequences.

可在租户配置中同时设置 `quota` 和 `onAudit`。先检查单实例并发，再扣减共享额度，等待存储后重新验证登录会话。已匹配到租户的每次网关操作都会生成一条结果事件，包括限流。事件仅含随机请求标识、操作名、耗时和状态，不记录会话凭证、用户、问题、模型答复或文档内容。无法识别租户的请求不会触发租户回调。回调失败不影响请求，关键审批记录应由业务端独立持久化。
