员工在 `t = 0` 发起一次制度问答：此时 OAuth 令牌有效，目录状态正常，受限政策文档也对销售部开放。0.4 秒后检索与重排结束，模型开始流式生成并调用外部 MCP 工具。但在 `t = 1.2s`，HR 触发了离职停用，或知识管理员收窄了文档的 `readers` 名单。如果系统只在 HTTP 网关入口做过一次鉴权，`t = 3.2s` 时这份本该被收回的答案依然会完整发回客户端。这就是企业 Agent 里最典型的中途撤权（TOCTOU，Time-of-Check to Time-of-Use）窗口。

## 为什么只在网关入口鉴权必然失效

普通 Web 接口通常在几十毫秒内完成，入口中间件校验一次 JWT 往往够用。但企业级 AI Agent 请求天然是秒级多阶段流水线：检索、重排、多轮模型推理、工具回调、答案校验、记忆写入、审计落盘，任何一个异步间隙都足以发生状态变更：

```text
t=0.0s     t=0.4s         t=1.2s (REVOKED!)       t=2.4s           t=3.2s
  |          |                  |                   |                |
Ingress -> Search/Rerank -> LLM + MCP Tool -> validateAnswer -> Audit -> Response
  |          |                  X                   |                |
  |-- checkSession()            |  Employee         |-- recheck()    |-- post-audit
             |-- rerank reload  |  disabled /       |   assertSources|   checkAccess()
             |-- watch snapshot |  ACL narrowed     |   checkSession |   -> DENIED /
                                                                         INSUFFICIENT_EVIDENCE
```

只在入口校验会留下四类缺口：

1. **会话与角色失活：** 令牌在推理中途被吊销，或员工被移出部门/角色、Agent 委托（`delegations`）过期。
2. **重排与生成期间文档 ACL 收窄：** 候选片段进入重排器或模型提示词后，文档被设为仅管理员可读或被编辑修订。
3. **未引用段落的隐式污染：** 模型阅读了 5 段原文，只标注引用第 2 段；若第 1 段中途被撤权，它仍可能已经影响了最终结论。
4. **外部工具与审计窗口：** 远程 MCP 工具返回敏感记录后、或审计日志写入期间权限被撤销，结果仍顺着响应流发回调用方。

## 无缓存 OAuth 自省与实时组织策略

防御 TOCTOU 的前提是鉴权本身不能依赖过期的本地缓存。[`src/gateway/introspection.ts`](../../src/gateway/introspection.ts) 提供的 `oauthIntrospection()` 实现了严格的 RFC 7662 Bearer 令牌自省：

- **显式零缓存：** 每次校验都通过 `client_secret_basic` 向固定 HTTPS 端点发起 `POST`（禁止重定向，默认 `timeoutMs: 3000`，响应上限 64 KiB），不解析调用方提交的 JWT 声称，也不缓存令牌状态。
- **按操作强制全量 Scope：** 仅接受 `active: true`、`token_type: Bearer`、`iss`/`aud` 精确匹配、未过期 `exp` 与有效 `nbf`，拒绝携带 `cnf` 的绑定令牌及未在 `scopes` 中声明的操作（`run`、`team`、`chat`、`ask`、`search`、`sync`）。
- **目录解析后二次校验 `exp`：** 拿到自省结果后，再将 `{ issuer, subject, clientId }` 交给 `resolvePrincipal(subject, signal)` 查实时组织关系，并在解析返回后再次核对 `data.exp <= Date.now() / 1000`。任何失败或超时均返回 `null`，由网关折叠为 `DENIED`，不泄漏令牌或目录异常。

在目录层，[`src/governance/organization.ts`](../../src/governance/organization.ts) 的 `organizationLookup()` 严格按 `(issuer, clientId)` 组合路由，不回退到邮箱或显示名；`createOrganizationPolicy()` 在每一次 `resolvePrincipal()`、`authorizeOperation()` 和 `project()` 中都通过带超时的 `bounded()` 重新读取实时成员记录（要求 `active: true`），并在配置了 `agent` 时强制校验未过期的员工委托（`d.expiresAt > Date.now()`）。字段投影 `project()` 仅通过 `Object.getOwnPropertyDescriptor(row, key)?.value` 读取自有标量属性，避免触发对象 Getter 或带出嵌套字段。

## 全链路多点复核：从准入到审计落盘之后

[`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) 的 `createTenantGateway()` 把会话校验、操作授权和上下文一致性封装成两个可重入钩子，贯穿整个请求生命周期：

- **`checkSession()`：** 检查 `AbortSignal` -> 执行多 Agent 团队守卫 `verifyTeam()` -> 复核 `policy.authorizeOperation(principal, operation) === true`（吞掉目录异常并拒绝）-> **在异步权限检查之后再次调用 `resolve()`**，确认当前 `(tenant, user)` 与准入主体完全一致。
- **`checkAccess()`：** 先跑 `checkSession()`；若已登记上下文校验器 `verifyContext`（如检索快照或会话记忆版本断言），则执行 `verifyContext()` 后**再跑一次 `checkSession()`**。

一次完整请求会在以下节点强制触发复核：

| 执行阶段 | 源码位置 | 复核动作与失败错误码 |
| --- | --- | --- |
| 准入与配额边界 | [`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) | `resolve()` -> 开审计 -> 并发槽检查 -> `checkSession()`；扣减 `quota.consume()` 后立即再跑 `checkSession()`（`DENIED`） |
| 检索与重排 | [`src/knowledge/retrieval.ts`](../../src/knowledge/retrieval.ts) | `rerankKnowledge` 对候选集 `structuredClone` 后送入打分回调；打分完成后立即调用 `base.reload(ids, principal)`（或重跑 `search`），剔除 `(id, revision, text)` 任一不匹配的片段 |
| 每轮模型与工具调用 | [`src/runtime/runner.ts`](../../src/runtime/runner.ts)、[`src/runtime/tool.ts`](../../src/runtime/tool.ts) | 每次模型转发前、每次 `/invoke` 前后均跑 `checkAccess()`；`tool()` 在 `authorize()` 后、`execute()` 前再次调用 `context.checkAccess?.()` |
| 远程 MCP 工具返回 | [`src/runtime/mcp.ts`](../../src/runtime/mcp.ts) | 调用前冻结标量参数并校验 `authorize(who, args)`；**远程 `callTool()` 返回后，释放结果前再次校验 `authorize(principal, args) === true` 和 `checkAccess?.()`**（`DENIED`） |
| 问答引用与业务规则校验 | [`src/knowledge/answer.ts`](../../src/knowledge/answer.ts) | `askKnowledge` 对模型见过的**全部段落（含未引用段落）**执行 `reload()`/`search()` + `assertSources()`；启用 `validateAnswer` 时，规则回调返回 `true` 后**再执行一次 `recheck()`**，任一片段消失或正文/版本变化即抛 `INSUFFICIENT_EVIDENCE` |
| 记忆落盘与审计之后 | [`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) | `chat` 通过 `watch()` 绑定 `memory.assertCurrent()`，写入前把 `checkSession` 传入 `memory.append()`；审计 `audit.finish()` 提交成功后，**在返回最终结果前执行最后一次 `checkAccess()`** |

### 审计提交窗口里的状态机

最后一步审计落盘最容易出现竞态：如果权限恰在 `audit.finish(event('succeeded'))` 写入数据库期间被撤销，网关通过 `completion` 状态机（`'pending' | 'writing' | 'recorded'`）区分两类失败。若审计提交本身报错（`completion === 'writing'`），网关绝不盲目重放不确定的写操作；若审计已确认落盘（`completion === 'recorded'`），随后的 `checkAccess()` 抛出 `DENIED` 时，网关会以 `completion === 'recorded'` 调用 `audit.finish(event(), true)` 补记最终的 `denied` 状态，再向调用方抛错。非权威的 `onAudit` 观测回调则在 `finally` 中静默记录，无法篡改返回结果。

## 为什么 markdownKnowledge 用不可复制的 Getter 和 WeakMap 隐藏能力

快速复核路径 `reload(ids, who)` 带来一个微妙的组合安全陷阱：如果上层代码用包装器给内存索引加额外权限过滤，比如 `{ ...index, search: restrictedSearch }` 或修改 `index.search`，直接按 ID 读取内部 `Map` 的 `reload()` 一旦被一起复制或继承，就会在 `askKnowledge` 和 `rerankKnowledge` 复核时绕过包装器的访问控制。

[`src/knowledge/adapters/memory.ts`](../../src/knowledge/adapters/memory.ts) 用两重机制封死了这条旁路：

```ts
const search = index.search
Object.defineProperty(index, 'reload', {
  configurable: true,
  get() {
    return this === index && this.search === search ? reload : undefined
  },
})
```

1. **不可枚举、不可复制的 `reload` Getter：** `Object.defineProperty` 默认 `enumerable: false`，对象展开 `{ ...index }` 根本不会拷贝 `reload`。即便通过原型继承（`Object.create(index)`）或就地覆写 `index.search`，Getter 也会因 `this === index && this.search === search` 为假而返回 `undefined`，迫使上层自动回退到受包装保护的 `search()`。
2. **用 `WeakMap` 隔离入库元数据：** 同步管道需要读取任意文档的 `revision` 和原始 `readers` ACL 列表。[`src/contracts/knowledge.ts`](../../src/contracts/knowledge.ts) 通过模块私有的 `WeakMap<Knowledge, SyncMetadataReader>`（`registerSyncMetadata` / `getSyncMetadata`）按对象引用绑定这份内部能力，而不是挂在 `Knowledge` 公开字段上。读取端即便拿到知识库实例或浅拷贝，也无法枚举文档 ACL；索引对象被回收时，元数据也会随 `WeakMap` 自动释放。

## 端到端接入示例

下面将 OAuth 无缓存自省、实时组织目录、重排复核与租户网关组合在一起，所有回调均响应取消信号：

```ts
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createOrganizationPolicy, organizationLookup } from '@yuhangwu97/dsh-app-sdk/governance'
import { createTenantGateway, oauthIntrospection } from '@yuhangwu97/dsh-app-sdk/gateway'
import { rerankKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const org = createOrganizationPolicy({
  tenant: 'shop',
  lookup: organizationLookup('shop', [
    { issuer: 'https://idp.example.internal', clientId: 'portal', resolveUser: (sub, sig) => hr.userId(sub, sig) },
  ]),
  member: (who, sig) => hr.activeMember(who, sig),
  grants: [{ role: 'support', operations: ['search', 'ask'] }],
})

const knowledge = rerankKnowledge(markdownKnowledge(), (q, rows) => reranker.score(q, rows), 20)

export const gateway = createTenantGateway({
  authenticateForOperation: oauthIntrospection({
    endpoint: 'https://idp.example.internal/oauth/introspect',
    issuer: 'https://idp.example.internal',
    audience: 'https://ai-gateway.example.internal',
    clientId: 'ai-gateway',
    clientSecret: process.env.OAUTH_INTROSPECT_SECRET!,
    scopes: { search: ['kb.read'], ask: ['kb.read', 'agent.ask'] },
    resolvePrincipal: (sub, sig) => org.resolvePrincipal(sub, sig),
  }),
  tenants: [{ tenant: 'shop', agent: { model }, knowledge, authorizeOperation: org.authorizeOperation }],
})
```

## 延迟放大、目录负载与工程权衡

多点无缓存复核是用延迟和上游目录 QPS 换取确定性的撤权闭环，部署前必须如实核算成本：

- **鉴权调用放大：** 一次带 2 轮模型调用和 `validateAnswer` 的 `gateway.ask()`，可能触发 6–10 次以上 `checkSession()`。若单次自省加目录查询耗时 20 ms，整条链路的鉴权累计延迟会增加 120–200 ms，同时授权服务器与组织目录的 QPS 会被放大近一个数量级。
- **检索复核成本：** 实现了 `reload(ids, who)` 的知识库（如 `markdownKnowledge` 和 PostgreSQL 适配器）只需按主键值回查；未实现 `reload` 的外部适配器（如内置的 Dify 与 RAGFlow 适配器）在每次复核时都会重复完整检索请求，估算限流配额与延迟时必须计入。
- **不可回滚的已提交副作用：** 如[企业身份接入](../../docs/enterprise-identity.md)所述，中途撤权能拦下响应返回、阻止下一轮模型调用，但**无法撤回已经发给模型的上下文，也不能回滚已经提交的下游业务写入**。写操作工具必须配合审批与下游回执对账。

工程上可通过三项手段控制开销而不破坏安全边界：为 `member()` 和 `authorizeOperation()` 提供低延迟的本地只读目录副本或由 HR 撤权事件主动失效的内存/Redis 视图；为自研知识库实现带权限过滤的 `reload(ids, who)`；严格设置 `oauthIntrospection` 和 `createOrganizationPolicy` 的 `timeoutMs`（默认 3,000 ms）并在目录客户端透传 `AbortSignal`。

要在本地直接复现令牌吊销、成员移除和检索中途撤权，可运行仓库自带的[本地 OAuth 集成验证](../../test/integration/oauth/verify.mjs)：

```sh
npm ci --ignore-scripts
npm run build
npm ci --prefix test/integration/oauth --ignore-scripts
node test/integration/oauth/verify.mjs
```

更多接入与验收步骤见[企业身份接入](../../docs/enterprise-identity.md)、[租户网关](../../docs/tenant-gateway.md)与[答案与业务规则校验](../../docs/answer-validation.md)。
