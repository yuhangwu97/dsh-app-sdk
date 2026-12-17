# App market and Agent studio

Start from eight templates, connect nodes on a freeform canvas and [publish to an employee page, API or portal](publishing.md). The console ships in the dev.12 rolling build and runs on your machine. The site hosts documentation and downloads only.

## Run locally

Use Node.js 24.9+. Extract the [workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) and run these commands next to its package.json.

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

In an existing Node.js project, install the rolling package directly.

```sh
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
npx --no-install dsh-app console --studio --port 18874 --app-port 18875
```

Open `http://127.0.0.1:18874/#market`. Omit the port flags to get available ports. Read origin and publishOrigin in the terminal. No model key is required. Use synthetic data only. The loopback server resets on exit. Never expose the demo through a proxy. The employee workbench started with `npm start` has its own sessions and needs explicit business integration.

## Build a workflow on the canvas

1. Choose 云帆科技 and the administrator role 管理员. Install 工单分流 with ID `triage` and open the editor. Each installation needs a unique ID within its tenant.
2. Select the condition and preview `申请退款` to follow the refund path. Compare with `查询物流`. Both paths lead to manual review. Previews create no approval.
3. Drag nodes to change their positions. Select the plus below a node and click a target to connect it. Disconnect or swap paths in the inspector. Pan the background, zoom, fit, undo or auto-arrange.
4. Save a draft and reload. Publish and open the [release center](publishing.md) to run as an employee. New drafts leave the live revision unchanged. Restore the live graph to the canvas or export its JSON. Grants and plugin code are excluded.
5. Install 项目周报 (`brief`) for a parallel example. Progress and risk extraction receive the same input. The summary combines their outputs in a stable order.

![Conditional routing on the canvas](assets/studio-canvas.png)

Other templates include expense review (`expense`), policy Q&A (`policy`), after-sales support (`support`), contact masking (`privacy`), meeting notes (`summary`) and ticket handoffs (`handoff`).

## Manage plugins

Approve `redact` in 插件管理中心. Install and publish `privacy`. Inspect the dependent apps before revoking access. Revocation drops affected releases and retains drafts. Re-approval requires explicit republication. The masking rules handle common email addresses and mainland Chinese mobile numbers only. The `text-stats` plugin retains the original input.

Hosts review, install and register a community package before administrators can approve its use. After reviewing and installing `dsh-calc-tool@0.1.0`, use `studio.plugins = [await calculatorPlugin()]` from [studio-host.mjs](../examples/templates/studio-host.mjs), approve `calc` and add a plugin node. A published run can pass an expression like `1280 * 0.85` to [callPluginTool](plugin-api.md). The approval pin covers ID, name, version and tools. Verify package integrity separately.

Only administrators can install, preview, publish and change grants. Reviewers may approve others' requests. Auditors have read-only access. Members can run entitled apps via the backend and have no console access.

## createEnterpriseConsole

Save the following as `expense.mjs` and run `node expense.mjs` in a project with the SDK installed. This in-memory example runs independently from the browser demo.

```js
import { createEnterpriseConsole, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'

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
| `view(who)` | Read `version` and `studio.catalog`, `installed`, `plugins`, `grants`. |
| `apply(who, cmd)` | Return the next version. Budgets use integer millionths of one yuan. Set `publish: false` to save a draft. |
| `apply(who, { type: 'grant', id, pin, enabled, version })` | Use the plugin's current pin. Set `enabled: false` to revoke. |
| `runStudio(who, { id, steps, input, version })` | Return `output` and per-step outputs in `trace`. Only preview documents and built-ins run. No model, external plugin or approval submission. |
| `runPublished(who, { id, input, requestId }, authorize, signal?)` | Server-side execution returns `revision`, `output`, a trace with step IDs, kinds and labels, and nullable `approvalId`. |

## runStudio

Install `expense` in both companies and preview `差旅报销`. The same document ID returns a 30-day deadline for 云帆科技 and 15 days for 北辰制造. Sign in again when switching tenants.

Use 1–16 nodes in a connected, acyclic graph with one entry and one exit. Each node has a unique `id`, integer `x` and `y` between 0 and 4000, and target IDs in `next`. Omitting all four fields on every step preserves legacy sequential execution.

- Supply `kind`, `label` and `instruction`. A `branch` checks whether the input contains the nonempty instruction, case sensitively. The first target matches and the second is the alternative. Only the selected route runs.
- A `retrieve` node uses its instruction or previous output as the query for up to three passages. An `agent` requires a nonempty instruction. A `plugin` requires a plugin ID in the `plugin` field. A `review` can only be the exit.
- Ordinary nodes support up to four outgoing edges. Each layer runs up to four nodes concurrently. Joins concatenate active parents in `steps` order, separated by two newlines. Initial input allows 2,000 UTF-16 units, merged inputs and individual outputs 16,000. Failure stops downstream work. Approve all referenced plugins first.

## createMultiTenantConsoleHandler

The generated project includes [studio-host.mjs](../examples/templates/studio-host.mjs). Provision each company once using the [console guide](console.md). Supply a trusted tenant list, dedicated stores, user-filtered knowledge, session resolution and an application entitlement policy.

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

- `createMultiTenantConsoleHandler` routes by the verified session's tenant. Use Bearer authentication for `GET /api/state`, `POST /api/action` and preview-only `POST /api/studio/run`. POST requests must include JSON, the current version and `X-Console-Tenant`. On 403 review session and grants. On 409 reload and reconcile changes.

## runPublished

- Every published step rechecks access, release and plugin grants. Callbacks receive `principal, app, requestId, nodeId, input, instruction, checkAccess, signal`. Recheck access before external operations and propagate cancellation. Missing live adapters return `NOT_CONFIGURED`.
- A final review creates a pending zero-amount approval. Store and display the draft securely by approval ID. Recheck the decision and authorization before business writes. No automatic payment or fulfillment occurs.
- Integrate [reserve and settle](console.md) for paid calls. Implement host-side idempotency and reconciliation before retries. Use persistent tenant-bound storage and isolate plugin workers.
