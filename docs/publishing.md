# Publish apps and manage tenants

A standalone page, an embedded page and the HTTP API share the same published workflow, tenant policy and access checks. Use the rolling dev.12 build with Node.js 24.9+.

## From the canvas to the employee page

Extract the [enterprise workspace](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) and run these commands next to package.json. If you installed the SDK directly, use `npx --no-install dsh-app console --studio --port 18874 --app-port 18875`.

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

1. At `http://127.0.0.1:18874/#market`, sign into 云帆科技 as administrator. Install 工单分流 with ID `triage`. Preview `申请退款` and `如何查物流` in the [canvas](studio.md) to compare the paths. Click 发布.
2. In 发布中心 at `/#releases`, select the app and click 打开应用. The employee page opens at `http://127.0.0.1:18875/apps/triage?tenant=demo`. Choose 使用演示成员 and run `申请退款`. Check the revision, executed nodes and pending approval ID. Refresh the console to locate that ID in the approval inbox.
3. Under 嵌入网页, click 预览嵌入效果. The local demo allows framing only by its own console origin. Sign in as an employee inside the frame.
4. Edit the workflow and save a draft. Employee calls continue to use the previous release until you publish again. Taking the app offline removes its release and keeps the draft. Invocations then return 403. The static page shell stays available.
5. For a parallel example, install 项目周报 (`brief`). Inspect both the progress and risk outputs at the join.

![Release center](assets/studio-releases.png)

Both servers bind to loopback. If ports are omitted, use the printed `origin` and `publishOrigin`. The demo uses in-memory data, local retrieval, built-in plugins and an explicitly labeled prompt echo. No model is called. Published review steps create demo approvals. Never expose the demo or use real data.

## Call a published workflow

After publishing, run this command from another terminal. This synthetic session is only for the local demo tenant. Use a new request ID for each call.

```sh
curl -sS http://127.0.0.1:18875/api/apps/triage/run \
  -H 'Authorization: Bearer demo-member' \
  -H 'X-Console-Tenant: demo' \
  -H 'Content-Type: application/json' \
  --data "{\"input\":\"申请退款\",\"requestId\":\"$(node -p 'crypto.randomUUID()')\"}"
```

`POST /api/apps/{id}/run` accepts a UTF-8 JSON object of up to 64 KiB with only `input` and `requestId`. An app ID or request ID is 1–64 ASCII letters, digits, hyphens or underscores. Trimmed input must be nonempty and at most 2,000 UTF-16 units. Clients cannot override the graph, identity or revision.

| Response field | Meaning |
| --- | --- |
| `requestId` | Original request ID. Reconcile timeouts before retrying. Downstream operations need their own idempotency. |
| `revision` | Published revision used for this call. The console snapshot version also changes with membership, approvals and audit writes. |
| `output` | Final text. Treat it as a draft if review is pending. |
| `trace` | Executed node IDs, kinds and labels. Intermediate outputs are confined to administrator previews. |
| `approvalId` | Pending approval ID or null. Store draft contents securely and verify authorization and the decision before business writes. |

For errors read the JSON `code`. Check sessions on 401, tenant and app permissions, publication and suspension on 403, revisions, approvals or quotas on 409, missing knowledge on 422 and adapters on 503. Malformed requests return 400, oversized requests 413 and unsupported content types 415.

![Reviewing the execution path and pending approval as an employee](assets/studio-employee.png)

## createPublishedAppHandler

Import this Node.js request handler factory from the SDK root. Use separate HTTPS origins and authentication for the management console and employee service. Both handlers share the same tenant-bound console. The host supplies the pool, identity lookup, entitlement checks, knowledge and model adapters.

```js
import {
  createEnterpriseConsole, createMultiTenantConsoleHandler,
  createPublishedAppHandler, postgresCheckpointStore
} from '@yuhangwu97/dsh-app-sdk'

const tenant = 'east'
const east = createEnterpriseConsole({
  tenant,
  store: postgresCheckpointStore({ tenant, pool: eastWorkflowPool }),
  studio: { agent: runEastAgent, knowledge: eastKnowledge }
})
const publishOrigin = 'https://apps.example.org'
const consoleHandler = createMultiTenantConsoleHandler({
  origin: 'https://console.example.org', publishOrigin,
  tenants: [{ name: '华东公司', console: east }],
  authenticate: resolveAdminSession
})
const publishedHandler = createPublishedAppHandler({
  origin: publishOrigin, tenants: [east],
  authenticate: resolveEmployeeSession,
  allow: canRunApp,
  embedOrigins: ['https://portal.example.org']
})
```

- Mount each handler on its own origin and preserve Host. Register a new tenant in both lists with its own storage role, knowledge permissions and reviewed plugins.
- `authenticate(token, signal)` resolves a current enterprise session to `{ tenant, user }` or null. `allow(principal, app, signal)` checks current app access and must explicitly return true. The tenant query only prefills a form. The tenant header must match the verified session.
- The generated [studio-host.mjs](../examples/templates/studio-host.mjs) accepts `publishOrigin`, `authenticateApp` and optional `embedOrigins` in `createStudioHost`. Mount `handler` for management and `publishedHandler` for employees. Omit `publishOrigin` to keep only the console handler and backend `invoke`.
- Embedding is disabled by default. Add the exact portal origin to `embedOrigins` and use the generated iframe. Employees authenticate inside the frame. Keep tokens out of URLs.

```html
<iframe src="https://apps.example.org/apps/triage?tenant=east"
  title="工单分流" width="100%" height="820"
  loading="lazy" referrerpolicy="no-referrer"></iframe>
```

## Tenant quotas and suspension

Run `bootstrap` once during provisioning. Include at least one active administrator. Existing data defaults to 1,000 active seats, 500 applications, no aggregate budget cap and running status. Repeated provisioning fails with a conflict. See [persistent setup](console.md).

```js
await east.bootstrap({
  members: [
    { id: 'ops', name: '企业管理员', role: 'admin', department: 'IT', active: true },
    { id: 'lin', name: '员工', role: 'member', department: '客服', active: true }
  ],
  apps: [],
  policy: { maxSeats: 50, maxApps: 12, maxBudget: 5000 * 1_000_000, paused: false }
})
```

Use `apply(who, cmd)` or the console's `POST /api/action` as an administrator with a fresh `view(who).version`. Reload and reconcile changes on conflict. The tenant page at `/#tenants` shows capacity and recent policy changes.

| Command | Effect |
| --- | --- |
| `{ type: 'quota', version, maxSeats, maxApps, maxBudget }` | 1–1,000 active seats and 0–500 apps. Disabled apps count. Budget is in millionths of one yuan, null for unlimited and zero for no allocation. Limits cannot fall below usage. |
| `{ type: 'pause', version }` | Block runs, previews, publication, new plugin grants, approval submissions, positive decisions and reservations. Keep management, revocation, rejection, draft saves and settlement available. |
| `{ type: 'resume', version }` | Restore eligible releases. Offline apps must be published again. |
| `{ type: 'unpublish', id, version }` | Take one app offline and keep the draft. |

![Tenant quotas and operational status](assets/studio-tenant.png)

Tenant administrators control these limits. Enforce contractual ceilings and platform suspensions separately. Integrate `reserve`, `settle` and billing reconciliation for paid calls. Suspension invalidates ongoing calls at the next access check. Completed external effects cannot be rolled back automatically.
