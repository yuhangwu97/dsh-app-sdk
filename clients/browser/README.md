# DSH App Client

A standalone ESM client for an existing DSH App SDK gateway. The package contains the same Fetch, JSON and SSE client as `@yuhangwu97/dsh-app-sdk/client`. It has no runtime dependencies. The application supplies React or Vue only if it needs the corresponding chat view.

Build from the [SDK repository](https://github.com/yuhangwu97/dsh-app-sdk) with Node.js 24.9+ and `npm ci --ignore-scripts` followed by `npm run pack:client`. Copy the resulting `.tgz` into your application and install it with `npm install --ignore-scripts ./yuhangwu97-dsh-app-client-0.4.0.tgz`. The version identifies the local archive. No registry release is required.

```ts
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const result = await client.run('How long is the return window?')
if (result.status === 'completed') console.log(result.text)
```

Mount the gateway under `/ai` and supply `getSessionToken` in your host. It returns a raw session token for the current user. Keep model credentials on the server. For Node.js clients use an absolute URL.

`/client` aliases the root entry. Use `@yuhangwu97/dsh-app-client/vercel` for the `chat` and `ask` transport. The build uses TypeScript 5.9.3. Include DOM types in TypeScript consumers.

[中文接入](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.md) · [English guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md)
