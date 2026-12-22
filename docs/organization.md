# 组织权限与代理授权 · Organization policy

[示例 / Example](../examples/organization.mjs) · [OAuth](enterprise-identity.md) · [Gateway](tenant-gateway.md) · [Tests](../test/organization.test.mjs)

在已构建的源码目录执行 `node examples/organization.mjs`。模拟员工只能查询自己的差旅报销额，账号字段不返回。调离差旅部门后，原查询权限立即失效。停用后连原有的个人报销数据也无法读取。

## 接入已有目录

每个策略固定绑定一个租户。宿主验证会话或令牌后，使用目录里的稳定员工编号。下例使用已有的 `directory`、OAuth 配置和知识库，目录查询须区分组织，拒绝停用账号和不明确的映射。

```ts
import { createOrganizationPolicy, organizationLookup } from '@yuhangwu97/dsh-app-sdk/governance'
import { createTenantGateway, oauthIntrospection } from '@yuhangwu97/dsh-app-sdk/gateway'

const policy = createOrganizationPolicy({
  tenant: 'school',
  lookup: organizationLookup('school', [{
    issuer: 'https://login.example.org',
    clientId: 'portal',
    resolveUser: (subject, signal) => directory.employeeId('school', subject, signal),
  }]),
  member: ({ tenant, user }, signal) => directory.currentMember(tenant, user, signal),
  grants: [{ role: 'reader', group: 'staff', operations: ['search'] }],
  resources: [
    { role: 'reader', resource: 'claim', scope: 'own', fields: ['amount'] },
    { role: 'manager', resource: 'claim', scope: 'department', fields: ['status'] },
  ],
})
const gateway = createTenantGateway({
  authenticateForOperation: oauthIntrospection({ ...oauth, resolvePrincipal: policy.resolvePrincipal }),
  tenants: [{
    tenant: policy.tenant, agent: {}, knowledge,
    authorizeOperation: policy.authorizeOperation,
  }],
})
```

- OIDC 会话由宿主完成身份校验。内省适配器仅接受符合约定的访问令牌。映射键包含签发方、调用应用和主体。不同来源的同名员工不能自动合并。
- LDAP、AD、飞书、钉钉、企业微信等通过宿主的 `resolveUser` 和 `member` 接入。前者返回员工编号或 `null`，后者每次返回 `{tenant,user,active,department,position,roles,groups}` 及可选的 `delegations`，无匹配时返回 `null`。按目录实际状态更新部门、岗位、角色数组和组数组。示例不包含供应商同步服务，生效速度取决于宿主数据新鲜度。
- 每条规则必须匹配角色以及所列部门、岗位、组的全部条件。多条规则取并集。无匹配、跨租户、数据异常及目录超时均拒绝。默认 3000 毫秒，可设置 `timeoutMs`，范围 1 至 60000。目录适配器应响应取消信号。
- 宿主读取业务记录后，在发送给模型或客户端前调用 `await policy.project(who, 'claim', row)`。记录必须自带 `tenant`，个人范围要求 `owner` 匹配，部门范围要求 `department` 匹配。全租户范围 `tenant` 应明确授予。只保留匹配规则列出的顶层标量字段。拒绝或没有可见字段时返回 `null`。这些规则独立于网关操作授权，不能替代数据库过滤、文档读者权限、工具授权或写入审批。
- 代理执行时，服务端配置固定的 `agent`。每次授权还要求该员工目录中有同名、未过期、允许对应网关操作或资源读取的委托。格式见示例，`expiresAt` 使用 Unix 毫秒。移除委托即可在下一次检查时撤销。已提交的写入需独立对账。

## Using an existing directory

Run `node examples/organization.mjs` after building the SDK. The example checks a synthetic role, transfer, departure, time-limited delegation and field filtering. Test real sign-in, directory synchronization and revocation separately.

Use one policy per tenant. Route only verified subjects by exact issuer and client ID. Reject ambiguous matches. Supply a stable employee ID and a fresh, normalized membership record on every lookup. The host runs its own OIDC, LDAP, AD or workplace directory adapter. Honor the directory cancellation signal. Timeout, invalid records, inactive employees and unmatched grants deny access.

A role and all configured conditions must match within a grant. Matching grants are additive. A configured agent also needs an unexpired delegation for each operation or resource. Bind the agent in trusted server configuration. Expiry uses Unix milliseconds.

Project business rows with `await policy.project(who, 'claim', row)` before disclosing them. Always include the row's tenant. Scope checks use the row's owner or department, or an explicit tenant-wide grant. Only allowlisted scalar fields survive. A null result means withhold the record. Apply the corresponding authorization in the data service, retain document ACLs and validate mutations at commit time.
