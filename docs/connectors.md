# Read-only enterprise connectors · 企业只读连接器

[Offline example](../examples/connectors.mjs) · [Organization policy](organization.md) · [MCP](mcp.md) · [中文接入](#中文接入)

Expose a single reviewed lookup as a standard `BusinessTool`. Register it under `createAgent({ tools: [lookup] })` or a tenant's agent. The agent supplies only `{ id: "A41" }`. The trusted host selects the tenant, service, resource policy, credentials and output fields. Use different tool names for distinct grants. Never trust a model or user to supply the principal.

```ts
import { giteaIssueTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const lookup = giteaIssueTool({
  name: 'support_issue',
  description: 'Read the number, title and status of an authorized ticket',
  tenant: 'shop',
  baseURL: 'https://git.example.org',
  owner: 'demo',
  repo: 'support',
  authorize: (who, id) => tickets.canReadIssue(who, id),
  token: (who, signal) => vault.giteaReadToken(who, signal),
})
```

Supply your own `tickets` and `vault`. The host checks the exact ID before dispatch and again after the read. Only a literal `true` permits disclosure. The SDK also calls the gateway session guard before and after a successful lookup when supplied. Throwing or missing grants deny access. Use a rotated read credential with minimal rights. Treat upstream text including titles as untrusted data.

| Factory | Host binding | Result |
| --- | --- | --- |
| [giteaIssueTool](https://docs.gitea.com/api/1.25/) | Base URL including any instance prefix, owner, repository and a [token](https://docs.gitea.com/development/api-usage/) | Decimal issue ID string. Returns number, title and state. Rejects pull requests. |
| [feishuDocumentTool](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/get) | Fixed Feishu Docx service. Supply a user or tenant access token with document access. | 27-character alphanumeric document ID. Returns id, title and revision. No body or cover. |
| [openApiGetTool](https://spec.openapis.org/oas/v3.1.1.html#path-templating) | Parsed local OpenAPI 3.x object, reviewed GET path, operationId, baseURL, bearer token and Zod object | Requires a top-level string id equal to the requested ID. Outputs only named fields. |
| postgresLookupTool | Host-managed PostgreSQL reader pool, schema, view and Zod object | Matches one row on tenant_id, reader_id and id. Empty, ambiguous and mismatched rows are refused. |
| readConnector | Trusted host adapter and Zod object | Add other read-only systems through a local service function. Bind and verify the record ID in that function. |

## OpenAPI and PostgreSQL

```ts
const status = z.object({ state: z.enum(['submitted', 'paid']) })
const policy = {
  tenant: 'shop',
  description: 'Read one claim status',
  authorize: (who: Principal, id: string) => claims.canRead(who, id),
}
const api = openApiGetTool({
  ...policy, name: 'claim_api', baseURL: 'https://claims.example.org',
  document: approvedSpec, path: '/claims/{id}', operationId: 'getClaim',
  token: (who, signal) => vault.claimsToken(who, signal), output: status,
})
const db = postgresLookupTool({
  ...policy, name: 'claim_db', reader: readPool, schema: 'pilot', view: 'claims', output: status,
})
```

The operation must declare just one required string path parameter named `id` at operation level. No path-level parameters, request body, query inputs, discovery or automatic schema generation. Server URLs in the document are ignored. Resolve references offline and review the selected operation and constraints yourself. Use this subset only with genuinely read-only GET routes and a caller-supplied output schema. Flat scalar output fields are recommended. A nested field needs its own restrictive schema.

The view must expose text `tenant_id`, `reader_id`, `id` plus the selected columns. Limit database grants and apply row security independently. Identifiers must be ASCII SQL identifiers up to 63 bytes. Values are bound parameters. The read-only transaction ends with a rollback. The caller owns the pool. Configure a connection timeout and server statement timeout. Cancellation stops result delivery but cannot cancel work in a driver that ignores the signal.

## Runtime limits

The shared ID format is 1–128 ASCII letters, digits, underscore, dash or dot, without a leading dot. Default deadline 5 seconds, configurable from 1 to 60000 ms. HTTP credentials are fetched per call. HTTPS is required except on loopback. Redirects are blocked. Only HTTP 200 application/json within 256 KiB is accepted. The final tool output is limited to 64,000 bytes. A timeout returns `ABORTED`. The connector never retries. Restrict network egress separately. The SDK cannot sandbox a host adapter.

## 中文接入

在源码目录执行 `npm ci --ignore-scripts`、`npm run build` 和 `node examples/connectors.mjs`，查看报销状态与撤权后的拒绝结果。宿主固定服务和数据范围，模型只能提交字符串 ID。每次读取前后核对资源权限，接入网关时也复核会话。禁止把身份、密钥、SQL 或任意访问地址交给模型决定。

- 飞书只读新版文档的标题和版本。Gitea 只读固定仓库的工单号、标题和状态。访问令牌由宿主按用户和租户提供，禁止直接透传用户输入。
- OpenAPI 只支持上表所列的单记录 GET 子集。数据库适配器只查询事先批准的 PostgreSQL 视图。宿主应同时限制数据库角色与行级权限。
- 用 `readConnector` 接入其他受控服务时，在宿主回调内绑定并核对租户、读者和记录 ID。返回受限的标量字段，敏感内容不得进入标题或允许输出的字段。写入需要单独的[审批与对账](durable.md)流程。

[连接器测试](../test/connectors.test.mjs)使用模拟飞书响应、回环 Gitea 和 OpenAPI 服务及假数据库连接。另有[真实 PostgreSQL 集成测试](../test/integration/connectors-postgres.test.mjs)。上线前请在自己的环境复验真实权限、凭据轮换、数据字段和访问频率限制。
