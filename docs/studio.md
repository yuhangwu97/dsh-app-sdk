# App market and Agent studio

Start from nine general templates, connect nodes on a freeform canvas and [publish to an employee page, API or portal](publishing.md). From `0.12.0`, the console ships in the separate [`@yuhangwu97/dsh-app-studio`](studio-package.md) package (in `0.11.0` and earlier it shipped inside `@yuhangwu97/dsh-app-sdk`) and runs on your machine. The site hosts documentation and downloads only.

## Run locally

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). Extract the [workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) and run these commands next to its package.json.

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

To retain apps, documents and runs, use the [persistent deployment wizard](studio-deploy.md).

In an existing Node.js project, install the core SDK and the Studio package from npm (`0.12.0` is the current release; see [Studio package](studio-package.md)). Use the same exact version for both packages.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
npx --no-install dsh-app console --studio --port 18874 --app-port 18875
```

`dsh-app console` requires `@yuhangwu97/dsh-app-studio`; the CLI prints a `NOT_CONFIGURED` install hint when it is missing. Before `0.12.0`, the console shipped inside `@yuhangwu97/dsh-app-sdk`.

Open `http://127.0.0.1:18874/#market`. Omit the port flags to get available ports. Read origin and publishOrigin in the terminal. No model key is required. Use synthetic data only. The loopback server resets on exit. Never expose the demo through a proxy. The employee workbench started with `npm start` has its own sessions and needs explicit business integration.

## Build a workflow on the canvas

1. Choose Tenant A and the administrator role 管理员. Install 工单分流 with ID `triage` and open the editor. Each installation needs a unique ID within its tenant.
2. Select the condition and preview `申请退款` to follow the refund path. Compare with `查询物流`. Both paths lead to manual review. Previews create no approval.
3. Drag nodes to change their positions. Select the plus below a node and click a target to connect it. Disconnect or swap paths in the inspector. Pan the background, zoom, fit, undo or auto-arrange.
4. Save a draft and reload. Publish and open the [release center](publishing.md) to run as an employee. New drafts leave the live revision unchanged. Restore the live graph to the canvas or export its JSON. Grants and plugin code are excluded. Import the file into the [private catalog](exchange.md) or save a template directly from a saved draft.
5. Install 项目周报 (`brief`) for a parallel example. Progress and risk extraction receive the same input. The summary combines their outputs in a stable order.
6. Use 多 Agent to assign the same input to two to four roles, then define a coordinator task. Publish and run the app. Open [run history](runs.md) to inspect latency and status per role by request ID.

![Conditional routing on the canvas](assets/studio-canvas.png)

The local connector demo adds 单据状态查询 (`connector-lookup`). Grant access to the local demo connector and submit `A41` on the published employee page.

Install 申请金额分流 (`intake`) and compare `{"amount":1800}` with `{}`. See [mapping, conditions and review](flow-controls.md).

Other templates include expense review (`expense`), policy Q&A (`policy`), after-sales support (`support`), contact masking (`privacy`), meeting notes (`summary`) and ticket handoffs (`handoff`).

### Reuse a draft and handle retrieval failures

1. Install meeting notes (会议纪要) and policy Q&A (制度问答) in the same tenant. Open the policy draft, select 生成答复 and set 循环次数 to 2. Each iteration receives the previous output and uses the same instruction. Each live call may incur a charge.
2. Select 检索制度, set a retry count and click 添加异常分支. The editor inserts two sample agents and rejoins their paths. Check that downstream steps can handle missing evidence. Disconnect and reconnect edges to move the join. Two existing parallel paths can also be converted into success and fallback routes.
3. Select an ordinary node and click 子流程. The editor copies the first eligible saved draft. Under 从已保存草稿替换副本, choose 会议纪要. Expand the snapshot to inspect its steps and connections. Only other installed drafts containing exclusively retrieval, mapping, branch and Agent nodes qualify. Changes to the source require copying and publishing again.
4. Expand preview entries to see the chosen route, nested steps and iterations. The preview assembles prompts, so a stop phrase in the instruction itself can end the preview loop early. During a canary rollout you can save drafts. Promote or cancel the rollout before publishing directly from the canvas.

## Manage plugins

The [trusted catalog](extensions.md) lets tenant administrators install, lock, upgrade and remove reviewed versions. Approve each version separately. Upgrading or removing a plugin revokes its previous grant. If only the canary depends on that plugin, only the canary is withdrawn.

Approve `redact` in 插件管理中心. Install and publish `privacy`. Inspect the dependent apps before revoking access. Revocation drops affected releases and retains drafts. Re-approval requires explicit republication. The masking rules handle common email addresses and mainland Chinese mobile numbers only. The `text-stats` plugin retains the original input.

Hosts can also install and register a fixed version themselves. After reviewing and installing `dsh-calc-tool@0.1.0`, use `studio.plugins = [await calculatorPlugin()]` from [studio-host.mjs](../examples/templates/studio-host.mjs), approve `calc` and add a plugin node. A published run can pass an expression like `1280 * 0.85` to [callPluginTool](plugin-api.md). The approval pin covers ID, name, version, tools and the enabled `refreshOnResume` flag. Verify package integrity separately.

Only administrators can install, preview, publish and change grants. Reviewers may approve others' requests. Auditors have read-only access. Members can run entitled apps via the backend and have no console access.

## createEnterpriseConsole

Save the following as `expense.mjs` and run `node expense.mjs` in a project with the SDK installed. This in-memory example runs independently from the browser demo.

```js
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'

const tenant = 'east'
const who = { tenant, user: 'lin' }
const admin = createEnterpriseConsole({
  tenant, store: memoryCheckpointStore(),
  studio: { previewDocuments: [
    { id: 'expenses', revision: 'v1', text: '差旅报销需在返程后 30 天内提交发票。' }
  ] }
})
await admin.bootstrap({
  members: [{ id: 'lin', name: '林可', department: 'IT', role: 'admin', active: true }],
  apps: []
})
let version = (await admin.view(who)).version
version = await admin.apply(who, {
  type: 'install', template: 'expense', id: 'expense', name: '报销预审', budget: 0, version
})
const { studio } = await admin.view(who)
const { id, steps } = studio.installed.find(app => app.id === 'expense')
const preview = await admin.runStudio(who, { id, steps, input: '差旅报销', version })
console.log(preview.trace)
await admin.apply(who, { type: 'flow', id, steps, publish: true, version })
```

| Method | Contract |
| --- | --- |
| `bootstrap(seed)` | Provision once with at least one active administrator. Repeated provisioning returns `REVISION_CONFLICT`. |
| `view(who)` | Read `version` and `studio`. Administrators also see `library` and `templates`. Administrators and auditors receive `runs`. |
| [inspect(who, input)](library.md#instanceinspect) | Administrators preview passages or search the tenant library using their own reader permissions. |
| `apply(who, cmd)` | Return the next version. Budgets use integer millionths of one yuan. Set `publish: false` to save a draft. |
| `apply(who, { type: 'grant', id, pin, enabled, version })` | Use the plugin's current pin. Set `enabled: false` to revoke. |
| `runStudio(who, { id, steps, input, version })` | Return `output` and per-step outputs in `trace`. Retrieval uses preview documents or the selected tenant library. Only built-in plugins execute. No model, external plugin or approval submission. |
| `runPublished(who, { id, input, requestId }, authorize, signal?)` | Server-side execution returns `revision`, `output`, a trace with step IDs, kinds and labels, and nullable `approvalId`. |

## runStudio

Install `expense` in both tenants and preview `差旅报销`. The same document ID returns a 30-day deadline for Tenant A and 15 days for Tenant B. Sign in again when switching tenants.

Use 1–16 nodes in a connected, acyclic graph with one entry and one exit. Each node has a unique `id`, integer `x` and `y` between 0 and 4000, and target IDs in `next`. Omitting all four fields on every step preserves legacy sequential execution.

- Supply `kind`, `label` and `instruction`. A [map](flow-controls.md#studiostep) builds text from the current input and direct parents. A `branch` evaluates a [condition group](flow-controls.md#conditions) or checks for a case-sensitive match of the nonempty instruction. The first target matches and the second is the alternative. Only the selected route runs.
- A `retrieve` node uses its instruction or previous output as the query for up to three passages. An `agent` requires a nonempty instruction. A `plugin` requires a plugin ID in the `plugin` field. A `review` can only be the exit. It can be configured for [fallback routes only](flow-controls.md#onlyonerror).
- Ordinary nodes support up to four outgoing edges. Each layer runs up to four nodes concurrently. Joins concatenate active parents in `steps` order, separated by two newlines. Initial input allows 2,000 UTF-16 units, merged inputs and individual outputs 16,000. Unhandled failures stop downstream work. Approve all referenced plugins first.

### Iterations, retrieval retries and inline snapshots

| Node | Contract |
| --- | --- |
| `agent` | `repeat` accepts 1–4 iterations, default 1. For two or more iterations, optional `until` accepts 1–80 trimmed UTF-16 units. Stop when the output contains this case-sensitive phrase. Access is rechecked before each call. Failures stop the loop. |
| `team` | Top-level [role assignments](runs.md#studiostep) with `members` and a coordinator `instruction`. All roles inherit the caller’s permissions. |
| `retrieve` source | Set `source: 'library'` to use the [tenant document library](library.md) exclusively. Omit it to use `previewDocuments` in preview and `studio.knowledge` in published runs. |
| `retrieve` | `retries` accepts 0–2, default 0. Only `new AppError('TENANT_BUSY')` thrown by `knowledge.search` triggers retries, after 100 and 200 ms. Empty results are never retried. |
| `retrieve` with `onError: true` | Requires two distinct targets in `next: [success, fallback]`. An empty result or exhausted busy retries sends only `[检索异常 · 未命中]` or `[检索异常 · 服务繁忙]` to the fallback. With fallback disabled, an empty live result raises `INSUFFICIENT_EVIDENCE`. Preview shows a notice. |
| `subflow` | Requires `instruction: ''` and `steps`. Embed one level of sequential steps or a complete graph. It uses the calling app's identity, knowledge adapter and model configuration. Inner steps share one worker slot and are scheduled serially. |

The maximum expanded count is 32. Count both routes, each team member and coordinator, every iteration and retrieval attempt, each snapshot wrapper and all inner steps. Back edges are invalid. Authorization errors, expired sessions, cancellation, budget limits, approval errors, plugin failures and missing adapters cannot take the retrieval fallback. The studio never retries model calls, plugins or approvals.

Append this fragment to `expense.mjs`. The two previews should follow `lookup → answer → approval` and `lookup → missing → approval`. The last command saves the draft and leaves the existing release intact.

```js
const draft = [
  { id: 'lookup', x: 200, y: 20, kind: 'retrieve', label: '查找制度',
    instruction: '', retries: 1, onError: true, next: ['answer', 'missing'] },
  { id: 'answer', x: 20, y: 180, kind: 'subflow', label: '依据核对',
    instruction: '', next: ['approval'], steps: [
      { kind: 'agent', label: '整理依据', instruction: '仅按检索结果列出相关条款。' },
      { kind: 'agent', label: '核对引用', instruction: '核对段落编号，完成时附上「已核对」。',
        repeat: 2, until: '已核对' }
    ] },
  { id: 'missing', x: 380, y: 180, kind: 'agent', label: '转人工',
    instruction: '提示暂时缺少依据，请人工核实。', next: ['approval'] },
  { id: 'approval', x: 200, y: 340, kind: 'review', label: '提交复核',
    instruction: '', next: [] }
]
const current = (await admin.view(who)).version
for (const input of ['差旅报销', 'zzzzzzzz']) {
  const result = await admin.runStudio(who, { id, steps: draft, input, version: current })
  console.log(result.trace.map(step => step.id))
  console.dir(result.trace.find(step => step.id === 'answer')?.children, { depth: null })
}
await admin.apply(who, { type: 'flow', id, steps: draft, version: current, publish: false })
```

Preview `trace[].children` contains executed inner steps and iteration outputs. Published traces expose only top-level IDs, kinds and labels. The host receives scoped `nodeId` values such as `answer/step-2#1`, using `/` for nesting and `#` for iterations. Retain the full node ID alongside the tenant, app and request ID when recording calls.

## createMultiTenantConsoleHandler

The generated project includes [studio-host.mjs](../examples/templates/studio-host.mjs). Provision each company once using the [onboarding guide](onboarding.md). The example uses a text-only callback. For model selection and usage reporting, [register providers](model-center.md). Supply a trusted tenant list, dedicated stores, user-filtered knowledge, session resolution and an application entitlement policy.

```js
import { createStudioHost, deepSeekStep } from './studio-host.mjs'

const host = createStudioHost({
  origin: 'https://console.example.org',
  authenticate: resolveSession,
  allow: canRunApp,
  tenants: companies.map(company => ({
    name: company.name, tenant: company.id, store: company.store,
    studio: {
      knowledge: company.knowledge,
      agent: company.modelKey ? deepSeekStep(company.modelKey) : undefined,
      plugins: company.reviewedPlugins
    }
  }))
})
// Mount host.handler on a dedicated Node.js HTTPS origin.
// From your authenticated backend, with a server-assigned request ID:
const result = await host.invoke(token, { id: 'expense', input, requestId }, signal)
```

- `createMultiTenantConsoleHandler` routes by the verified session's tenant. Use Bearer authentication for `GET /api/state`, `POST /api/action` and preview-only `POST /api/studio/run`. Use `POST /api/library/inspect` for passage previews and search, and `POST /api/templates/offers` for shared templates. POST requests must include JSON, the current version and `X-Console-Tenant`; request bodies are read under the request deadline, and a slow or trickled body is aborted with `504 ABORTED` and `Connection: close`; oversized console bodies are still rejected with `400 INVALID_INPUT`. On 403 review session and grants. On 409 reload and reconcile changes.

## runPublished

- Every published step rechecks access, release and plugin grants. Callbacks receive `principal, app, requestId, nodeId, input, instruction, checkAccess, signal`. Team dispatches also carry an optional `role` describing the assignment. Recheck access before external operations and propagate cancellation. Missing live adapters return `NOT_CONFIGURED`.
- A final review creates a pending zero-amount approval. Store and display the draft securely by approval ID. Recheck the decision and authorization before business writes. No automatic payment or fulfillment occurs.
- Integrate [reserve and settle](console.md) for paid calls. Implement host-side idempotency and reconciliation before retries. Use persistent tenant-bound storage and isolate plugin workers.
