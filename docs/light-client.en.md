# Standalone lightweight client

Use `@yuhangwu97/dsh-app-client` to connect to an existing DSH App SDK gateway. The package builds the same sources as the full SDK’s `/client` and `/vercel` entries. It ships ESM and declarations with zero runtime dependencies. Supply React or Vue only for the corresponding chat view. Keep app creation, model calls, authorization and tools on the server.

## Install with npm

Install the [GitHub Release v0.12.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) tarball while first npm publication is pending. For [task recovery](task-client.en.md) and [business cards](chat-ui.en.md#business-cards), enable those features on the same `0.12.0` server.

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

## createClient

Enable `getStock` and `reserveStock` on the [office agent](business.en.md) for this example. It assumes a same-origin gateway under `/ai`. Supply `getSessionToken` to retrieve the current user’s raw session token without the `Bearer ` prefix. Keep provider keys on the server.

```ts
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const result = await client.run('Check USB-C stock in WH01 and request a reservation for two units.')
if (result.status === 'completed') console.log(result.text)
else console.log(result.runId, result.approval.message)
```

Use one `client` for HR, finance, inventory, procurement, sales and support. The server selects the available operations in `business`, checks permissions and holds downstream credentials. The frontend calls `client.run` or `client.stream` for all six domains.

On `pending_approval`, display the summary and pass the original `runId` to the host review flow. After another authorized user decides, the server calls `app.resume`. The applicant checks the original receipt through the host to confirm the reservation. Recover a lost response by looking up that receipt before considering any new request.

Use a browser with Fetch, Streams and `AbortSignal.any`. Node.js clients need an absolute HTTPS URL. HTTP is allowed for loopback. Omit the `/v1/app` suffix. The build uses TypeScript 5.9.3. Include DOM types in TypeScript consumers. Supply `{ thread }` per call when the server enables memory.

| Existing import | Standalone entry | Use |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk/client` | `@yuhangwu97/dsh-app-client` or its `/client` alias | [JSON and SSE](client-compatibility.md), [React and Vue](chat-ui.en.md) |
| `@yuhangwu97/dsh-app-sdk/vercel` | `@yuhangwu97/dsh-app-client/vercel` | `createDshTransport` for `chat` and `ask` |

Existing applications can keep the full SDK. If migrating, use one import source throughout the consumer so `instanceof ClientError` refers to the right class.

## Stream protocol

Non-composed calls (`run`, `chat`, `team`, `search`, `ask`, `sync`) use the same strict SSE contract as the browser/JS client. The stream opens with a `status` event whose JSON is `{"status":"processing"}`; optional `heartbeat` events must carry `{}`; exactly one terminal `response` (or an `error` after processing) is allowed. After `response` only comments or blank lines may appear until a clean EOF. Extra frames, stray or unknown fields, duplicate `event`/`data` fields, data without an event, a wrong first status, a heartbeat with fields, or an unterminated tail fail with `INVALID_RESPONSE`; EOF before the terminal frame fails with `INCOMPLETE_STREAM`. A terminal `error` resolves immediately with its allowlisted code without draining the tail. `progress` events are composed-app only; abort, timeout, size-limit and privacy behaviour are unchanged. Go and Python previously returned on the first `response` frame without validating processing or the tail; upgrade both gateway and client together.

## Restore a conversation

Enable `conversations` on a preset gateway. Use the `client` above to retrieve an authorized thread for the current user.

```ts
const { threads } = await client.conversations.list()
const [thread] = threads
if (thread) {
  const { turns } = await client.conversations.read(thread)
  console.log(turns.at(-1)?.status)
}
```

Pass a stable `thread` and `persist: true` to the [React or Vue chat component](chat-ui.en.md#persistent-chat-and-follow-up-forms) to restore questions, forms and pending approvals. Custom views can use [client.conversations](refund.en.md#clientconversations) to answer questions and retrieve receipts. For task subscriptions, enable [followApproval](task-client.en.md#followapproval) to observe the approval outcome.

## Resume a task and display cards

When the gateway enables the task route, supply the original `taskId` and an abort `signal` for the observer. After a page reload, resume reading the same task. Do not resubmit writes.

```ts
for await (const state of client.tasks.watch(taskId, { signal })) {
  console.log(state.status)
}
```

To display business cards, opt in with `cards: true` when creating a composed client. The server must explicitly allow the returned fields. Render validated values with locally registered components.

## Install offline

Save the client TGZ and the matching `SHA256SUMS` from [GitHub Release v0.12.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) together and run the following commands there.

```sh
archive=yuhangwu97-dsh-app-client-0.12.0.tgz
grep -F "  $archive" SHA256SUMS | shasum -a 256 -c - &&
  npm install --offline --ignore-scripts --no-fund --no-audit "./$archive"
```

The [rolling TGZ](https://yuhangwu97.github.io/dsh-app-sdk/downloads/client/dsh-app-client.tgz) tracks main and has its own [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/client/SHA256SUMS) and [build revision](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SOURCE_COMMIT).

## Pack from source

From a [`v0.12.0` checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.12.0) with Node.js 22+, install build dependencies once and pack the client (the client build does not run the DSH-backed runtime).

```sh
npm ci --ignore-scripts
npm run pack:client
```

Allow the second command to run the client’s `prepack` compilation step. It writes `yuhangwu97-dsh-app-client-0.12.0.tgz` in the repository root. Record the source revision and digest when distributing the archive. Consumers need only the TGZ.

## Run locally

After packing, start the [offline example server](../examples/app-server.mjs) from the repository root.

```sh
npm run build:core
node examples/app-server.mjs
```

In another terminal at the same root, copy the [client example](../examples/light-client.mjs) and archive into a new directory. Each invocation sends one synthetic turn.

```sh
demo="$(mktemp -d)"
cp examples/light-client.mjs yuhangwu97-dsh-app-client-0.12.0.tgz "$demo/"
cd "$demo"
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./yuhangwu97-dsh-app-client-0.12.0.tgz
node light-client.mjs
node light-client.mjs --json
```

The SSE example starts with `run.start` and shows the seven-day policy at `run.finish`. The JSON example returns `completed`. Both use the synthetic `demo` session on loopback port 4319. Stop the server with Ctrl+C.
