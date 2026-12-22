# Enterprise model gateway

Register reviewed model routes in the tenant’s model center using `createModelGateway`. Each Agent step in a published app makes one non-streaming text request to the selected provider. Since 0.11.0 (and in the 0.12.0 release candidate), administrators can configure a primary and backup per app for route selection before dispatch. After dispatch, the gateway neither retries nor switches providers. Studio runs the branches, plugins and approvals. [Model evaluation and smart routing (Chinese)](model-evaluation.zh-CN.md)

## Configure the enterprise workspace

1. Set up [Docker in production mode](studio-deploy.md) and connect your identity provider. This example uses the meeting minutes application with ID `minutes`. Check employee access and permission to send instructions and upstream inputs to the provider. Inputs can include knowledge passages and other nodes’ output.
2. Add the top-level `routes` property below to the protected `.studio/sessions.json`. Preserve your existing authentication and authorization settings. Replace both placeholders with literal values and enter your contract rates in CNY per million tokens. Keep the file out of source control, images, browser code and logs.
3. Run `npm run deploy`. On a new Docker installation or when adding the first routes, open 模型与成本 and set `ds-minutes-v1` as the default. Redeployments preserve the selected route ID. Stable and canary releases inherit the tenant default when the app has neither an override nor a strategy. This route only allows Agent steps in `minutes`.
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

`createModelGateway({ tenant, routes })` validates server configuration and returns a read-only `{ tenant, providers }`. It makes no network requests during construction. The provider objects expose `protocol` and the optional read-only `apps` allowlist for the console. Endpoints and credentials stay in the server-side route closure. Supply the [tenant’s own checkpoint store](onboarding.md). Reuse one gateway across requests for this tenant. Give other tenants separate instances, credentials and routes.

```js
import { createEnterpriseConsole, createModelGateway } from '@yuhangwu97/dsh-app-sdk/tooling'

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

When provisioning from a Node.js script, pass `gateway.providers` to [onboard](onboarding.md) and the matching tenant in `openEnterpriseHost`. Calling `onboard` with providers selects the first route for a new tenant. For an existing tenant, select the route explicitly. Assign a new ID when changing models or backends. Register both versions, switch and verify, and clear strategy and other references before removing the old route. Agent calls fail with `NOT_CONFIGURED` when a required route is missing. [Route controls](model-center.md#instanceapply)

## ModelGatewayRoute

Supply 1–32 routes per tenant. Tenant, route and app IDs use 1–64 letters, digits, hyphens or underscores. Define static routes in trusted server configuration. Once the deployment operator enables model management, tenant administrators can also manage dynamic vendors and models. [Enterprise model management](model-center.md#enable-model-management)

| Field | Contract |
| --- | --- |
| `id`, `name`, `model` | Tenant-unique route ID, public name and upstream model ID. Name and model are at most 100 characters each. Model IDs use visible ASCII without spaces |
| `protocol` | `deepseek` uses the fixed [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) endpoint and `max_tokens`. `zhipu` uses the same request shape with Zhipu’s fixed endpoint. `anthropic` and `gemini` use their native REST APIs. `openai` is the configurable Chat Completions route |
| `baseURL`, `tokenField` | For `openai`, supply a trusted HTTPS base URL. The gateway appends `/chat/completions`. Credentials in the URL, queries, fragments and redirects are rejected. The [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) default here is `max_completion_tokens`. Set `tokenField` to `max_tokens` for compatible services requiring the older field |
| `apiKey` | Static secret or a function taking an abort signal and returning a secret or promise. Honor cancellation during lookups. Keys use 1–4096 visible ASCII characters without spaces |
| `apps` | Optional list of 1–256 allowed application IDs. Omit for all authorized apps in the tenant. Access is checked before dispatch and before returning the result |
| `knowledgeJsonMode` | Requests JSON object output for protected knowledge answers only. Enabled by default for [DeepSeek](https://api-docs.deepseek.com/guides/json_mode/). For `openai` and `zhipu`, enable only after verifying model support for [`response_format.type=json_object`](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create). `anthropic` and `gemini` accept `false` or omission. The workflow validates answers, citations and permissions in every protocol |
| `responseModels` | Optional list of 1–32 allowed response model IDs. By default only the requested ID is accepted. Explicitly list permitted snapshots when a provider resolves an alias |
| `rates` | Nonnegative finite `inputPerMillion` and `outputPerMillion`, with optional `cachedInputPerMillion`. Sample rates are illustrative |
| `timeoutMs` | 100–120000 ms, default 30000, including key lookup, authorization, network and response reading. The employee HTTP service also limits the entire workflow to 60 seconds. The earlier deadline wins |
| `maxOutputTokens` | 1–16000, default 2048. Return one complete assistant text of at most 16000 characters. The entire JSON response must fit in 512 KiB |
| `maxConcurrent` | 1–256 calls per gateway instance per route, default 4. Excess calls fail immediately. Enforce cluster-wide limits in the host |

After upgrading, republish protected knowledge workflows that use a non-default `maxOutputTokens` (default `2048`) or a non-default OpenAI `tokenField` (default `max_completion_tokens`).

## Anthropic, Gemini, Zhipu and Qwen

- **Anthropic (`anthropic`)** sends `POST https://api.anthropic.com/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, a top-level `system` instruction, one user message and `max_tokens`. It accepts `end_turn` with text blocks only. Input is `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`, output is `output_tokens`, and only cache reads count toward the cached-input rate. The cost estimate prices writes at the ordinary input rate. A separate cache-write price is outside the rate model. [Claude Messages reference](https://platform.claude.com/docs/en/api/messages/create).
- **Gemini (`gemini`)** sends `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with `x-goog-api-key`, `systemInstruction`, `contents` and `generationConfig`. Use a bare model slug starting with an ASCII letter or digit and containing only ASCII letters, digits, dots, hyphens or underscores. The gateway accepts one `STOP` candidate, discards thought text and checks `modelVersion` against `responseModels` or the requested slug. Input is `promptTokenCount`, output is `candidatesTokenCount + thoughtsTokenCount`, and cache reads are `cachedContentTokenCount`, already part of input. The gateway checks the sum against `totalTokenCount`. [Gemini generateContent reference](https://ai.google.dev/api/generate-content).
- **Zhipu (`zhipu`)** uses Bearer authentication and `max_tokens` with the existing Chat Completions parser at `https://open.bigmodel.cn/api/paas/v4/chat/completions`. [Zhipu OpenAI compatibility](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction).
- **Qwen** uses `protocol: 'openai'` and `tokenField: 'max_tokens'`. Use the Alibaba Cloud Model Studio workspace base URL for your region. The gateway appends `/chat/completions`. The example uses Singapore. [Alibaba Cloud OpenAI compatibility](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope).

Anthropic and Gemini take knowledge passages as text and return text for the workflow’s evidence checks. Both reject custom endpoints, JSON mode, tools, truncated generation and inconsistent usage. Anthropic adds reported cache counts to its input total. Missing Gemini thought counts contribute zero. An omitted cache-read count is recorded as unknown, so a different cached-input rate prevents a cost estimate. Zhipu also uses a fixed endpoint. Redirects fail for every route.

Replace the model, version and workspace placeholders with approved values. Supply each `contractRates` entry in CNY per million tokens. These configurations were reviewed against the provider references. Live requests and billing are unverified.

```js
const routes = [
  {
    id: 'claude-minutes', name: 'Claude', protocol: 'anthropic',
    model: '<approved-claude-model>', apiKey: () => process.env.ANTHROPIC_API_KEY,
    apps: ['minutes'], rates: contractRates.claude,
  },
  {
    id: 'gemini-minutes', name: 'Gemini', protocol: 'gemini',
    model: '<approved-gemini-slug>', responseModels: ['<approved-gemini-model-version>'],
    apiKey: () => process.env.GEMINI_API_KEY, apps: ['minutes'], rates: contractRates.gemini,
  },
  {
    id: 'glm-minutes', name: 'GLM', protocol: 'zhipu',
    model: '<approved-glm-model>', apiKey: () => process.env.ZHIPU_API_KEY,
    apps: ['minutes'], rates: contractRates.zhipu,
  },
  {
    id: 'qwen-minutes', name: 'Qwen', protocol: 'openai', tokenField: 'max_tokens',
    baseURL: 'https://<workspace-id>.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
    model: '<approved-qwen-model>', apiKey: () => process.env.DASHSCOPE_API_KEY,
    apps: ['minutes'], rates: contractRates.qwen,
  },
]
```

## Diagnose a request

| Code | What to check |
| --- | --- |
| `INVALID_INPUT`, `NOT_CONFIGURED` | Invalid configuration, no selected route or missing credentials. Check the server configuration without printing secrets |
| `DENIED` | Tenant mismatch, app outside the allowed set or access changed during the call |
| `TENANT_BUSY`, `MODEL_LIMIT` | Local concurrency exhausted, provider rate limit or truncated generation. Review parallel steps and output limits |
| `ABORTED`, `MODEL_UNAVAILABLE` | Cancellation, deadline, network issue or upstream failure. Check certificates, egress policy and provider records |
| `MISSING_RECEIPT`, `INVALID_OUTPUT` | Missing `usage` or `usageMetadata`, or an unexpected model, text, finish reason or count. Input and output counts must be positive integers that add up to the total. Cache hits may be zero and cannot exceed input |

The model center keeps the latest 500 usage records. A static route's receipt is saved with a successful run and displays the configured model ID. A receipt for a run using a strategy may include `routeReason`. Input includes cache hits. If the cache rate differs and hit counts are missing, the estimate is unknown. A provider may bill requests that timed out, lost access or failed in a later step or storage write. Reconcile by original request ID and keep uncertain requests open for review without resubmitting them. The configured budget adapter enforces tenant budgets. [Cost estimation](model-center.md#estimatetokencost) · [Studio budgets (Chinese)](studio-budget.zh-CN.md)
