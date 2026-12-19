# DSH App Client

**v0.6.0** · Use v0.6.0 on both the gateway and client for `client.conversations`, `DshChat` with `persist`, dynamic forms, attachment references and receipt recovery. See the [refund walkthrough](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/refund/).

A standalone ESM client for an existing DSH App SDK gateway. The package contains the same Fetch, JSON and SSE client as `@yuhangwu97/dsh-app-sdk/client`. It has no runtime dependencies. The application supplies React or Vue only if it needs the corresponding chat view.

Install the client in your frontend project. Keep an existing `@yuhangwu97/dsh-app-sdk/client` import if you already depend on the full SDK.

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.6.0/yuhangwu97-dsh-app-client-0.6.0.tgz
```

Use the [v0.6.0 gateway](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.6.0) for task recovery, business cards and conversation history. To install offline, use the client TGZ and SHA256SUMS from the same [GitHub Release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.6.0).

```ts
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const result = await client.run('How long is the return window?')
if (result.status === 'completed') console.log(result.text)
```

Mount the gateway under `/ai` and supply `getSessionToken` in your host. It returns a raw session token for the current user. Keep model credentials on the server. For Node.js clients use an absolute URL.

For an existing gateway with `conversations` enabled, restore the authenticated user's history by thread. Supply a stable thread ID and enable `persist` when mounting the React or Vue `DshChat` component.

```ts
const { threads } = await client.conversations.list()
if (threads.length) {
  const { turns } = await client.conversations.read(threads[0])
  console.log(turns.at(-1)?.status)
}
```

`/client` aliases the root entry. Use `@yuhangwu97/dsh-app-client/vercel` for the `chat` and `ask` transport. The build uses TypeScript 5.9.3. Include DOM types in TypeScript consumers.

[中文接入](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.6.0/docs/light-client.md) · [English guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.6.0/docs/light-client.en.md)
