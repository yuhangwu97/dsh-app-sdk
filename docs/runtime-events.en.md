# Stream application events and text

Build [the `main` source](composed-app.en.md) with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and run the [offline example](../examples/stream.mjs). Use one method per request. Each call starts a separate run.

```sh
node examples/stream.mjs
node examples/stream.mjs --text
```

The example uses a scripted model by default. To send its public prompt to a paid provider, set `DEEPSEEK_API_KEY` on the server and explicitly enable `USE_DEEPSEEK=1`.

## app.stream

Choose `stream` when the UI needs progress, citations or [approval requests](tool-approval.en.md). The host supplies a session validator, a model and a tenant. Only enable `publicText` for a public prompt whose unverified response can safely be shown immediately.

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({ tenant, authenticate, model, publicText: true })
for await (const event of app.stream(session, question, { signal })) {
  if (event.type === 'text.delta') appendPreview(event.text)
  if (event.type === 'run.finish') replacePreview(event.result.text)
  if (event.type === 'run.error') clearPreview()
}
```

| Event | How to handle it |
| --- | --- |
| `run.start` | Show progress. Authentication may still fail. |
| `knowledge.search` | Indicate that retrieval is starting. |
| `tool.start` | Show `name`. The tool can still deny access. |
| `tool.result` | The tool returned successfully and passed access checks. Only its name is exposed. |
| `text.delta` | Append `text`. By default this is a single verified answer. |
| `citation` | Save `citation.id` and `citation.revision`. |
| `usage` | Read `modelCalls` and `usage`. Token counts can be unavailable. |
| `approval.required` | Stop and pass `result.runId` and `result.approval` to the review flow. |
| `run.finish` | Replace the preview with `result.text` and use the final citations. |
| `run.error` | Discard unconfirmed text and report `code`. Browser events may also include `status` and `requestId`. |

The last three events are alternative terminal outcomes. If the connection closes without one, treat the outcome as unknown. Check the original receipt before attempting any further write.

### Browser delivery

Use the same event handling with a `mode: 'app'` client. Supply a current business session token and mount the service behind the trusted `/ai` proxy.

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { signal })) {
  if (event.type === 'approval.required') showReview(event.result)
  else handleEvent(event)
}
```

The [HTTP route](composed.openapi.json) sends `status`, optional `heartbeat` and `progress` frames, then `response` or `error`. The client derives final events from the complete response. Go and Python non-composed clients apply the same strict SSE validation as the browser/JS parser — see [client compatibility](client-compatibility.md). HTTP 200 alone does not confirm success. Existing explicit client modes keep their original `status` and `result` events.

## app.streamText

For a server caller that only needs text, iterate the strings directly. Failures throw `AppError`. Applications configured with approvals must use `stream` so the caller can handle a pending decision.

```ts
for await (const text of app.streamText(session, question, { signal })) {
  process.stdout.write(text)
}
```

## When previews are safe

By default the SDK holds text until validation completes. The composed application rejects `publicText: true` alongside knowledge, memory, approvals, tools, active Skills or plugins. Structured generation never streams previews. Once sent, text cannot be recalled, and cancelling a request cannot undo a business change.

The model bridge observes visible DeepSeek Messages text blocks or the first OpenAI-compatible choice's `delta.content`. It omits separate reasoning fields, raw frames, tool inputs and tool outputs. The model can still include sensitive data in visible text. Providers or proxies that buffer output may deliver only one chunk. If a model retries after preview delivery or the final response differs from the preview, the run fails.

## Low-level agent callbacks

For direct `createAgent` use, attach `onEvent` to a dedicated instance. Its callback receives `text.delta`, `tool.start` and `tool.result` across all its requests. Never bind a user-specific stream to a shared agent or pass an agent with public previews into `askKnowledge`.

```ts
import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({
  model, publicText: true,
  async onEvent(event) {
    if (event.type === 'text.delta') await appendPreview(event.text)
  },
})
const final = await agent.run('Write a short spring poem.', principal, signal)
replacePreview(final.text)
```

The runtime waits for asynchronous callbacks. Callback failure stops the run, and cancellation or timeout can interrupt a blocked callback.
