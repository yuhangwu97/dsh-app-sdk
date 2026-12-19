# Build an app from a preset

**v0.8.0 preview on main** · [Replenish stock](replenishment.en.md) with [mapped connectors](connector-mapping.en.md), [directory roles](office-identity.en.md) and [sequential approvals](inbox.en.md). See [six domain templates](business-templates.en.md).

**New in v0.7.0** · [Office agents](business.en.md) connect HR, finance, inventory, procurement, sales and support through one `createApp` call. Select from eight queries and seven actions requiring approval.

**New in v0.6.0** · [Complete a refund](refund.en.md) using a single preset app, [interactive questions and forms](chat-ui.en.md#persistent-chat-and-follow-up-forms), [conversation recovery](refund.en.md#clientconversations), [approval receipts](task-client.en.md#followapproval) and [generated React or Vue components](openapi-tools.en.md#generate-react-and-vue-views).

[SDK v0.7.0](quickstart.md) extends the preset entry point introduced in v0.5.0. Run the commands below in a [v0.7.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) with Node.js 24.9+. The offline example uses synthetic orders and a scripted model.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/presets/orders.mjs
```

## createApp

Only calls with a preset are asynchronous. Supply a host-owned `authenticate` function that verifies a session and returns `{ tenant, user }` or `null`. The explicit `'deepseek'` shortcut reads `DEEPSEEK_API_KEY` on the server. Model requests may incur charges. Existing model objects work too.

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'customer-service', tenant: 'shop', authenticate,
  model: 'deepseek',
  knowledge: { directory: './policies', readers: ['lin'] },
})
const server = await app.listen(3000)
```

`listen` returns a loopback-only Node HTTP server. Call `await app.close()` to shut down the listener, conversations and scheduler. If you mount `app.handler` on your own server, close that HTTP server separately. Existing synchronous calls, explicit modes and [HTTP v1](composed.openapi.json) remain available. Pick either a mode or a preset.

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

## Integrated services

Pass `extensions`, `storage`, `tasks` and `conversations` directly to the preset. `app.handler` routes requests to the enabled services. `tasks: true` enables manual claims. For automatic dispatch, configure [tasks.scheduler](app-worker.en.md). Conversation history and model memory have separate policies. The [refund walkthrough](refund.en.md#createapp) shows both authorization and storage.

## resolvePreset

Use `const config = await resolvePreset(options)` before passing the same config to `createApp(config)` and `createAppTasks(config, workerOptions)`. Never log resolved credentials. See the [preset example](../examples/presets/orders.mjs) and [task recovery](task-client.en.md).
