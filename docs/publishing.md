# Publish apps and manage tenants

The employee page, portal iframe and HTTP API share tenant policy, authorization and rollout assignment. These instructions cover `@yuhangwu97/dsh-app-sdk@0.12.0` (with `@yuhangwu97/dsh-app-studio@0.12.0` for the console) and Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+).

## From the canvas to the employee page

Extract the [enterprise workspace](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) and run these commands next to package.json. If you installed the SDK directly, use `npx --no-install dsh-app console --studio --port 18874 --app-port 18875` (from `0.12.0` this also requires [`@yuhangwu97/dsh-app-studio`](studio-package.md)).

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

1. At `http://127.0.0.1:18874/#market`, sign into Tenant A as administrator. Install 工单分流 with ID `triage`. Preview `申请退款` and `如何查物流` in the [canvas](studio.md) to compare the paths. Click 发布.
2. In 发布中心 at `/#releases`, select the app and click 打开应用. The employee page opens at `http://127.0.0.1:18875/apps/triage?tenant=demo`. Choose 使用演示成员 and run `申请退款`. Check the revision, executed nodes and pending approval ID. Refresh the console to locate that ID in the approval inbox.
3. Under 嵌入网页, click 预览嵌入效果. The local demo allows framing only by its own console origin. Sign in as an employee inside the frame.
4. Edit the workflow and save a draft. The live version stays unchanged. To replace it immediately, click 发布. To try the draft with a subset of employees, leave it saved and follow the next section.
5. For a parallel example, install 项目周报 (`brief`). Inspect both the progress and risk outputs at the join.

![Release center](assets/studio-releases.png)

Both servers bind to loopback. If ports are omitted, use the printed `origin` and `publishOrigin`. The demo uses in-memory data, local retrieval, built-in plugins and local prompt echo or text truncation. No model is called. Published review steps create demo approvals. Never expose the demo or use real data.

## Gradual rollout and rollback

1. Change the instruction in the 退款处理 node of 工单分流 and save the draft. In 发布中心, select the app, click 开始灰度 and set 10%. The server freezes the saved draft as a candidate. Later draft edits leave the candidate unchanged.
2. Run `申请退款` as the demo employee and note the returned `revision`. Refresh the console, click 调整比例 and set 30%. Run again with a fresh request ID. Expect the stable revision first and the candidate second. Each successful invocation writes an audit event, so refresh the console before your next change.
3. Click 撤回灰度 to discard the candidate and retain the stable version and latest draft. To switch every entitled user to the candidate, click 全量发布. The candidate keeps its revision.
4. After promotion, expand the previous entry in 版本历史, review the nodes and instructions, then click 回滚 and confirm. The server rechecks the original plugins and publishes the old workflow under a new revision. The current draft stays intact. Verify the new revision and original behavior on the next call.

**Assignment** uses `SHA-256(JSON.stringify([tenant, appId, user]))`. Read the first eight hexadecimal digits as an unsigned integer and take the remainder modulo 100. A user gets the candidate if this value is below `percent`. In the example, `["demo","triage","yan"]` hashes to a digest starting with `58c9f608`, giving bucket 28. The channel and request ID do not affect assignment. Small teams can see a different headcount ratio.

## Release management API

Only active tenant administrators can change releases or access historical snapshots. On the server, `await instance.view(who)` returns state and `await instance.apply(who, cmd)` returns the next console `version`. On the management origin use `GET /api/state` and `POST /api/action` with an administrator Bearer token. Send the command as `application/json` with `X-Console-Tenant` matching the session. A successful POST returns refreshed state. Keep employee tokens on the app service.

| Command | Requirements and effect |
| --- | --- |
| `{ type: 'flow', id, version, steps, publish: false }` | Validate the graph and grants and save a draft. Set `true` for initial publication or direct replacement. Promote or cancel any existing rollout first. |
| `{ type: 'rollout', id, version, percent: 10 }` | Start with a live app and a saved draft that differs from stable. Subsequent calls change the percentage only. Use a different integer from 1 through 99. |
| `{ type: 'promote', id, version }` | Make the candidate stable and archive the previous stable release. |
| `{ type: 'cancelRollout', id, version }` | Remove the candidate, including while the tenant is paused or the app is disabled. |
| `{ type: 'rollback', id, version, revision }` | Select a previous stable `revision` from history. Requires a live app with no candidate. |
| `{ type: 'unpublish', id, version }` | Archive the stable version, remove the candidate and retain the draft. Calls return 403. The static shell stays accessible. Publish from the canvas to restore service. |

The example assumes the host verified administrator `who`, `triage` is live and a new draft has been saved.

```js
const state = await instance.view(who)
const app = state.studio.installed.find(item => item.id === 'triage')
if (app?.published && app.dirty && !app.canary) {
  const version = await instance.apply(who, {
    type: 'rollout', version: state.version, id: app.id, percent: 10
  })
  const current = await instance.view(who)
  const updated = current.studio.installed.find(item => item.id === app.id)
  console.log(version, updated?.revision, updated?.canary?.revision)
}
```

- In `studio.installed[]`, `steps` holds the draft, while `revision` and `publishedSteps` represent stable. The optional `canary` has `revision`, `steps`, `percent` and `current`. Administrators get `history` with the last 10 archived stable snapshots, newest first, with the same fields except `percent`. `current` indicates matching plugin fingerprints and grants. Check application availability separately.
- Use the console `version` for optimistic concurrency. The app `revision` identifies a workflow snapshot. On 409, reload and reconcile the release, candidate and draft before retrying. The `rollout` audit event includes the percentage, `rollback` records `sourceRevision` and the new `revision`, and `run` records the revision used.
- Starting or adjusting a rollout, promoting and rolling back require a running tenant, enabled app and valid stable grants. Revoking or replacing a stable dependency takes the app offline. A dependency used only by the candidate cancels just that rollout. Restoring a grant never republishes automatically. Rollback restores the workflow and revalidated plugin pins. It leaves current model selection, knowledge, budgets and external writes unchanged.
- The service rechecks membership, access and routing around nodes and before committing results. A suspended tenant, disabled member, unpublished app or changed routed revision interrupts the old invocation. The app service omits historical snapshots, drafts and intermediate outputs.

## Call a published workflow

After publishing, run this command from another terminal. This synthetic session is only for the local demo tenant. Use a new request ID for each call.

```sh
curl -sS http://127.0.0.1:18875/api/apps/triage/run \
  -H 'Authorization: Bearer demo-member' \
  -H 'X-Console-Tenant: demo' \
  -H 'Content-Type: application/json' \
  --data "{\"input\":\"申请退款\",\"requestId\":\"$(node -p 'crypto.randomUUID()')\"}"
```

`POST /api/apps/{id}/run` accepts a UTF-8 JSON object of up to 64 KiB with only `input` and `requestId`. An app ID or request ID is 1–64 ASCII letters, digits, hyphens or underscores. Trimmed input must be nonempty and at most 2,000 UTF-16 units. Clients cannot override the graph, identity or revision. Request bodies are read under the request deadline: a slow or trickled body is aborted with `504 ABORTED` and `Connection: close`, while an oversized body still returns `413`. Published webhooks read the body under the same deadline before signature verification.

| Response field | Meaning |
| --- | --- |
| `requestId` | Original request ID. Reconcile timeouts before retrying. Downstream operations need their own idempotency. |
| `revision` | Published revision used for this call. The console snapshot version also changes with membership, approvals and audit writes. |
| `output` | Final text. Treat it as a draft if review is pending. |
| `trace` | Executed node IDs, kinds and labels. Intermediate outputs are confined to administrator previews. |
| `approvalId` | Pending approval ID or null. Store draft contents securely and verify authorization and the decision before business writes. |

For errors read the JSON `code`. Check sessions on 401, tenant and app permissions, publication and suspension on 403, revisions, approvals or quotas on 409, missing knowledge on 422 and adapters on 503. Malformed requests return 400, oversized requests 413, unsupported content types 415, and a body read past the request deadline returns 504 `ABORTED` with `Connection: close`.

![Reviewing the execution path and pending approval as an employee](assets/studio-employee.png)

## createPublishedAppHandler

Import this Node.js request handler factory from the SDK root. Use separate HTTPS origins and authentication for the management console and employee service. Both handlers share the same tenant-bound console. The host supplies the pool, identity lookup, entitlement checks, knowledge and model adapters.

```js
import {
  createEnterpriseConsole,
  createMultiTenantConsoleHandler,
  createPublishedAppHandler,
} from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'east'
const east = createEnterpriseConsole({
  tenant,
  store: postgresCheckpointStore({ tenant, pool: eastWorkflowPool }),
  studio: { agent: runEastAgent, knowledge: eastKnowledge }
})
const publishOrigin = 'https://apps.example.org'
const consoleHandler = createMultiTenantConsoleHandler({
  origin: 'https://console.example.org', publishOrigin,
  tenants: [{ name: 'East Division', console: east }],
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

Use `apply(who, cmd)` or the console's `POST /api/action` as an administrator with a fresh `(await instance.view(who)).version`. Reload and reconcile changes on conflict. The tenant page at `/#tenants` shows capacity and recent policy changes.

| Command | Effect |
| --- | --- |
| `{ type: 'quota', version, maxSeats, maxApps, maxBudget }` | 1–1,000 active seats and 0–500 apps. Disabled apps count. Budget is in millionths of one yuan, null for unlimited and zero for no allocation. Limits cannot fall below usage. |
| `{ type: 'pause', version }` | Block runs, previews, publication, new plugin grants, approval submissions, positive decisions and reservations. Keep management, revocation, rejection, draft saves and settlement available. |
| `{ type: 'resume', version }` | Restore eligible releases. Offline apps must be published again. |

![Tenant quotas and operational status](assets/studio-tenant.png)

See [enterprise onboarding](onboarding.md) to persist configuration and bind members, and [model routing](model-center.md) to review usage by app.

Tenant administrators control these limits. Enforce contractual ceilings and platform suspensions separately. Integrate `reserve`, `settle` and billing reconciliation for paid calls. Suspension invalidates ongoing calls at the next access check. Completed external effects cannot be rolled back automatically.
