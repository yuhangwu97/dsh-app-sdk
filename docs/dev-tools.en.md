# Inspect an application locally

## dsh-app dev

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) in an npm project.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
npx --no-install dsh-app dev
```

Open the printed `origin` and click **运行应用**. The offline demo always uses order A41, a seven-day policy and a scripted model. No model credentials are needed. Choose a port with `--port 4320` or let the OS pick one. Use Ctrl+C to exit.

With a local debug module, `dsh-app dev` watches the entry module and hot-reloads its default-export target without restarting the inspector: `origin`, port and page token stay the same. A successful reload prints `[dsh-app dev] reloaded <file>` on stderr; a failed reload (syntax error, missing default export or invalid target) keeps the previous working target and prints `[dsh-app dev] reload failed; keeping previous target (<code>)`. After a successful reload the previous target's app is closed best-effort (a target top-level `close` or `app.close`; a synchronous throw or Promise rejection is ignored and does not block reload or the server); targets without `close` are unchanged. `handle.close()` is idempotent and also closes the current target's app (fixed and offline targets too). Only the entry module reloads — its static imports stay cached in Node's module graph, and query-busted entry modules and static imports cannot be evicted by Node, so restart the debugger for long sessions; offline mode (no module argument) does not watch. `close()` or Ctrl+C stops the watcher and the HTTP server.

The timeline shows elapsed milliseconds for [app.stream](runtime-events.en.md#appstream) events, model calls and tokens. Look for a search, a tool call and return, text, a citation, usage and a completed run. Missing usage displays a dash. Adjacent text fragments share a row. The page retains the latest 200 rows of this run. Approval requests show a summary. Use [app.resume](tool-approval.en.md#appresume) on the host to review them.

**停止** disconnects and signals cancellation. Reconcile any external actions before trying again.

## dsh-app test

Run offline agent tests discovered under the current directory with `npx --no-install dsh-app test [pattern] [--json]`; it discovers `**/*.agent.test.{mjs,js,ts}` and executes them with Node's test runner. No model key or network is required. See [Testing](testing.md) for `cassetteModel`, `expectToolCall` and the cassette format.

## startAppDebugger

Provide a trusted local ESM module with a default export of `{ app, session }`. Include `thread` for memory, and optionally `query` for knowledge. Save the [example module](../examples/debug.mjs) as `debug.mjs` in your project root and run `npx --no-install dsh-app dev ./debug.mjs --port 4320`.

For programmatic use, start the inspector in your server process and call `await inspector.close()` when done.

```ts
import { startAppDebugger } from '@yuhangwu97/dsh-app-sdk/tooling'

const inspector = await startAppDebugger({ app, session })
console.log(inspector.origin)
```

The inspector binds to IPv4 loopback and checks Host, Origin and a page token; hot reload only re-imports the CLI-specified entry file, never arbitrary files from requests. It accepts one active turn, 4096 UTF-16 units per question and 16 KiB per body. It signals cancellation after 120 seconds. The session stays on the server. The inspector saves no history. Application memory, audit and quota still apply.

Use a trusted single-user machine without forwarding the port. Modules execute locally and can call real models or write to external systems. Prefer isolated accounts and read-only tools. For embeddable views see [React and Vue](chat-ui.en.md).
