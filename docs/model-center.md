# Model routing and cost

**Available since 0.11.0 (and in the 0.12.0 release candidate).** One SDK host can register different models for each tenant. Administrators can select a tenant default, enable or disable routes, and set an override or a primary and backup strategy for an installed app. Once model management is enabled, tenant administrators can manage dynamic vendors and models in 模型与成本. Usage records identify the route that ran at each node.

## Enable model management

On a fresh production Studio install, `freshSessions` generates an independent `modelManagement.key` at the root of the protected `.studio/sessions.json`. When the setup wizard creates a private local instance connected to a real model, it writes the key to `resources.modelManagement.key` in the same file. Public examples and purely simulated instances leave model management disabled.

For an existing instance, the deployment operator must add `modelManagement` manually at the root for production or under `resources` for a private local instance, then redeploy. Static routes continue to use their configured endpoints.

```json
{
  "modelManagement": {
    "key": "<64 lowercase hex characters>",
    "openAIBaseURLs": ["https://api.openai.com/v1", "https://models.example.org/v1"]
  }
}
```

Set `key` to an independently generated random master key encoded as 64 lowercase hexadecimal characters. Use it exclusively for model management, with the same key on every replica. Keep a protected backup of the key and tenant data so they can be restored together. Losing the key prevents recovery of stored vendor keys. Keep the original key in place and rotate upstream credentials through the console. The provider API key authorizes calls to the upstream service. A separate application API key authorizes calls to a published app. Keep the configuration and secrets out of source control, images and logs. [Application API keys](api-keys.md)

Dynamic vendors support DeepSeek (`deepseek`), Claude (`anthropic`), Gemini (`gemini`), Zhipu (`zhipu`) and OpenAI-compatible services (`openai`). Omitting `openAIBaseURLs` allows only `https://api.openai.com/v1`. An explicit list replaces that default, including when the list is empty. Only exact HTTPS base URLs in the list are allowed. Include the official URL if you still use OpenAI. For Qwen, use `openai` with the approved Alibaba Cloud Model Studio base URL and `tokenField: 'max_tokens'`. A vendor's protocol and base URL are fixed at creation. To change either, create a new vendor and replacement routes, then switch affected apps. [Gateway protocols](model-gateway.md#modelgatewayroute)

SDK hosts pass `modelManagement: { key, openAIBaseURLs }` to `createEnterpriseConsole`, with `openAIBaseURLs` optional. If the host already enforces a Studio budget, wrap dynamic routes with the same tenant, store and budget policy as its static routes. Supply this optional callback inside `modelManagement`. [Studio budgets](studio-budget.zh-CN.md)

```js
const instance = createEnterpriseConsole({
  tenant, store, studio, providers,
  modelManagement: {
    key, openAIBaseURLs,
    wrapProviders: providers => createStudioBudget({ tenant, store, providers, budget, managedRoutes: true }).providers,
  },
})
```

## Operate dynamic models

Once server-side model management is enabled, catalog changes take effect without a restart. Each tenant can have up to 32 dynamic vendors and 32 model routes total across static and dynamic routes.

1. As a tenant administrator, open 供应商与模型管理 under 模型与成本. Create a vendor with an approved protocol and its upstream API key. Several models can share that vendor and credential.
2. Register a model under the vendor with its upstream model ID and your contract rates in CNY per million tokens. Set its app allowlist and execution limits as needed. To use the route, enable it and manually select it as the tenant default or assign it to a permitted app. Check the effective route for stable and canary releases. [Route controls](#instanceapply)
3. Once charges are authorized, run the probe on an enabled dynamic model. It sends one non-streaming request with a fixed short input. The receipt excludes upstream response text. Record the request ID. If the probe fails or its outcome is unclear, reconcile the original request with the provider bill. Do not resubmit it. [Cost estimates](#estimatetokencost)
4. Rotate at the vendor. Issue a new credential upstream while the old one is valid, apply the new key in the console, probe and verify the affected models, then revoke the old key upstream. Console rotation never revokes upstream credentials. To roll back, rotate again to a key that is still valid and verify the affected routes.
5. Before changing a route that is in use, review in-flight runs, queued jobs and checkpoints. An affected binding may become unusable, and dispatched requests may still be billed. Reconcile by original request ID and republish affected protected-knowledge versions if they need the new binding. Before deleting a model, switch the default if it selects that model, replace or clear affected app overrides and strategies, and resolve remaining references. Before deleting a vendor, remove the models that use it. [Rollout checklist](sdk-rollout.md)

## v0.9.0 candidate features

- **Cost estimates**. Enter a call count and per-call input, output, and cache-read tokens, or take up to the latest 500 usage records, exclude probes, and select authorized business samples. Apply each route's current rates to the same comparable usage. Indicate the authorized tenant and app scope, simulated usage, and unknown costs. The calculation makes zero requests to the provider. Use business evaluations to assess quality and provider invoices to confirm actual charges.
- **Probe history**. Read up to the latest 1,000 audit events and 500 usage records, match them by request ID, and show up to five recent probes per dynamic route. Show an unknown status when an outcome cannot be confirmed. The console recommends verifying again when the latest probe passed at least 24 hours ago, or after enabling or disabling the route, editing the model, or rotating its vendor credential. The advisory does not block route selection, run a probe, or switch models. Administrators can run a probe manually after obtaining billing authorization.
- **Routing change preview**. Before switching the tenant default, enabling or disabling a route, or setting or clearing an app override, show affected apps and remind administrators to republish affected protected-knowledge flows once the route is available. The administrator confirms and submits the change. [Rollout checklist](sdk-rollout.md)

## v0.10.0 candidate features

- **Model evaluation**. For an enabled, published app, an administrator compares direct responses to the same instruction and samples across either live routes or simulated routes. Score the anonymized answers by hand before viewing model identities, pass rates and estimated costs. Review the budget, confirm the run and use only non-sensitive input. [Evaluation guide and ticket example (Chinese)](model-evaluation.zh-CN.md)
- **Smart routing**. After reviewing the scores, explicitly configure an app's primary and backup. Prefer the primary or the lower sum of input and output rates. If the preferred route is disabled or explicitly unhealthy, the console can select the other eligible route before dispatch. [Policy and receipts (Chinese)](model-evaluation.zh-CN.md#再配置智能路由)

## instance.manageModel

Call `instance.manageModel(admin, cmd)` with a verified administrator for the same tenant. Over HTTP, send `cmd` to `POST /api/models` as JSON with `Content-Type: application/json`, an `Origin` matching the console origin, `X-Console-Tenant` matching the authenticated tenant, and `Authorization: Bearer <admin-session-token>`. Include `type` and the current console `version` in every command. Read it from `instance.view(admin)` or `GET /api/state`. On `REVISION_CONFLICT`, refresh and review the current state before planning another operation. Default selection, assignment and toggles still use [`instance.apply`](#instanceapply).

| `type` | Fields besides `type` and `version` |
| --- | --- |
| `vendorCreate` | `id`, `name`, `protocol`, `apiKey`, optional `baseURL` for `openai` only |
| `vendorRename` | `id`, `name` |
| `vendorRotate` | `id`, `apiKey` |
| `vendorRemove` | `id` |
| `modelCreate`, `modelUpdate` | `id`, `vendor` (must match the model's current vendor for `modelUpdate`), `name`, `model` (upstream ID), `rates`. Optional `apps`, `maxOutputTokens`, `timeoutMs`, `maxConcurrent`, `responseModels`, `tokenField` |
| `modelRemove`, `modelProbe` | `id` (model ID) |

Set `rates.inputPerMillion` and `rates.outputPerMillion`. Supply `rates.cachedInputPerMillion` if the contract has a separate cache-read price. Omit `apps` to allow any otherwise authorized app. For OpenAI-compatible services, set `tokenField` when the approved endpoint requires a specific output cap field. [Gateway fields](model-gateway.md#modelgatewayroute)

Once a `modelProbe` is accepted, its success or failure receipt has the shape `{version, probe: {ok, requestId, app, latencyMs?, usage?, code?}}`. Success includes `latencyMs` and `usage`, and failure includes `code`. Budget reconciliation uses `nodeId = 'catalog-probe'`, `revision = 1` and `app` set to the first entry in `apps`, or `'catalog-probe'` when `apps` is omitted.

## Manual acceptance checklist

Record the candidate commit, target tenant, roles, route IDs, request IDs and sanitized receipts. Run paid checks only with explicit authorization in the target environment.

- With management omitted, verify the static route and original endpoint. With management enabled on all replicas, create a vendor and two models sharing it and check that each replica sees the same tenant configuration.
- Check that tenant members, out-of-scope administrators, stale `version` values and unapproved custom URLs are rejected. Verify that reads, audit records and logs contain no secret values.
- Check default and app-specific assignment, enable and disable a route, and verify that a disabled model cannot be probed. Check that an assigned model or a vendor still used by a model cannot be removed.
- For an authorized probe, verify a single upstream dispatch, a receipt without upstream text and the cost estimate against the supplied rates. With a budget-enabled host, verify that dynamic application calls reserve and reconcile against the existing budget.
- Rehearse rotation and rollback while both keys are valid. Reconcile queued or in-flight work by original ID and verify protected-knowledge bindings after republishing when affected.

These checks are for the candidate. Live provider calls and billing remain unverified by this guide.

## Follow one local request

1. Follow the [studio tutorial](studio.md) to install 工单分流. Set 退款处理 to two iterations without a stop phrase. Publish and submit `申请退款` as an employee.
2. Open 模型与成本 and refresh. Filter by 工单分流. Look for `refund#1` and `refund#2` under the same request ID. Canvas previews generate no receipts.
3. Choose 本机简报 as the default. Submit another request and refresh. Look for `compact-demo` on the new request and `echo-demo` on the old one. Both count characters locally to simulate usage and costs. Neither contacts a model service.

![Two iterations with the same request ID and separate estimates](assets/studio-costs.png)

## modelProvider

This server helper ships in [studio-host.mjs](../examples/templates/studio-host.mjs). Set an approved model name and key. The sample rates illustrate the calculation. Supply your own contract rates in CNY per million tokens. Live executions can incur charges.

```js
import { modelProvider } from './studio-host.mjs'

const providers = [
  modelProvider({
    id: 'finance-ds-v1',
    name: 'DeepSeek',
    model: {
      protocol: 'deepseek',
      name: process.env.DEEPSEEK_MODEL,
      apiKey: process.env.DEEPSEEK_API_KEY,
    },
    rates: { inputPerMillion: 2, outputPerMillion: 6, cachedInputPerMillion: 0.5 },
  }),
]
```

Pass `providers` to [onboard](onboarding.md) during provisioning and to the matching tenant in `openEnterpriseHost` at each startup. Direct SDK hosts use `createEnterpriseConsole({ tenant, store, studio, providers })`. For an OpenAI-compatible service, pass `model: { protocol: 'openai', baseURL, name, apiKey }` with a trusted endpoint. See [model configuration](agent-api.md#model).

## StudioProvider

Register up to 32 providers per tenant. To use a custom inference service, implement the same interface.

| Field | Contract |
| --- | --- |
| `id` | Unique within the tenant. Use 1–64 letters, digits, hyphens or underscores. Assign a new ID when replacing a model or backend |
| `name`, `model` | Public provider label and model name, up to 100 characters each. Keep credentials, private endpoints and personal data out |
| `rates` | Nonnegative finite input and output prices. Cache reads default to the input price |
| `demo` | Set to `true` for synthetic usage, which appears separately |
| `protocol` | Optional public label. The console exposes only `deepseek`, `openai`, `anthropic`, `gemini` or `zhipu` |
| `apps` | Optional list of authorized app IDs using the same ID syntax as `id`. An omitted list allows all apps. An empty list allows none |
| `execute(ctx)` | Return `{ text, usage }` or a promise for that shape. Use `null` for missing usage. Call `await ctx.checkAccess()` before dispatch and forward `ctx.signal` |

The context carries `principal`, `app`, `requestId`, `nodeId`, `instruction` and `input`. One request can span parallel nodes, iterations and subflows. When constructing an idempotency key, include tenant, actor, app, request ID and the full node path, such as `reviewer/step-1#2`. Keep secrets and sensitive data out of identifiers.

### Reconcile team usage

A [team node](runs.md#studiocontext) sends the same input to two to four members and calls a coordinator once. A completed node named `review` with members `facts` and `risk` produces three usage records for the request, identified by `review/facts`, `review/risk` and `review/@lead`. Run history also shows a `review` parent span for elapsed time. That span has no additional model cost. Treat `ctx.role` as a task description. Authorize by caller identity.

## instance.apply

Use a verified tenant administrator as `admin` and its console as `instance`. Provisioning persists the first registered ID. Existing tenants adding providers for the first time must select one.

```js
const { version, models } = await instance.view(admin)
const id = 'finance-ds-v1'
if (models.provider !== id && models.providers.some(p => p.id === id)) {
  await instance.apply(admin, { type: 'provider', id, version })
}
const current = await instance.view(admin)
console.log(current.models.provider, current.models.receipts.slice(0, 5))
```

`provider` changes the tenant default. Use `providerToggle` to disable a registered route even while an app uses it, and set `enabled: true` to restore the route. For an installed app without a strategy, use `appProvider` to select an enabled, authorized route. Set `id: null` to remove its override and inherit the current tenant default.

```js
const id = 'finance-ds-v1'
const app = 'expense-review'
await instance.apply(admin, { type: 'appProvider', app, id, version: (await instance.view(admin)).version })
await instance.apply(admin, { type: 'providerToggle', id, enabled: false, version: (await instance.view(admin)).version })
await instance.apply(admin, { type: 'appProvider', app, id: null, version: (await instance.view(admin)).version })
```

The management service accepts these commands at `POST /api/action` with an administrator bearer token and `X-Console-Tenant`. Only tenant administrators may make these changes. Each write requires the current console `version` for compare-and-swap. Refresh and review stale state on `REVISION_CONFLICT`. A paused tenant still permits disabling a route. Resume it before enabling a route or changing a selection.

`models.provider` is the tenant default. `models.disabled` lists disabled route IDs, and `models.overrides` lists explicit app selections as `{ app, provider }`. Empty lists are omitted. The audit records the actor, timestamp and affected ID. `providerToggle` includes `enabled`, and `appProvider` includes the chosen `provider` or `null` when the override was removed. Provider configuration, endpoints and credentials stay on the server.

Use `{ type: 'smartRoute', app, policy, version }` to configure an installed app's strategy. Set `policy` to `{ primary, backup, mode }`, where `mode` is `priority` or `economy`, or to `null` to clear it. A strategy takes precedence over overrides and the tenant default. The app's override is locked while its strategy is active. Clearing the strategy restores the original routing rules. Changes are recorded in the `actions` audit log.

Stable and canary releases use the same routing rules for an app. Without a strategy, Agent and team nodes fail if the selected route is disabled or missing (`NOT_CONFIGURED`) or the app is outside its allowlist (`DENIED`). An unavailable override stays in effect until an administrator replaces or removes it, or restores the route. Clearing it leaves the app unavailable if the inherited route is also unavailable. Tenants with no selected route and no registered providers can still use the text-only `studio.agent` for apps without overrides.

A change invalidates affected in-flight runs and checkpoints at their next check. Already dispatched requests may incur charges. Publish affected protected-knowledge flows again after the route is available to bind the new route version. A change to an app's override or strategy affects only that app. A default change affects only apps that inherit it. When enabling or disabling a route, check apps whose strategies reference it as either the primary or the backup.

## estimateTokenCost

```js
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk/governance'

const cost = estimateTokenCost(
  { inputTokens: 1000, outputTokens: 200, totalTokens: 1200, cacheReadTokens: 400 },
  { inputPerMillion: 2, outputPerMillion: 6, cachedInputPerMillion: 0.5 },
)
// (600 × 2 + 400 × 0.5 + 200 × 6) / 1_000_000 = 0.0026
```

Input includes cache reads. Missing usage or unknown cache reads at a distinct cache rate yield `null`. Inconsistent counts, including a total different from input plus output, raise an error.

`models.receipts` retains the tenant's latest 500 usage records, including Agent steps saved with successful runs and successful dynamic-model probes. Agent records contain timestamp, app, release, request ID, node, provider, model, usage, demo flag and estimate. Prompts and responses are excluded. A step can aggregate several model calls. Reconcile failures, cancellations, write conflicts and older records with your own logs and provider invoices. The dashboard shows estimates. Enforce hard limits with the Studio budget adapter or call `reserve` before dispatch in your own executor and `settle` against a trusted receipt. [Studio budgets](studio-budget.zh-CN.md) · [Publication and budgets](publishing.md)
