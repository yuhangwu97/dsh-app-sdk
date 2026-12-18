# Standalone lightweight client

Use `@yuhangwu97/dsh-app-client` to connect to an existing DSH App SDK gateway. The package builds the same sources as the full SDK’s `/client` and `/vercel` entries. It ships ESM and declarations with zero runtime dependencies. Supply React or Vue only for the corresponding chat view. Keep app creation, model calls, authorization and tools on the server.

## createClient

Use the [rolling TGZ](https://yuhangwu97.github.io/dsh-app-sdk/downloads/client/dsh-app-client.tgz), its [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/client/SHA256SUMS) and [source revision](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SOURCE_COMMIT) for a frontend-only install. Save the archive and checksum in an empty directory. This build includes [task recovery](task-client.en.md) and [business cards](chat-ui.en.md#business-cards). Use a matching server.

```sh
shasum -a 256 -c SHA256SUMS
npm install --ignore-scripts ./dsh-app-client.tgz
```

## Pack from source

Use a main branch revision with `clients/browser`. From the repository root with Node.js 24.9+, install build dependencies once and pack the client.

```sh
npm ci --ignore-scripts
npm run pack:client
```

Allow the second command to run the client’s `prepack` compilation step. It writes `yuhangwu97-dsh-app-client-0.4.0.tgz` in the repository root. The version identifies this local archive. There is no separate npm release yet. Record the source revision and digest when distributing the archive. Consumers need only the TGZ.

## Connect to a gateway

Copy the archive to the application root and install it there.

```sh
npm install --ignore-scripts ./yuhangwu97-dsh-app-client-0.4.0.tgz
```

This example assumes a same-origin gateway under `/ai`. Supply `getSessionToken` to retrieve the current user’s raw session token without the `Bearer ` prefix. Keep provider keys on the server.

```ts
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const result = await client.run('How long is the return window?')
if (result.status === 'completed') console.log(result.text)
else console.log(result.runId)
```

Use a browser with Fetch, Streams and `AbortSignal.any`. Node.js clients need an absolute HTTPS URL. HTTP is allowed for loopback. Omit the `/v1/app` suffix. The build uses TypeScript 5.9.3. Include DOM types in TypeScript consumers. Supply `{ thread }` per call when the server enables memory.

| Existing import | Standalone entry | Use |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk/client` | `@yuhangwu97/dsh-app-client` or its `/client` alias | [JSON and SSE](client-compatibility.md), [React and Vue](chat-ui.en.md) |
| `@yuhangwu97/dsh-app-sdk/vercel` | `@yuhangwu97/dsh-app-client/vercel` | `createDshTransport` for `chat` and `ask` |

Existing applications can keep the full SDK. If migrating, use one import source throughout the consumer so `instanceof ClientError` refers to the right class.

## Resume a task and display cards

When the gateway enables the task route, supply the original `taskId` and an abort `signal` for the observer. After a page reload, resume reading the same task. Do not resubmit writes.

```ts
for await (const state of client.tasks.watch(taskId, { signal })) {
  console.log(state.status)
}
```

To display business cards, opt in with `cards: true` when creating a composed client. The server must explicitly allow the returned fields. Render validated values with locally registered components.

## Run locally

After packing, start the [offline example server](../examples/app-server.mjs) from the repository root.

```sh
npm run build:core
node examples/app-server.mjs
```

In another terminal at the same root, copy the [client example](../examples/light-client.mjs) and archive into a new directory. Each invocation sends one synthetic turn.

```sh
demo="$(mktemp -d)"
cp examples/light-client.mjs yuhangwu97-dsh-app-client-0.4.0.tgz "$demo/"
cd "$demo"
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./yuhangwu97-dsh-app-client-0.4.0.tgz
node light-client.mjs
node light-client.mjs --json
```

The SSE example starts with `run.start` and shows the seven-day policy at `run.finish`. The JSON example returns `completed`. Both use the synthetic `demo` session on loopback port 4319. Stop the server with Ctrl+C.
