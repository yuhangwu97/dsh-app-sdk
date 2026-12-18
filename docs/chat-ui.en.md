# React and Vue chat components

In v0.5.0, use [createTaskClient and useDshTask](task-client.en.md) to restore tasks after a page reload or cancel them explicitly.

Use a [browser client](composed-app.en.md#createclient) with a ready-made view or build your own. The factories accept your framework instance. The HTTP client works without either framework. The factories are available from [SDK v0.4.0](quickstart.md).

## Local demo

Run the following commands at the root of a [v0.5.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.5.0).

```sh
npm ci --ignore-scripts
npm run build:core
node examples/chat-ui/server.mjs
```

Visit [React](http://127.0.0.1:4318/react) or [Vue](http://127.0.0.1:4318/vue). Set `PORT` to override the default. The [server](../examples/chat-ui/server.mjs) uses synthetic sessions, local data and scripted responses. The first suggestion shows an order and a policy citation. Try the second for approval, or type `/error` for invalid input. Never enter real data here.

## DshChat

Create one client per signed-in identity, supplying a current session token on every call. The host serves the composed handler behind `/ai`.

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
```

For [React 18+](../examples/chat-ui/react.mjs), create the factory outside render.

```tsx
import * as React from 'react'
import { createReactChat, type ChatOptions } from '@yuhangwu97/dsh-app-sdk/client'

const { DshChat, useDshChat } = createReactChat(React)
export function Support({ client, thread }: ChatOptions) {
  return <DshChat client={client} thread={thread} title="Order support" />
}
```

For [Vue 3](../examples/chat-ui/vue.mjs), use reactive props.

```vue
<script setup lang="ts">
import * as Vue from 'vue'
import { createVueChat, type ChatOptions } from '@yuhangwu97/dsh-app-sdk/client'

const props = defineProps<ChatOptions>()
const { DshChat, useDshChat } = createVueChat(Vue)
</script>
<template>
  <DshChat :client="props.client" :thread="props.thread" title="Order support" />
</template>
```

Customize `title`, `welcome`, `placeholder`, `suggestions`, the style `nonce` and CSS variable `--dsh-chat-height`. Built-in controls use Chinese labels. Enter sends and Shift+Enter inserts a line break. Content renders as plain text.

## useDshChat

For custom controls call `useDshChat({ client, thread })` inside React or Vue setup. Each call owns one conversation. In Vue pass reactive options or getters and access the returned reactive object directly.

- Read `input`, call `setInput(text)`, then `send()` or `send(text)`. A blank or concurrent send returns false. Read `isLoading`, use `stop()` to drop previews or `clear()` to reset local display. Server memory persists.
- Render `messages` by `id`, `role` and `text`. Assistant status is `streaming`, `completed`, `pending_approval`, `error` or `stopped`. Use citations only after completion. Send pending IDs to [host review](tool-approval.en.md#appresume). Reconcile possible writes on cancellation or failure.
- Changing the client, thread or query clears local messages and stops the old request. Remount or replace the client on login changes. A new token alone retains the view.
- Pass a thread with memory and a query only with knowledge. For legacy modes, `chat` requires a thread, `ask` accepts a query, and `run` and `lookup` omit both. See [streaming events](runtime-events.en.md).

## Business cards

For cards, use v0.5.0 on both ends. Import the factories from the [standalone client](light-client.en.md) or the full SDK’s `/client` entry. The v0.4.0 client can still show text and citations. In the local demo, choose the order lookup and expand **查看计算依据**. Both [React](../examples/chat-ui/react.mjs) and [Vue](../examples/chat-ui/vue.mjs) render the [same order card](../examples/chat-ui/order-card.mjs) from the actual tool result. A refund request shows only the pending approval.

**Select public fields on the server.** In this [composed app](composed-app.en.md), the authorized `getOrder` tool returns `{ id, elapsed, period }`. The host supplies the application config and checks display access again using the current principal and order.

```ts
const app = createApp({
  ...config, tools: [getOrder],
  cards: {
    getOrder: {
      fields: ['id', 'elapsed', 'period'],
      authorize: (who, data) => typeof data.id === 'string' && canReadOrder(who, data.id),
    },
  },
})
```

**Register a local function component.** Use the `DshChat` factory above and opt into cards on your composed client. The lightweight package supports the same API.

```tsx
import { createClient, type ChatCard } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken, cards: true })
const OrderCard = ({ data }: ChatCard) =>
  typeof data.id === 'string' ? <strong>Order {data.id}</strong> : null

function Orders() {
  return <DshChat client={client} components={{ getOrder: OrderCard }} />
}
```

For Vue 3 define `OrderCard` as `({ data }: ChatCard) => typeof data.id === 'string' ? Vue.h('strong', 'Order ' + data.id) : null` and pass `:components="{ getOrder: OrderCard }"`. Supply `thread` if the host enables memory. A custom view can read `message.cards` on completed assistant messages.

- Register a configured business tool without approval. Choose 1–16 distinct top-level properties from its JSON result. Values can be strings (up to 1024 UTF-16 code units), finite numbers, booleans or `null`. Names start with an ASCII letter and use up to 64 ASCII letters, digits or underscores. The names `constructor`, `prototype` and `toJSON` are reserved.
- Each turn collects at most the first eight valid candidates. A card requires a matching receipt and explicit `true` from `authorize`. Missing fields, invalid data and failed display authorization omit that card. Without a registered component the original text and citations still render. Check each field before use. Never interpolate data into HTML or spread it into DOM attributes.
- In process, `app.run`, `app.generate` and `run.finish` can carry `cards`. Over HTTP, `cards: true` sets `X-DSH-App-Cards: 1` to request cards. The header grants no permissions. Only the final [JSON or SSE result](composed.openapi.json) includes the optional array.
- Field selection applies to cards only. Limit model access at the tool, authorize every follow-up action and compute business amounts or deadlines on the host.
