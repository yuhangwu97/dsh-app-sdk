# Complete an order refund in the original conversation

Use the [v0.8.0 refund example](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.8.0/examples/refund). Existing v0.5.0 interfaces remain available. For conversation recovery and approval receipts, install [SDK v0.8.0](quickstart.md) on the gateway and use its `/client` entry or the matching [standalone client](light-client.en.md) in the browser.

## Run locally

From the repository root with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+), run the following commands. This loopback demo runs DeepSeek Harness with a scripted model, synthetic identities, orders and a simulated ledger. It requires no API key and moves no money. Use fictional data only.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/refund/server.mjs
```

Open the [customer chat](http://127.0.0.1:4321/). Set `PORT` to change the port. The local switch lets you act as two users. Use separate authenticated sessions in production.

| Action in the Chinese demo | Expected result |
| --- | --- |
| Click 帮我申请退款 and reload | The assistant asks which order to refund. Select A41 or A42 within the 180-second run window |
| Submit A41, expand 申请退款 and click 填写退款信息 | The generated card shows the order ID, status and action. The form shows the server-calculated ¥299 |
| Reload, choose 商品破损, check the box and submit | The pending form survives reload. Re-enter any unsent draft. The background task requests approval and the waiting state survives reload |
| Open 进入主管审批, approve and return to the customer | The original request shows ¥299 and receipt RET-A41-1, including after reload. The order action disappears |
| Request A42 and select 拒绝申请 as manager | The original turn shows a rejection. The ledger has no additional refund |

Stop with Ctrl+C and restart with `node examples/refund/server.mjs --lost-reply`. Repeat the A41 flow. The simulated ledger commits before the response is lost. The customer sees 正在核对原单回执. As manager, select 核对原单, then return to the original message. The console should show a single ledger entry for A41.

![Customer view after the original A41 receipt is reconciled](assets/refund-receipt.png)

## createApp

The [server example](../examples/refund/server.mjs) connects the business adapters to a single preset. This excerpt assumes the host supplies authentication, model, tools, policies and shared storage.

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'customer-service', name: 'returns', tenant: 'shop',
  authenticate, model, storage: store,
  extensions: { tools: [chooseOrder, getOrder, refund] },
  cards: { getOrder: { fields: ['id', 'status'], authorize: canReadOrder } },
  conversations: { authorize, reviewer, prepare },
  approvals: { name: 'refund', version: '1', store },
  tasks: { scheduler, readResult },
})
await app.listen(4321)
```

Mount `app.handler` on an existing Node server or use the loopback listener above. The handler provides `POST /v1/app` and adds `/v1/tasks` and `/v1/conversations` when configured. Call `await app.close()` at shutdown. The host closes its own HTTP server. Synchronous `createApp`, `resolvePreset` and `createAppTasks` calls remain supported.

- `storage` defaults to process memory and is shared by conversations and tasks unless overridden. Pass `approvals.store` explicitly. `memory` controls model context independently of visible conversation history.
- `tasks: true` enables manual tasks. Automatic dispatch requires a [scheduler](app-worker.en.md) with `session`, `deliver`, `reconcile` and a store with task scanning. Use `readResult` to recheck the owner and original record and return displayable text. Without it, chat only reports task completion.
- `conversations: true` works for a simple app with no protected resources. For tools, knowledge, memory, extensions, approvals or `prepare`, supply `authorize(owner, thread, turn?)`. Verify the thread, then the resources behind each turn. Cards also recheck selected fields and `cards.*.authorize`. Deny access to history after revocation.

## Two ways to ask for input

1. A foreground tool can `await ctx.ask(form)`. Validated answers continue the live call. Here `chooseOrder` offers only eligible orders owned by this customer. Enable `conversations.nativeQuestions: true` for Harness `ask_user_question`. Plan and authorization decisions stay separate. A live question survives a browser refresh within the original deadline.
2. `conversations.prepare(ctx)` runs on send and after each validated answer. `return ctx.ask(form)` stores the pending form and releases the runtime. After receiving `ctx.answers`, return `{ input, background: true }` to queue work with a stable `ctx.taskId`. Reserve business writes for the approved tool. Verify prices, revisions and ownership in the order service.

Fields support text, textarea, select, multiselect, date, confirm and single file, with up to 16 fields and 32 options per choice field. The host [uploadFile](chat-ui.en.md) hook uploads a file and supplies a reference up to 256 characters long. Check ownership again before use. A checked box cannot approve a tool.

## client.conversations

The [browser example](../examples/refund/page.mjs) uses React. Vue accepts the same [DshChat](chat-ui.en.md) props. With `persist` enabled the component restores the thread and polls the current turn. Default local messages and streaming remain unchanged.

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: location.origin, token: getSession, cards: true })
const chatProps = { client, thread: 'returns', persist: true, intervalMs: 1000 }
const { threads } = await client.conversations.list()
const { turns } = await client.conversations.read(chatProps.thread)
```

| Custom UI method | Contract |
| --- | --- |
| `send(thread, input, { turnId })` | Omit the ID to generate it. Reuse the ID and input on transport retries. One active turn per thread. The acknowledgement re-reads the current stored row and may return `running`; keep polling with `read(thread)` |
| `answer(thread, turnId, answers, { questionId })` | Use the current `turn.question.id`. Stale or repeated answers return 409. Unknown fields and invalid choices return 400. The acknowledgement and per-turn `authorize` see the complete current turn |
| `cancel(thread, turnId)` | Request cancellation of eligible work. Closing the tab does not cancel the task. Cancellation cannot undo an approval or a committed write |
| `review(thread, turnId, decision, { owner })` | A separate reviewer client sends `approve`, `reject` or `reconcile`. The server resolves the original approval and checks both the conversation and the tool policies. Review responses omit customer history |
| `read(thread)` | The applicant reads the original thread. Supply `conversations.receipt` for synchronous approvals or `tasks.readResult` for background receipts |

See the [HTTP contract](conversations.openapi.json), [tool approvals](tool-approval.en.md) and [task recovery](task-client.en.md). The recent index holds up to 32 thread IDs. Each thread allows 32 turns and 512 KiB. Start a new thread when full. Tenant, app name, conversation version, user and thread scope the history.

## Generate UI from OpenAPI

Generate into a new directory and compare with the [example output](../examples/refund/generated/ui.mjs). `--ui` adds React and Vue cards, tables and confirmation forms alongside tools and type declarations. The host binds actions. This example forwards the selected order to a refund form.

```sh
node dist/cli.js add openapi examples/openapi-wizard/orders.json \
  --select getOrder:id,status --select listOrders:id,status \
  --ui --output ./refund-ui
```

## Recovery in production

Restarting this demo clears memory. Persist conversations, tasks, approvals, requests and receipts in production. Use atomic compare-and-swap and business idempotency keys. Interrupted foreground runs expire as failed. Check the original order before taking further action. Use `prepare` and durable storage for forms that must survive process restarts. Public streams restore saved text only. Protected responses appear after validation. Check the order revision, apply the change and save its receipt in one transaction. When the outcome is unknown, query by the original key without issuing another refund.
