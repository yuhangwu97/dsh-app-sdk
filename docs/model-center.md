# Model routing and cost

One SDK host can register different models for each tenant. Keep credentials, endpoints and executors on the server. Administrators can select a tenant default, enable or disable routes, and set an override for an installed app. Usage records identify the route that actually ran at each node.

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

`provider` changes the tenant default. Use `providerToggle` to disable a registered route even while an app uses it, and set `enabled: true` to restore the route. Use `appProvider` to select an enabled, authorized route for an installed app. Set `id: null` to remove its override and inherit the current tenant default.

```js
const id = 'finance-ds-v1'
const app = 'expense-review'
await instance.apply(admin, { type: 'appProvider', app, id, version: (await instance.view(admin)).version })
await instance.apply(admin, { type: 'providerToggle', id, enabled: false, version: (await instance.view(admin)).version })
await instance.apply(admin, { type: 'appProvider', app, id: null, version: (await instance.view(admin)).version })
```

The management service accepts these commands at `POST /api/action` with an administrator bearer token and `X-Console-Tenant`. Only tenant administrators may make these changes. Each write requires the current console `version` for compare-and-swap. Refresh and review stale state on `REVISION_CONFLICT`. A paused tenant still permits disabling a route. Resume it before enabling a route or changing a selection.

`models.provider` is the tenant default. `models.disabled` lists disabled route IDs, and `models.overrides` lists explicit app selections as `{ app, provider }`. Empty lists are omitted. The audit records the actor, timestamp and affected ID. `providerToggle` includes `enabled`, and `appProvider` includes the chosen `provider` or `null` when the override was removed. Provider configuration, endpoints and credentials stay on the server.

Stable and canary releases resolve the same route for an app. Agent and team nodes fail if that route is disabled or missing (`NOT_CONFIGURED`) or the app is outside its allowlist (`DENIED`). An unavailable override stays in effect until an administrator replaces or removes it, or restores the route. Clearing it leaves the app unavailable if the inherited route is also unavailable. Tenants with no selected route and no registered providers can still use the text-only `studio.agent` for apps without overrides.

A change invalidates affected in-flight runs and checkpoints at their next check. Already dispatched requests may incur charges. Publish affected protected-knowledge flows again after the route is available to bind the new route version. An override change leaves other apps' bindings and checkpoints valid. A default change affects only apps that inherit it, and a toggle affects only apps that select that route.

## estimateTokenCost

```js
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk'

const cost = estimateTokenCost(
  { inputTokens: 1000, outputTokens: 200, totalTokens: 1200, cacheReadTokens: 400 },
  { inputPerMillion: 2, outputPerMillion: 6, cachedInputPerMillion: 0.5 },
)
// (600 × 2 + 400 × 0.5 + 200 × 6) / 1_000_000 = 0.0026
```

Input includes cache reads. Missing usage or unknown cache reads at a distinct cache rate yield `null`. Inconsistent counts, including a total different from input plus output, raise an error.

`models.receipts` retains the last 500 Agent executions saved with successful runs for this tenant. Each record contains timestamp, app, release, request ID, node, provider, model, usage, demo flag and estimate. Prompts and responses are excluded. A step can aggregate several model calls. Reconcile failures, cancellations, write conflicts and older records with your own logs and provider invoices. The dashboard does not debit budgets. For hard limits, call `reserve` before dispatch in your executor and `settle` against a trusted receipt. See [publication and budgets](publishing.md).
