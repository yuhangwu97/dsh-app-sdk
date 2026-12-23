# React and Vue chat components

Use [createTaskClient and useDshTask](task-client.en.md) to restore or cancel tasks after a page reload. In v0.7.0, enable [followApproval](task-client.en.md#followapproval) to keep tracking a task through approval.

Use a [browser client](composed-app.en.md#createclient) with a ready-made view or build your own. The factories accept your framework instance. The HTTP client works without either framework. The factories are available from [SDK v0.4.0](quickstart.md).

## Local demo

Run the following commands at the root of a [`main` checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/main).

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

## Persistent chat and follow-up forms

**New in v0.6.0.** Use the v0.8.0 gateway and client together. Try the [refund example](refund.en.md). Enable `conversations` on a preset app and mount `app.handler`. Pass a stable, authorized `thread` and omit `query`. Without `persist`, the original streaming and local message behavior remains unchanged.

```ts
const client = createClient({
  mode: 'app', baseURL: '/ai', token: getSessionToken, cards: true,
})
const chatProps = { client, thread: 'returns-A41', persist: true, intervalMs: 1000 }
```

Render `<DshChat {...chatProps} />` in React or `<DshChat v-bind="chatProps" />` in Vue. Register [business cards](#business-cards) through `components` to show order details alongside a question. The component reads the thread on mount, updates the same turn as it progresses and polls every 1000 ms by default. Allowed intervals range from 250 to 60000 ms.

| Status | View |
| --- | --- |
| `running` | Saved progress or public text. The cancel button requests cancellation on the server |
| `waiting_input` | A text field, textarea, single or multiple selection, date, confirmation or single file. Submissions include the current question ID. Reloading discards unfinished drafts |
| `pending_approval` | Another authorized user reviews the request. The applicant can refresh progress |
| `completed`, `rejected`, `cancelled`, `failed` | Displays the authorized outcome and stops polling. Use the business receipt to verify writes |

For a custom UI, call `useDshChat(chatProps)` and render `chat.turns` with each turn's status, question, cards and citations. The default stream's `chat.messages` retains its original types. Use `chat.answer?.(turn.id, answers, turn.question.id)`, `chat.cancelTurn?.(turn.id)` and `chat.refresh?.()`. Refresh only reads. After transient failures the view retries reads up to four times with backoff. Check the original request if `chat.conversationError` persists.

When using `client.conversations` directly, supply a unique `turnId` to `send(thread, input, { turnId })`. Send and answer acknowledgements re-read the current stored row: `send` may return `running` while the agent finishes, so keep polling with `read(thread)`; `answer` and per-turn `authorize` see the complete current turn (persisted question, cards, citations), and a concurrent finish is reflected in the latest stored state. If the response is lost, call `read(thread)` to locate that turn. Call `answer(thread, turn.id, answers, { questionId: turn.question.id })` with the active question. A multiple selection is a string array, a checked confirmation sends `'true'`, and empty optional fields are omitted. On the separate reviewer page, use the reviewer's own client to call `review(thread, turnId, decision, { owner })` with the applicant's identifier. Decision values are `approve`, `reject` and `reconcile` for receipt lookup. The reviewer does not receive the applicant's thread history.

Use `const { threads } = await client.conversations.list()` to retrieve up to 32 recent thread IDs authorized for the active identity. Pass the selected ID as `thread` to restore the view without sending another message. See the [conversation HTTP contract](conversations.openapi.json).

### Business attachments

Each `file` field accepts one file. Supply the following `uploadFile` prop to `DshChat`. The host attachment service handles permissions, file types, size limits, uploads and cleanup. On form submission, the component calls the host service and includes only the returned reference in the answer. Use a nonblank string of up to 256 characters. Never return file contents, Base64, data URLs or credentials. The business service must recheck ownership and access before using the reference.

```ts
const uploadFile: ChatProps['uploadFile'] = async (file, ctx) => {
  const { thread, turnId, questionId, field, signal } = ctx
  const receipt = await attachments.upload(file, { thread, turnId, questionId, field, signal })
  return receipt.reference
}
```

Import the `ChatProps` type from the SDK's `/client` entry. The host supplies `attachments`. Without an upload handler the file picker is disabled with a message, and a required file blocks submission. Upload failure keeps the form open without sending an answer. The host should deduplicate retries by question and field and clean up unused attachments.

The component never writes tokens, answers or chat history to persistent browser storage. Replace the client and unmount the view when identity changes. Unmounting, `stop()` and `clear()` end local synchronization without reversing business actions. Restoring across server restarts requires persistent storage and valid access. The history displayed to users is separate from model memory.

## Business cards

Business cards are available from v0.5.0. Import the factories from the [standalone client](light-client.en.md) or the full SDK’s `/client` entry. The v0.4.0 client can still show text and citations. In the local demo, choose the order lookup and expand **查看计算依据**. Both [React](../examples/chat-ui/react.mjs) and [Vue](../examples/chat-ui/vue.mjs) render the [same order card](../examples/chat-ui/order-card.mjs) from the actual tool result. A refund request shows only the pending approval.

**Select public fields on the server.** In this [composed app](composed-app.en.md), the authorized `getOrder` tool returns `{ id, elapsed, period }`. The host supplies the application config and checks display access again using the current principal and order.

```ts
const app = await createApp({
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
