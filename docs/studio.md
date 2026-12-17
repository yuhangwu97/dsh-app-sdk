# App market and Agent studio

Use two companies with different expense policies to explore installation, draft previews, publication and plugin revocation. The console ships in the dev.12 rolling build and runs on your machine. The site hosts documentation and downloads only.

## Run locally

Use Node.js 24.9+. Extract the [workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) and run these commands next to its package.json.

```sh
npm install --ignore-scripts
npm run studio -- --port 18874
```

In an existing Node.js project, install the rolling package directly.

```sh
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
npx --no-install dsh-app console --studio --port 18874
```

Open `http://127.0.0.1:18874/#market`. Omit the port option to get an available port. No model key is required. Use synthetic data only. The loopback server resets on exit. Never expose the demo through a proxy. The employee workbench started with `npm start` has its own sessions and needs explicit business integration.

## Publish a workflow

1. Choose 云帆科技 and the administrator role 管理员. In 应用市场, install 差旅报销预审 using ID `expense` and a zero demo budget. Each installation needs a unique ID in the current tenant.
2. In Agent 编排, edit the Agent instruction. Drag steps or use the move buttons. Keep manual review last. Preview the input `差旅报销` and inspect the 30-day deadline, rendered prompt and review preview.
3. Save a draft and publish. Further draft changes leave the published revision intact. Compare the active steps, restore them to the editor, or export JSON. Disable an app in 应用与预算 to block calls.
4. In 企业与租户 switch to 北辰制造 and authenticate again. Install the same ID. Its expense policy specifies 15 days. Each company has separate members, applications, grants, budgets, approvals and audit entries.

![Installing an expense app in the local console](assets/studio-market.png)

Other templates include policy Q&A (`policy`), after-sales support (`support`), contact masking (`privacy`), meeting notes (`summary`) and ticket handoffs (`handoff`).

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
| `runPublished(who, { id, input, requestId }, authorize, signal?)` | Server-side execution returns `revision`, `output`, a trace with step kinds and labels, and nullable `approvalId`. |

## runStudio

Inspect each output in the editor before publishing. The example shows the second company's policy.

![The second tenant’s 15-day policy in the editor](assets/studio-designer.png)

Use one to eight sequential nodes. Each consumes the previous text output. Supply `kind`, `label` and `instruction`. A `retrieve` step uses its instruction or previous output as the query for up to three passages. An `agent` step requires an instruction. A `plugin` step requires a plugin ID in the `plugin` field. A `review` step must be last. Limits are 2,000 UTF-16 units for input and 16,000 for each output.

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

- Every published step rechecks access, release and plugin grants. Callbacks receive `principal, app, requestId, input, instruction, checkAccess, signal`. Recheck access before external operations and propagate cancellation. Missing live adapters return `NOT_CONFIGURED`.
- A final review creates a pending zero-amount approval. Store and display the draft securely by approval ID. Recheck the decision and authorization before business writes. No automatic payment or fulfillment occurs.
- Integrate [reserve and settle](console.md) for paid calls. Implement host-side idempotency and reconciliation before retries. Use persistent tenant-bound storage and isolate plugin workers.
