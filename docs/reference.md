# API overview

**v0.8.0 preview on main** · [Replenish stock](replenishment.en.md) with [mapped connectors](connector-mapping.en.md), [directory roles](office-identity.en.md) and [sequential approvals](inbox.en.md). See [six domain templates](business-templates.en.md).

**New in v0.7.0** · [Office agents](business.en.md) connect HR, finance, inventory, procurement, sales and support through one preset.

**New in v0.6.0** · [Complete a refund](refund.en.md) using a single [preset app](app-presets.en.md), [interactive questions and forms](chat-ui.en.md#persistent-chat-and-follow-up-forms), [conversation recovery](refund.en.md#clientconversations), [approval receipts](task-client.en.md#followapproval) and [generated React or Vue components](openapi-tools.en.md#generate-react-and-vue-views).

Use the v0.8.0 gateway with its `/client` entry or the matching [standalone client](light-client.en.md). Existing v0.5.0 applications can keep using their original interfaces.

## TypeScript application methods

[Install SDK v0.8.0](quickstart.md) to use these application features. Create one server-side application and select one execution method per request. Existing [explicit modes](app.md) keep their routes and results.

| Task | Entry points | What to expect |
| --- | --- | --- |
| Mount conversations, tasks and extensions together | [Preset entry point](refund.en.md#createapp) → `app.handler` | Enable `conversations` and `tasks` as needed. Call `app.close()` at shutdown |
| Ask for input and restore a form after reload | [ctx.ask and conversation recovery](refund.en.md#clientconversations) | Use `prepare` for durable forms. Foreground questions share the original deadline |
| Show the requester a receipt after review | [app.approvalStatus](tool-approval.en.md#appapprovalstatus) and [followApproval](task-client.en.md#followapproval) | Recheck permissions on the server before returning the receipt |
| Check an order against a policy | [createApp](composed-app.en.md#createapp) → [app.run](composed-app.en.md#apprun) | Omit `mode` to combine knowledge, memory and tools. Pass `thread` when using memory. |
| Fill a form with typed data | [app.generate](composed-app.en.md#appgenerate) | Supply a server-side Zod schema and consume validated `data`. Check `status` first if approvals are enabled. |
| Turn business APIs into tools | [openapi](openapi-tools.en.md#openapi) | Allowlist operations and response fields. POST requires separate authorization and approval. |
| Show progress, citations and answers | [createClient](composed-app.en.md#createclient) and [app.stream](runtime-events.en.md#appstream) | Use `client.stream` in the browser or `app.stream` on the server. Use [app.streamText](runtime-events.en.md#appstreamtext) for server-side text only. |
| Ask a second user to review a refund | [tool](tool-approval.en.md#tool) → [app.resume](tool-approval.en.md#appresume) | Save the original `runId` for approval, rejection or reconciliation. Never resend an interrupted write. |
| Load reviewed extensions | [loadExtensions](app-extensions.en.md#loadextensions) | Resolve Skills, plugins and business tools at startup |
| Embed React or Vue | [DshChat](chat-ui.en.md#dshchat) or [useDshChat](chat-ui.en.md#usedshchat) | Connect one browser client |
| Inspect a local run | [dsh-app dev](dev-tools.en.md) | Start offline or select a local module |
| Test offline or record model steps | [Testing toolkit](testing.md) (`cassetteModel`, `expectToolCall`) and `dsh-app test [pattern] [--json]` | Runs `**/*.agent.test.{mjs,js,ts}` without model keys or network |
| Handle a failure | `DshError` (`AppError` alias) with `code`, `hint`, `docUrl`, `retryable`, `status` ([Errors](errors.md)) | Branch on `code`/`retryable`; never expose raw upstream errors |
| Limit context and queue work | [context, createAppTasks](app-production.en.md) | Budget history and claim tasks by ID |
| Compare versions | [evaluateApp](app-production.en.md#evaluateapp) | Check pass rate, p95 latency, usage and regressions |
| Call from Go or Python | [RunApp, run_app](client-compatibility.md) | Use JSON or SSE on the same route |
| Schedule and recover jobs | [createAppTasks](app-worker.en.md#createapptasks) | Enable leases and reconciliation with `scheduler`. Drain with `tasks.close()` |
| Measure throughput and quality | [Load sampling](app-load.en.md) and [live model](app-live.en.md) | Compare latency, typed output and citations separately |

The [POST /v1/app contract](composed.openapi.json) accepts input, a thread and an optional search query. The Bearer session supplies identity. Typed generation and approval decisions stay on the server.

## Choose a method

Import the functions you need from `@yuhangwu97/dsh-app-sdk` with Node.js 22+ for core/host use (Node.js 24.9+ is required for the DSH-backed runtime: `scripted`/DeepSeek/OpenAI models and DSH plugins). This reference covers `@yuhangwu97/dsh-app-sdk@0.8.0`. See [installation options](quickstart.md#choose-your-integration).

| Goal | Call sequence | What to check |
| --- | --- | --- |
| Update a policy | [instance.inspect](library-import.md#instanceinspect) → [instance.apply](library-import.md#instanceapply) | Review extracted passages and changes before saving with readers and expected revision |
| Route exceptions | [StudioStep](flow-controls.md#studiostep) → [conditions](flow-controls.md#conditions) → [onlyOnError](flow-controls.md#onlyonerror) | Inspect the selected route and approval ID |
| Connect records | [parseStudioConnectorSettings](connector-market.md#parsestudioconnectorsettings) → [createStudioConnectors](connector-market.md#createstudioconnectors) | Check projected fields and record access after approval |
| Inspect operations | [studioMetrics](operations.md#studiometrics) | Filter latency, errors, token totals and missing data by app |
| Run async work | [createStudioQueue](queue.md#createstudioqueue) → [queue.manage](queue.md#queuemanage) → [queue.view](queue.md#queueview) | Poll with [queue.start](queue.md#queuestart) or claim once with [queue.tick](queue.md#queuetick), then reconcile by request ID |
| Sign in via OIDC | [createEnterpriseSso](sso.md#createenterprisesso) → wrapConsole / wrapApp | Verify client, issuer and employee mapping, then revoke the session |
| Integrate a backend service | [instance.manageApiKey](api-keys.md#instancemanageapikey) → [instance.runWithApiKey](api-keys.md#instancerunwithapikey) | Verify app scope and rejection after rotation |
| Set up model access | [createModelGateway](model-gateway.md#createmodelgateway) → providers | Inspect response model, token usage and request ID |
| Publish a tenant app | [createEnterpriseConsole](studio.md#createenterpriseconsole) → [runStudio](studio.md#runstudio) → [runPublished](studio.md#runpublished) | Inspect the tenant, release, output and approval ID |
| Provision a tenant | [provisionEnterpriseTenant](onboarding.md#provisionenterprisetenant) → [createEnterpriseSessions](onboarding.md#createenterprisesessions) | Persist the admin and verify console and employee sessions separately |
| Measure model usage | [StudioProvider](model-center.md#studioprovider) → [estimateTokenCost](model-center.md#estimatetokencost) | Inspect request, node, tokens and estimate |
| Compare retrieval modes | [createLibraryVectors](vectors.md#createlibraryvectors) → [instance.inspect](library.md#instanceinspect) | Inspect passage revisions, matches, similarity and rank |
| Resume an app | [runPublished](recovery.md#runpublished) | Employee `POST /api/apps/:id/run` takes the original request ID, input and `checkpoint` |
| Run on a schedule | [createStudioScheduler](schedules.md#createstudioscheduler) → [scheduler.tick](schedules.md#schedulertick) | Match job, run and delivery request IDs |
| Trigger a published app | [signStudioWebhook](webhooks.md#signstudiowebhook) → [console.receiveWebhook](webhooks.md#consolereceivewebhook) | Employee `POST /api/webhooks/:tenant/:source` uses HMAC only and returns a request ID and revision |
| Notify another service | [console.flushWebhooks](webhooks.md#consoleflushwebhooks) → [verifyStudioWebhook](webhooks.md#verifystudiowebhook) | Deduplicate by event ID and reconcile receipts |
| Serve an employee app and API | [createMultiTenantConsoleHandler](studio.md#createmultitenantconsolehandler) → [createPublishedAppHandler](publishing.md#createpublishedapphandler) | Verify request ID, revision and execution trace with a member session |
| Retrieve handbook passages | [markdownKnowledge](knowledge-api.md#markdownknowledge) → [upsert](knowledge-api.md#knowledgeupsert) → [search](knowledge-api.md#knowledgesearch) | Visible hits include ID, revision and text |
| Answer from a source | [askKnowledge](knowledge-api.md#askknowledge) | Check citations and business rules |
| Look up an order | [tool](agent-api.md#tool) → [createAgent](agent-api.md#createagent) → [agent.run](agent-api.md#agentrun) | Check host receipts and the order system |
| Call a reviewed DSH tool | [loadApprovedPlugins](plugin-api.md#loadapprovedplugins) → [callPluginTool](plugin-api.md#callplugintool) | Verify the manifest, versions, approved tools and business output |
| Expose an API | [createTenantGateway](gateway-api.md#createtenantgateway) → [createHttpHandler](gateway-api.md#createhttphandler) | Compare the same request under two identities in the [service example](service.md) |

## Enterprise console API

Follow the [deployment guide](studio-deploy.md) for separate console and employee origins. These endpoints use the console origin and an administrator bearer session. Send JSON POST requests with the current console `version` and a matching `X-Console-Tenant` header. Refresh and reconcile stale state after a 409.

| Task | SDK | Management HTTP |
| --- | --- | --- |
| Install, upgrade, lock or remove plugins | [StudioExtension](extensions.md#studioextension) → [instance.apply](extensions.md#instanceapply) | `POST /api/action` with a catalog `pin`. Grant access separately after installation |
| Manage jobs | [scheduler.manage](schedules.md#schedulermanage) | `POST /api/schedules` also requires `scheduleVersion` |
| Manage webhooks | [instance.apply](webhooks.md#consoleflushwebhooks) | `POST /api/action` accepts webhookToggle, webhookTest or webhookRetry |
| Preview passages and inspect retrieval | [instance.inspect](library.md#instanceinspect) | `POST /api/library/inspect` with `preview` or `search` |
| Assign roles | [StudioStep](runs.md#studiostep) → [runStudio](studio.md#runstudio) | `POST /api/studio/run`. Inspect `trace[].children` in the preview |
| Diagnose published runs | [instance.view](runs.md#instanceview) | `GET /api/state`. Administrators and auditors can filter `runs` by request ID |
| Distribute private templates | [packStudioTemplate](exchange.md#packstudiotemplate) → [parseStudioTemplate](exchange.md#parsestudiotemplate) | `POST /api/templates/offers` to list shared templates, then `POST /api/action` to import or install |

## Start with a local call

Save as `lookup.mjs` and run `node lookup.mjs` after installing the SDK. No model is involved. Resolve who from a verified session in your application.

```js
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'

const kb = textKnowledge([{
  id: 'returns', revision: 'r1', text: 'Return items within 7 days.',
  tenant: 'shop', readers: ['lin'],
}])
const who = { tenant: 'shop', user: 'lin' }
console.log(await kb.search('return', who, 3))
```

Expect revision r1 of returns. Changing the user to kai produces an empty array. Local search expects a trusted principal. HTTP callers supply a session to the gateway.

## HTTP and SDK mapping

Go, Python and browser clients can call the gateway through the application backend (Go and Python also support direct in-process execution). Use POST with `Authorization: Bearer <session>`. See the [HTTP reference](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/) for examples and errors.

| HTTP | Node.js | Body fields | Purpose |
| --- | --- | --- | --- |
| [POST /v1/search](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1search) | [gateway.search](gateway-api.md#gatewaysearch) | query, optional limit | Retrieve passages |
| [POST /v1/ask](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1ask) | [gateway.ask](gateway-api.md#gatewayask) | query, question | Answer with citations |
| [POST /v1/run](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1run) | [gateway.run](gateway-api.md#gatewayrun) | input | Run a task |
| [POST /v1/chat](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1chat) | [gateway.chat](gateway-api.md#gatewaychat) | thread, input | Continue a conversation |
| [POST /v1/team](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1team) | [gateway.team](gateway-api.md#gatewayteam) | input | Delegate to a team |
| [POST /v1/sync](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api/#post-v1sync) | [gateway.sync](gateway-api.md#gatewaysync) | changes, optional dryRun and reportPartial | Preview or apply changes |

## Handle failures

SDK failures are `DshError` instances (`AppError` is an alias) with `code`, `hint`, `docUrl`, `retryable`, `status` and optional `requestId`; see [Errors](errors.md) and [agent-api](agent-api.md#apperror). Check the code for direct calls and `error.code` for JSON failures. For SSE, inspect the response type first. After the stream opens wait for a final response or error event. If a write times out or disconnects, reconcile against the original record before retrying.
