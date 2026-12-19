# Enterprise model gateway

Register reviewed model routes in the tenant’s model center using `createModelGateway`. Employees call published applications. Each Agent step makes one non-streaming text request to the selected provider, without retries or failover. Studio runs the branches, plugins and approvals.

## Configure the enterprise workspace

1. Set up [Docker in production mode](studio-deploy.md) and connect your identity provider. This example uses the meeting minutes application with ID `minutes`. Check employee access and permission to send instructions and upstream inputs to the provider. Inputs can include knowledge passages and other nodes’ output.
2. Add the top-level `routes` property below to the protected `.studio/sessions.json`. Preserve your existing authentication and authorization settings. Replace both placeholders with literal values and enter your contract rates in CNY per million tokens. Keep the file out of source control, images, browser code and logs.
3. Run `npm run deploy`. On a new Docker installation or when adding the first routes, open 模型与成本 and set `ds-minutes-v1` as the default. Redeployments preserve the selected route ID. One tenant default applies to stable and canary releases. This example only allows `minutes`, so Agent steps in other applications will be denied.
4. Preview prompts on the canvas without making a model call. Once charges are authorized, submit one non-sensitive input on the employee page. Follow its request ID in 运行调试 and check each node’s usage and estimated cost in 模型与成本.

```json
{
  "routes": [{
    "id": "ds-minutes-v1",
    "name": "DeepSeek",
    "protocol": "deepseek",
    "model": "<approved-model-id>",
    "apiKey": "<provider-secret>",
    "apps": ["minutes"],
    "timeoutMs": 20000,
    "maxOutputTokens": 1024,
    "maxConcurrent": 4,
    "rates": { "inputPerMillion": 2, "outputPerMillion": 6, "cachedInputPerMillion": 0.5 }
  }]
}
```

The provider credential authorizes the server to call the model. A separate [application API key](api-keys.md) authorizes a business integration to invoke a published app. When rotating a static provider key, redeploy all instances and confirm the update before revoking the old key. Use the following SDK integration for per-call key lookup.

## createModelGateway

`createModelGateway({ tenant, routes })` validates server configuration and returns a read-only `{ tenant, providers }`. It makes no network requests during construction. Supply the [tenant’s own checkpoint store](onboarding.md). Reuse one gateway across requests for this tenant. Give other tenants separate instances, credentials and routes.

```js
import { createEnterpriseConsole, createModelGateway } from '@yuhangwu97/dsh-app-sdk'

const gateway = createModelGateway({
  tenant: 'east',
  routes: [{
    id: 'corp-v1', name: 'Enterprise AI',
    protocol: 'openai', baseURL: 'https://models.example.org/v1',
    model: 'approved-chat',
    responseModels: ['approved-chat', 'approved-chat-2026-01'],
    apiKey: () => process.env.EAST_MODEL_KEY,
    rates: { inputPerMillion: 2, outputPerMillion: 6 },
    apps: ['minutes', 'triage'],
  }],
})
const instance = createEnterpriseConsole({ ...gateway, store: eastStore })
```

When provisioning from a Node.js script, pass `gateway.providers` to [onboard](onboarding.md) and the matching tenant in `openEnterpriseHost`. Calling `onboard` with providers selects the first route for a new tenant. For an existing tenant, [select the route explicitly](model-center.md#instanceapply). Assign a new ID when changing models or backends. Register both versions, switch and verify, then remove the old route. Removing an active route causes Agent calls to fail with `NOT_CONFIGURED`.

## ModelGatewayRoute

Supply 1–32 routes per tenant. Tenant, route and app IDs use 1–64 letters, digits, hyphens or underscores. Only trusted server configuration may define routes.

| Field | Contract |
| --- | --- |
| `id`, `name`, `model` | Tenant-unique route ID, public name and upstream model ID. Name and model are at most 100 characters each. Model IDs use visible ASCII without spaces |
| `protocol` | `deepseek` sends `max_tokens` to the fixed [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) endpoint. A custom address is rejected |
| `baseURL`, `tokenField` | For `openai`, supply a trusted HTTPS base URL. The gateway appends `/chat/completions`. Credentials in the URL, queries, fragments and redirects are rejected. The [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) default here is `max_completion_tokens`. Set `tokenField` to `max_tokens` for compatible services requiring the older field |
| `apiKey` | Static secret or a function taking an abort signal and returning a secret or promise. Honor cancellation during lookups. Keys use 1–4096 visible ASCII characters without spaces |
| `apps` | Optional list of 1–256 allowed application IDs. Omit for all authorized apps in the tenant. Access is checked before dispatch and before returning the result |
| `knowledgeJsonMode` | Requests JSON object output for protected knowledge answers only. Enabled by default for [DeepSeek](https://api-docs.deepseek.com/guides/json_mode/). Enable for [OpenAI-compatible routes](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) after verifying support for `response_format.type=json_object`. Answers, citations and permissions are still validated |
| `responseModels` | Optional list of 1–32 allowed response model IDs. By default only the requested ID is accepted. Explicitly list permitted snapshots when a provider resolves an alias |
| `rates` | Nonnegative finite `inputPerMillion` and `outputPerMillion`, with optional `cachedInputPerMillion`. Sample rates are illustrative |
| `timeoutMs` | 100–120000 ms, default 30000, including key lookup, authorization, network and response reading. The employee HTTP service also limits the entire workflow to 60 seconds. The earlier deadline wins |
| `maxOutputTokens` | 1–16000, default 2048. Return one complete assistant text of at most 16000 characters. The entire JSON response must fit in 512 KiB |
| `maxConcurrent` | 1–256 calls per gateway instance per route, default 4. Excess calls fail immediately. Enforce cluster-wide limits in the host |

## Diagnose a request

| Code | What to check |
| --- | --- |
| `INVALID_INPUT`, `NOT_CONFIGURED` | Invalid configuration, no selected route or missing credentials. Check the server configuration without printing secrets |
| `DENIED` | Tenant mismatch, app outside the allowed set or access changed during the call |
| `TENANT_BUSY`, `MODEL_LIMIT` | Local concurrency exhausted, provider rate limit or truncated generation. Review parallel steps and output limits |
| `ABORTED`, `MODEL_UNAVAILABLE` | Cancellation, deadline, network issue or upstream failure. Check certificates, egress policy and provider records |
| `MISSING_RECEIPT`, `INVALID_OUTPUT` | Missing `usage` or an unexpected model, text, finish reason or count. Input and output counts must be positive integers that add up to the total. Cache hits may be zero and cannot exceed input |

The model center keeps the latest 500 receipts committed with successful runs, displaying the configured model ID. Input includes cache hits. If the cache rate differs and hit counts are missing, the estimate is unknown. See [cost estimation](model-center.md#estimatetokencost). A provider may bill requests that timed out, lost access or failed in a later step or storage write. Reconcile the original request before submitting again. The gateway does not reserve or debit enterprise budgets automatically.
