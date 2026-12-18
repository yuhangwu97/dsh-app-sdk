# React and Vue chat components

Use a [browser client](composed-app.en.md#createclient) with a ready-made view or build your own. The factories accept your framework instance. The HTTP client works without either framework. The factories are available from [SDK v0.4.0](quickstart.md).

## Local demo

From the root of a v0.4.0 checkout, run the following commands.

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
