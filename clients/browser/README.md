# DSH App Client

**v0.13.0** · Connect one browser client to an [office agent](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/business/) for HR, finance, inventory, procurement, sales and support. The gateway selects which of the eight queries and seven approval-backed actions to enable. The client keeps the same `run` and `stream` APIs.

A standalone ESM client for an existing DSH App SDK gateway. The package contains the same Fetch, JSON and SSE client as `@yuhangwu97/dsh-app-sdk/client`. It has no runtime dependencies. The application supplies React or Vue only if it needs the corresponding chat view.

Install the 0.13.0 GitHub Release archive in your frontend project while first npm publication is pending. Keep an existing `@yuhangwu97/dsh-app-sdk/client` import if you already depend on the full SDK.

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.13.0.tgz
```

Use the [v0.13.0 gateway](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.13.0) for task recovery, business cards and conversation history. To install offline, use the client TGZ and SHA256SUMS from the same [GitHub Release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0).

To build from source, run `npm ci --ignore-scripts` and `npm run pack:client` at the root of a local candidate checkout. Install the resulting archive in the frontend with `npm install --save-exact --ignore-scripts /path/to/yuhangwu97-dsh-app-client-0.13.0.tgz`. Use a gateway built from the same revision.

```ts
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const result = await client.run('Check USB-C stock in WH01 and request a reservation for two units.')
if (result.status === 'completed') console.log(result.text)
else console.log(result.runId, result.approval.message)
```

Mount the gateway under `/ai` and supply `getSessionToken` in your host. It returns a raw session token for the current user. For Node.js clients use an absolute URL.

Enable `getStock` and `reserveStock` on the gateway for this example. Keep model keys, business credentials and approval policies on the server. On `pending_approval`, display the message and pass the original `runId` to the host review flow. A separate authorized reviewer decides. Check the original receipt before reporting a reservation. See the [refund walkthrough](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/refund/) for a persistent chat with forms and receipts.

For an existing gateway with `conversations` enabled, restore the authenticated user's history by thread. Supply a stable thread ID and enable `persist` when mounting the React or Vue `DshChat` component.

```ts
const { threads } = await client.conversations.list()
if (threads.length) {
  const { turns } = await client.conversations.read(threads[0])
  console.log(turns.at(-1)?.status)
}
```

`/client` aliases the root entry. Use `@yuhangwu97/dsh-app-client/vercel` for the `chat` and `ask` transport. The build uses TypeScript 5.9.3. Include DOM types in TypeScript consumers.

[中文接入](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/docs/light-client.md) · [English guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/docs/light-client.en.md)
