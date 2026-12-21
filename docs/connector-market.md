# Enterprise connector marketplace

Administrators can filter read-only integrations by category, name, field and approval status in 连接器市场. The backend fixes each destination, credential and resource policy. A workflow can use a provisioned single-record or list query.

For OAuth 2.0 client credentials, Basic, signed requests, conditional GET sequences, approved writes and the DSH package directory, see the [HTTP designer and API contract](http-actions.zh-CN.md) in Chinese. Use 连接器市场 → 模板市场 to start with one of eight contracts or a private template from a live HTTP connector. A published HTTP app exposes POST endpoints under `/api/apps/{app}` for `form`, `run` and write `status`. The following sections cover the read-only OpenAPI mode.

## Configure a read-only API in a running Studio

Open **连接器市场 → OpenAPI 查询** as an administrator. To try the feature locally, start the generated project with `npm run studio`. Its two built-in ticket operations use synthetic data in memory. The local demo never connects to an external endpoint.

1. Import a redacted OpenAPI 3.0/3.1 JSON or YAML file. Without one, enter the GET path, query parameters and a redacted JSON response in the manual builder. It extracts a schema in the browser. You can also use the `getTicket` or `listTickets` example.
2. Map the record ID and session identity. For lists, map a page number or offset, page size, and optionally one filter. Select three ownership fields and up to 16 scalar output fields. For instance, map `customer.name` to `customer_name`. Check the preview with synthetic data.
3. Select allowed apps, access rules, the trusted HTTPS endpoint and a read-only credential. Supported headers are Authorization (Bearer), X-API-Key and X-Access-Token. Access can be restricted to specific users, users and record IDs, or Studio departments and roles. Both groups must match when both are selected. Every record must belong to the authenticated tenant and user. One mismatch rejects the whole page.
4. Save a draft. A confirmed probe in a configured deployment makes a live read using the selected identity and reports only the record count. Check the diff before publishing. Check the explicit approval option to update published apps in the same commit. This preserves app drafts, and rejects a conflicting canary, missing grants or stale version. Otherwise dependent releases are withdrawn until reapproved and published. For a new app, choose **创建查询应用** and publish the reviewed draft.
5. Use the previous version to roll back, or disable a binding. Rollback activates a fresh revision using the older settings and credential. Discard outstanding drafts before a rollback. Get a new employee link if the required input form changes.

The designer accepts HTTP 200 JSON objects and arrays, including common nested envelopes. Pages are capped at 50 records. Use the HTTP designer for writes, RFC 9421 HMAC and OAuth 2.0 client credentials. Other signature schemes, user refresh tokens and cursor pagination require an adapter. Only single records can accompany grounded knowledge answers.

For first installation run `npm run connectors` and deploy after checking the destination and backups. Hosts share the tenant checkpoint store and the protected `modelManagement.key`. Use `modelManagement.connectorOrigins` to restrict destinations to specific HTTPS origins. If omitted, Studio infers them from provisioned OpenAPI bindings. Changing an online connector within this boundary requires no restart. Changing the host trust policy or app admission requires updating the host. Eligible single-reader wizard bindings remain static until first published or disabled online. After that, use the online controls for credential and access changes. See the [Chinese guide](connector-market.zh-CN.md).

## Try a claim lookup

1. Start [local Studio](studio.md), sign in as an administrator and open `/#connectors`. Select 本机单据查询, inspect 体验步骤 and choose 批准使用. Confirm the tenant, app scope and projected fields.
2. Install 单据状态查询 from 应用市场 and publish it. Canvas previews show a placeholder. Only published runs perform lookups.
3. Open the employee page and submit `A41`. Expect `{"id":"A41","category":"差旅报销","status":"已提交"}`. Other valid IDs are denied. This local example needs no network or model.
4. Revoke access in the marketplace after checking the affected apps. Releases that depend on this connector go offline. A dependency limited to a canary withdraws only that canary. Publish again after reapproval.

![Connector categories and approval status](assets/studio-connectors.png)

The demo connector and template are available in the in-memory demo and local Docker mode. In production, 待接入 means the adapter is available for configuration. 待批准 means a backend binding awaits approval. Approved lookups still require member, app and record access.

## Available integrations

| kind | Input | Projected fields | Host requirements |
| --- | --- | --- | --- |
| `feishu` | 27-character alphanumeric document ID | id, title, revision | [Feishu Docx](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/get) read permission and document access |
| `dingtalk` | Standard account userId | id, name | [DingTalk member lookup](https://open.dingtalk.com/document/development/query-user-details) with member read permission |
| `wecom` | Positive department ID | id, name, parentId | [WeCom department lookup](https://developer.work.weixin.qq.com/document/path/95352) with visibility of the department and its name |
| `gitea` | Positive issue number | number, title, state | Fixed baseURL, owner and repo. Excludes issue bodies and pull requests |
| [`order`](order-connector.zh-CN.md) | Employee order ID | orderId, status, revision, reference | Read-only sales API verifying tenant, employee and order ID |
| [`expense`](expense-connector.zh-CN.md) | Employee expense ID | expenseId, status, revision, reference | Read-only finance API verifying tenant, employee and expense ID |
| `openapi` | Record ID or list query form | Selected and renamed scalar fields | HTTPS GET with matching tenant, employee and record ID |
| `http` | Record ID | Named scalar fields only | HTTPS baseURL, path with one standalone `{id}` segment, bearer token. GET must return a matching top-level string id |
| `postgres` | Record ID | Named scalar fields only | A read-only pool, schema and view in a custom host. Rows must match the tenant and reader |

## parseStudioConnectorSettings

In production Docker mode, merge this top-level field into the protected `.studio/sessions.json` alongside SSO, grants and other settings. [Redeploy](studio-deploy.md). The example permits member `lin` to query the status of `A41` in the `expense` app. Grant app execution separately. A response of `{"id":"A41","status":"paid","notes":"private"}` yields only `{"status":"paid"}`.

```json
{
  "connectors": [{
    "kind": "http",
    "id": "claims",
    "name": "Claim status",
    "revision": "r1",
    "apps": ["expense"],
    "grants": [{ "user": "lin", "ids": ["A41"] }],
    "baseURL": "https://api.example.org",
    "path": "/claims/{id}",
    "fields": ["status"],
    "token": "REPLACE_ON_SERVER"
  }]
}
```

- Server code calls `parseStudioConnectorSettings(settings.connectors ?? [])` to build the bindings. The scaffold already does this in `studio-access.mjs`. Configure up to 48 bindings using the seven network adapters above. Keep tokens out of the browser, templates and source control.
- Unique IDs must match `^[a-z][a-z0-9_]{0,47}$`. The ID `demo` is reserved. The plugin ID is `connector-` followed by the binding ID. Keep secrets out of public names, revisions and the list of 1–100 allowed apps.
- `grants` maps each member to exact record IDs. Wildcards are unsupported. Use 1–128 ASCII letters, digits, underscores, hyphens or dots, without an initial dot. Provider rules can be stricter. Pick 1–16 field names. Values may be strings, numbers, booleans or null.
- JSON grants and tokens are read at startup. Use SDK callbacks for live revocation, short-lived tokens and database readers. Reapprove and republish when targets, fields, app scopes or revisions change. Increment `revision` yourself when changing database pools, upstream accounts or authorization policies.

## createStudioConnectors

Supply bindings to `createEnterpriseConsole` or the scaffold's per-tenant `createStudioHost` settings. This example reuses a tenant store, authorization service, credential vault and read pool.

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const instance = createEnterpriseConsole({
  tenant: 'east', store,
  connectors: [
    {
      kind: 'feishu', id: 'handbook', name: 'Handbook', revision: 'r2',
      apps: ['policy'], timeoutMs: 5000,
      authorize: (who, id) => grants.canReadDocument(who, id),
      token: (who, signal) => vault.feishu(who, signal),
    },
    {
      kind: 'postgres', id: 'claims', name: 'Claim status', revision: 'r1',
      apps: ['expense'], reader: readPool,
      schema: 'reporting', view: 'claims', fields: ['status'],
      authorize: (who, id) => grants.canReadClaim(who, id),
    },
  ],
})
```

The console already calls `createStudioConnectors({ tenant, bindings })`. In a standalone host, use its `catalog` as the administrator directory and keep `plugins` on the server. Avoid registering the same plugins twice. The `demo: true` option is incompatible with real bindings.

Use the UI to approve a binding, or implement the following operation on a trusted backend with a verified administrator. Check the binding and its pin before approval. Use a fresh snapshot and `enabled: false` for revocation.

```js
const snapshot = await instance.view(admin)
const plugin = snapshot.studio.plugins.find(p => p.id === 'connector-claims')
if (!plugin?.available) throw new Error('Missing binding')
await instance.apply(admin, {
  type: 'grant', id: plugin.id, pin: plugin.pin, enabled: true,
  version: snapshot.version,
})
```

For HTTP administration, read `connectors`, `studio.plugins`, `studio.grants` and `version` from `GET /api/state`. Send the same command to `POST /api/action` with the administrator session and `X-Console-Tenant`. Select the approved binding in a plugin node. Its record ID comes from the preceding node or employee input. The plugin instruction cannot override the ID. PostgreSQL views use the text columns `tenant_id`, `reader_id` and `id` for exact matches. Configure minimal privileges, row security and database timeouts independently. See [read-only connector contracts](connectors.md).

## dingtalkUserTool

Register this as a standalone read tool or invoke it with a trusted principal, cancellation signal and session guard. It checks the returned member ID and projects only the ID and display name.

```js
import { dingtalkUserTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const member = dingtalkUserTool({
  name: 'member_name', description: 'Read an allowed employee name', tenant: 'east',
  token: (who, signal) => vault.dingtalk(who, signal),
  authorize: (who, id) => grants.canSeeMember(who, id),
})
const result = await member.invoke({ id: 'zhangsan' }, { principal, signal, checkAccess })
```

## wecomDepartmentTool

Look up one department. The reply must include the requested ID, name and parent ID. Leaders and member lists are excluded.

```js
import { wecomDepartmentTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const department = wecomDepartmentTool({
  name: 'department', description: 'Read an allowed department', tenant: 'east',
  token: (who, signal) => vault.wecom(who, signal),
  authorize: (who, id) => grants.canSeeDepartment(who, id),
})
const result = await department.invoke({ id: '8' }, { principal, signal, checkAccess })
```

## Operations

- Resource authorization must return literal `true` before and after the read. [Checkpoint recovery](recovery.md) re-reads the record and checks the result digest. Changed results or revoked access stop the run.
- The default timeout is five seconds. Set `timeoutMs` to 1–60000 milliseconds. Restrict egress. Disable URL, credential and response-body logs. WeCom and DingTalk pass tokens in query strings, so redact them in proxies and tracing tools. Connectors never retry or follow redirects.
- For `DENIED`, check plugin approval, member status, application and record grants. For `INVALID_INPUT`, check configuration and ID format. For `INVALID_OUTPUT`, check IDs, fields, types and size. Network responses must be HTTP 200 application/json, up to 256 KiB. Studio node outputs are limited to 16000 characters. For `TOOL_FAILED` or `ABORTED`, review provider permissions, rate limits and timeouts on the server.
- Restrict fields before sending results to downstream models, approvals or checkpoints. Treat names and titles as untrusted data.
