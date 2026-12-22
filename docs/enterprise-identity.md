# OAuth access for the tenant gateway · 企业身份接入

[中文接入](#中文接入) · [Gateway](tenant-gateway.md) · [HTTP](http.md) · [Integration test](../test/integration/oauth/verify.mjs)

Use this adapter in a trusted Node.js backend with an authorization server that supports the access token profile below. It is opt-in. Existing `authenticate(session)` callbacks still receive one argument. Configure exactly one of `authenticate` and `authenticateForOperation`. The private Compose example retains its own role tokens.

## Connect a directory

The following example requires a server-managed directory and an existing knowledge index. Resolve membership using the verified issuer, subject and calling application. Reject disabled users, suspended memberships and ambiguous tenant selection. Only the host chooses the tenant, operation policy, document readers and source.

```ts
import { createTenantGateway, oauthIntrospection } from '@yuhangwu97/dsh-app-sdk/gateway'

const authenticateForOperation = oauthIntrospection({
  endpoint: 'https://login.example.org/oauth/introspect',
  issuer: 'https://login.example.org',
  audience: 'https://knowledge.example.org',
  clientId: 'knowledge-gateway',
  clientSecret: serviceSecret,
  scopes: { search: ['kb.read'], sync: ['kb.read', 'kb.write'] },
  async resolvePrincipal({ issuer, subject, clientId }, signal) {
    if (clientId !== 'employee-portal') return null
    const member = await directory.activeMember({ issuer, subject, clientId, signal })
    if (!member || member.tenant !== 'school') return null
    return { tenant: member.tenant, user: member.userId }
  },
})

const gateway = createTenantGateway({
  authenticateForOperation,
  tenants: [{
    tenant: 'school', agent: {}, knowledge: index,
    authorizeOperation: (who, op) => grants.current(who, op),
    ingestion: {
      source: 'policies', readers: ['reviewer'],
      authorize: (who, changes) => grants.canEditAll(who, changes),
    },
  }],
})
```

- Send the caller's Bearer access token to the existing HTTP gateway. Keep the introspection client's secret in the host secret store. The service credential identifies the gateway. The verified `client_id` identifies the caller's application.
- Each listed operation requires all of its scopes. Missing operations are denied, including model execution. Existing tenant grants, user and document ACLs, ingestion checks and tool authorization still apply.
- The gateway checks credentials repeatedly, including before returning results. There is no token cache. Account for authorization server latency and rate limits. Bound directory work and respect the supplied cancellation signal. A denied response does not undo an earlier commit. Reconcile uncertain writes before retrying.

## Required access token profile

The adapter uses [RFC 7662](https://www.rfc-editor.org/rfc/rfc7662.html) and [client password authentication](https://www.rfc-editor.org/rfc/rfc6749.html#section-2.3.1). Configure a fixed HTTPS endpoint with no query, fragment or URL credentials. Loopback HTTP is allowed for local tests. Redirects are rejected. Each lookup has a default three-second deadline including the directory. Set `timeoutMs` from 1 through 60000. Configure ingress request limits before token validation.

The issuer must return HTTP 200 with a JSON object of at most 64 KiB, `active: true`, `token_type: "Bearer"`, an exact `iss`, matching `aud` (string or list), `sub`, `client_id`, a future integer `exp` in seconds and a space-delimited `scope`. If provided, `nbf` must already be valid. The SDK requires these fields even when the protocol allows them to be omitted. The issuer must distinguish access tokens from other token types. Do not use an endpoint that reports refresh tokens as valid Bearer access tokens. Sender-constrained tokens with `cnf` are unsupported. Failure, timeout and unmapped membership deny access. The adapter does not parse a submitted token as trusted claims.

## Run the local check

Use a source checkout with the adapter. The isolated test dependency is installed under the fixture and is not required by SDK users. The issuer binds to loopback, uses ephemeral client secrets, an in-memory store and development signing keys. Never reuse it for deployment. The fixture uses client credentials with a synthetic subject. It exercises real issuance, introspection, HTTP gateway operations and revocation. The directory is an in-memory map. Employee login, single sign-on and customer directory integration require separate testing.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm ci --prefix test/integration/oauth --ignore-scripts --no-audit --no-fund
node test/integration/oauth/verify.mjs
# Optional local Docker suite with disposable PostgreSQL databases
DSH_TEST_LOCAL_OAUTH=1 bash scripts/check-postgres.sh
```

## 中文接入

企业后端可把原有会话校验替换为 `authenticateForOperation: oauthIntrospection(...)`。两个校验入口只能选择一个。按上方配置固定授权服务地址、签发方和接收方。服务端保管内省客户端凭据，调用方只提交自己的访问令牌。示例部署的内置角色令牌仍独立使用。

网关按操作复核全部必要权限，未列出的操作默认拒绝。用签发方、主体和调用应用标识查当前有效的组织关系，返回宿主认可的租户和用户编号。多组织归属不明确、人员停用、权限不足、响应超时均应拒绝。不要把令牌中的部门名或请求体里的租户直接作为授权。现有文档权限、工具审批和写入授权继续生效。每个请求可能多次调用授权服务，请预先评估延迟和容量。已提交的写入仍需对账。

本机回归覆盖双租户同名用户、只读权限和未配置操作、错误接收方、令牌吊销、组织关系移除、检索期间撤权。测试使用真实 OAuth 授权服务器、临时服务账号和合成组织映射。客户员工登录、离职同步和正式组织目录需单独验收。
