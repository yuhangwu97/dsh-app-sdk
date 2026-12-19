# Build an app from a preset

**On main** · [Complete a refund](refund.en.md) with one preset, generated UI, interactive questions, persistent conversations and receipt reconciliation. Use a matching source build for both sides.

Presets ship with [SDK v0.5.0](quickstart.md). Run the commands below in a [v0.5.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.5.0) with Node.js 24.9+. The offline example uses synthetic orders and a scripted model.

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

`listen` returns a loopback-only Node HTTP server. Call `server.close()` when done or mount `app.handler` in your own server. Existing synchronous calls, explicit modes and [HTTP v1](composed.openapi.json) remain available. Pick either a mode or a preset.

| Preset | Max model calls | History turns | Use case |
| --- | --- | --- | --- |
| chat | 2 | 8 | Conversation and clarification |
| knowledge | 2 | 4 | Cited answers, knowledge required |
| customer-service | 4 | 6 | Answer from policy and receipts |
| assistant | 6 | 8 | Use multiple tools |
| workflow | 8 | 4 | Follow and report steps |
| research | 8 | 4 | Compare sources, knowledge required |
| review | 3 | 2 | Explain findings and evidence |

Override defaults via `instructions`, `maxModelCalls` or individual `context` fields. History defaults to 8192 bytes. Presets never install tools, grant access or start workers.

- The directory reader snapshots up to 128 non-hidden top-level Markdown files, 512 KiB each and 4 MiB total. It rejects linked files and uses file stems and content hashes for IDs and revisions. Use a host-controlled directory, list readers explicitly or specify `readers: 'tenant'`. Recreate the app after changes. Use a [Knowledge adapter](knowledge-api.md) for live revocation.
- `skills: { directory: './skills', names: ['returns'] }` selects trusted local Skills. Use [loadExtensions](app-extensions.en.md) for plugins and MCP tools.
- History is off by default. `memory: true` keeps the caller’s input in process memory and requires a thread. Use `retain` to redact or return `null` to skip a turn. Existing memory adapters are supported.

## resolvePreset

Use `const config = await resolvePreset(options)` before passing the same config to `createApp(config)` and `createAppTasks(config, workerOptions)`. Never log resolved credentials. See the [preset example](../examples/presets/orders.mjs) and [task recovery](task-client.en.md).
