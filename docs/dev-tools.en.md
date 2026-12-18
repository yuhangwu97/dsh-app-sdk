# Inspect an application locally

## dsh-app dev

Use Node.js 24.9+ from the repository root. Install dependencies with `npm ci --ignore-scripts` first.

```sh
npm run build:core
node dist/cli.js dev
```

Open the printed `origin` and click **运行应用**. The offline demo always uses order A41, a seven-day policy and a scripted model. No model credentials are needed. Choose a port with `--port 4320` or let the OS pick one. Use Ctrl+C to exit.

The timeline shows elapsed milliseconds for [app.stream](runtime-events.en.md#appstream) events, model calls and tokens. Look for a search, a tool call and return, text, a citation, usage and a completed run. Missing usage displays a dash. Adjacent text fragments share a row. The page retains the latest 200 rows of this run. Approval requests show a summary. Use [app.resume](tool-approval.en.md#appresume) on the host to review them.

**停止** disconnects and signals cancellation. Reconcile any external actions before trying again.

## startAppDebugger

Provide a trusted local ESM module with a default export of `{ app, session }`. Include `thread` for memory, and optionally `query` for knowledge. Try the [local module](../examples/debug.mjs) with `node dist/cli.js dev ./examples/debug.mjs --port 4320`.

For programmatic use, start the inspector in your server process and call `await inspector.close()` when done.

```ts
import { startAppDebugger } from '@yuhangwu97/dsh-app-sdk/tooling'

const inspector = await startAppDebugger({ app, session })
console.log(inspector.origin)
```

The inspector binds to IPv4 loopback and checks Host, Origin and a page token. It accepts one active turn, 4096 UTF-16 units per question and 16 KiB per body. It signals cancellation after 120 seconds. The session stays on the server. The inspector saves no history. Application memory, audit and quota still apply.

Use a trusted single-user machine without forwarding the port. Modules execute locally and can call real models or write to external systems. Prefer isolated accounts and read-only tools. For embeddable views see [React and Vue](chat-ui.en.md).
