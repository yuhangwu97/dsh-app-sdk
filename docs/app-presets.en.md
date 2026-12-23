# Build an app from a preset

**Available since v0.8.0; current release 0.12.0** · [Replenish stock](replenishment.en.md) with [mapped connectors](connector-mapping.en.md), [directory roles](office-identity.en.md) and [sequential approvals](inbox.en.md). See [six domain templates](business-templates.en.md).

**New in v0.7.0** · [Office agents](business.en.md) connect HR, finance, inventory, procurement, sales and support through one `createApp` call. Select from eight queries and seven actions requiring approval.

**New in v0.6.0** · [Complete a refund](refund.en.md) using a single preset app, [interactive questions and forms](chat-ui.en.md#persistent-chat-and-follow-up-forms), [conversation recovery](refund.en.md#clientconversations), [approval receipts](task-client.en.md#followapproval) and [generated React or Vue components](openapi-tools.en.md#generate-react-and-vue-views).

[SDK v0.7.0](quickstart.md) extends the preset entry point introduced in v0.5.0. Run the commands below in a [v0.7.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). The offline example uses synthetic orders and a scripted model.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/presets/orders.mjs
```

## createApp

`createApp` is asynchronous for every configuration: call `await createApp(...)`. The resolved `DshApp` exposes `handler`, `run`, `generate`, `stream`, `streamText`, `approvalStatus`, `resume`, `listen` and `close`. Supply a host-owned `authenticate` function that verifies a session and returns `{ tenant, user }` or `null`. The explicit `'deepseek'` shortcut reads `DEEPSEEK_API_KEY` on the server. Model requests may incur charges. Existing model objects work too.

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'customer-service', tenant: 'shop', authenticate,
  model: 'deepseek',
  knowledge: { directory: './policies', readers: ['lin'] },
})
const server = await app.listen(3000)
```

`listen` returns a loopback-only Node HTTP server. Call `await app.close()` to stop accepting new connections, close idle and active connections (in-flight streams included, so keep-alive clients cannot delay shutdown), and shut down the listener, conversations and scheduler. If you mount `app.handler` on your own server, close that HTTP server separately. Explicit modes and [HTTP v1](composed.openapi.json) remain available; single-operation apps serve `run` and `handler`, while `generate`, `stream`, `streamText`, `approvalStatus` and `resume` reject with `NOT_CONFIGURED`. Pick either a mode or a preset.

| Preset | Max model calls | History turns | Use case |
| --- | --- | --- | --- |
| chat | 2 | 8 | Conversation and clarification |
| knowledge | 2 | 4 | Cited answers, knowledge required |
| customer-service | 4 | 6 | Answer from policy and receipts |
| [office](business.en.md) (v0.7.0) | 8 | 8 | Combine department tools with independent review |
| assistant | 6 | 8 | Use multiple tools |
| workflow | 8 | 4 | Follow and report steps |
| research | 8 | 4 | Compare sources, knowledge required |
| review | 3 | 2 | Explain findings and evidence |

Override defaults via `instructions`, `maxModelCalls` or individual `context` fields. History defaults to 8192 bytes. Tools and workers require explicit configuration. The host controls access.

- The directory reader snapshots up to 128 non-hidden top-level Markdown files, 512 KiB each and 4 MiB total. It rejects linked files and uses file stems and content hashes for IDs and revisions. Use a host-controlled directory, list readers explicitly or specify `readers: 'tenant'`. Recreate the app after changes. Use a [Knowledge adapter](knowledge-api.md) for live revocation.
- `skills: { directory: './skills', names: ['returns'] }` selects trusted local Skills. Use [loadExtensions](app-extensions.en.md) for plugins and MCP tools.
- History is off by default. `memory: true` keeps the caller’s input in process memory and requires a thread. Use `retain` to redact or return `null` to skip a turn. Existing memory adapters are supported.

## Reference authorized knowledge sources and models

Use an SDK built from the current source for this section. The server supplies `policySource`, `approvedModel` and `authenticate`. The app uses `name` to match the source's application allowlist and explicitly selects the source revision and model.

```ts
import { createApp, createKnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/app'

const registry = createKnowledgeRegistry({
  tenant: 'shop',
  sources: [{
    ref: 'returns', name: 'Returns policy', revision: 1,
    apps: ['support'], knowledge: policySource,
  }],
})
const models = new Map([['approved', approvedModel]])
const app = await createApp({
  preset: 'customer-service', tenant: 'shop', name: 'support', authenticate,
  knowledge: { ref: 'returns', revision: 1, registry },
  model: { ref: 'approved', models },
})
```

`registry.list('shop')` returns source names, references, revisions and application allowlists for a server-side catalog. `registry.resolve(tenant, app, ref)` resolves the sole registered revision for that tenant and application. Preset creation fails for unknown references or a revision mismatch. References resolve locally. Retrieval applies the adapter's document permissions, and registered sources revalidate historical evidence by default. Choose either direct configuration or a reference for each field.

### Releases and history

- With `createKnowledgeRegistry`, conversation and task reads recheck every passage shown to the model under the current user's permissions, including uncited passages. The manifest stores the source binding, query digest, passage IDs, revisions and content digests. It adds no passage bodies. The conversation store still holds questions and answers and requires host access controls.
- Revalidation uses batched `reload` by ID or repeats the original search. Missing evidence, a changed binding or a search that no longer returns every passage blocks the entire snapshot. Sending and answering forms rechecks prior history first. Use a new conversation and task version when switching bindings. For custom adapters, bump `revision` or change `knowledge.bindingId` when changing the target or authorization policy and recreate the app.
- Strict memory uses only user turns. The `retain` callback receives empty assistant text and only `user` can be retained. Collect follow-up information with `prepare` before retrieval. In-run questions, native questions and tools requiring approval are unsupported. For search-only sources, a prepared prompt goes to the model while the original user input remains the search query. See [task result reads](task-client.en.md#protected-knowledge-results).
- Direct adapters and directory snapshots retain their existing behavior. Custom adapters can opt in with `revalidateHistory: true` and a stable `bindingId`. Supply `conversations.authorize` and allow only tools and plugins approved to process the retrieved data.

## Integrated services

Pass `extensions` (an `ExtensionOptions` object or a `dsh.extensions.json` path; see [Load DSH extensions](app-extensions.en.md#dshextensionsjson)), `storage`, `tasks` and `conversations` directly to the preset. `app.handler` routes requests to the enabled services. `tasks: true` enables manual claims. For automatic dispatch, configure [tasks.scheduler](app-worker.en.md). Conversation history and model memory have separate policies. The [refund walkthrough](refund.en.md#createapp) shows both authorization and storage.

## resolvePreset

Use `const config = await resolvePreset(options)` before passing the same config to `await createApp(config)` and `createAppTasks(config, workerOptions)`. Never log resolved credentials. See the [preset example](../examples/presets/orders.mjs) and [task recovery](task-client.en.md).
