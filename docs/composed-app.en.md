# Compose an application and return typed results

Use `createApp` without `mode` when one request needs more than one capability. An order assistant can read a policy, look up the current customer's order and return an answer with citations. The host owns authentication, access checks and model credentials.

## Run the order assistant

Available in `@yuhangwu97/dsh-app-sdk@0.3.0`+ with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). From a repository checkout, build once and choose a command from the table.

```sh
npm ci --ignore-scripts
npm run build
```

| Command | What to look for |
| --- | --- |
| `node examples/composed.mjs` | An answer, a policy citation, a `getOrder` receipt and token counts |
| `node examples/composed.mjs --structured` | `{ eligible: true, daysLeft: 4 }` and the source revision |
| `node examples/composed.mjs --browser` | Retrieval, tool, text, citation, usage and completion events over loopback HTTP |
| `node examples/stream.mjs` | A public text preview, offline by default |
| `node examples/openapi-tools.mjs` | Two generated tools that filter private response fields |
| `node examples/openapi-approval.mjs` | A generated refund POST that waits for a reviewer |
| `node examples/tool-approval.mjs auto` | A below-threshold refund executes directly without approval |
| `node examples/tool-approval.mjs lost-reply` | A lost response resolved by checking the original receipt |

The [order example](../examples/composed.mjs) uses synthetic records, a scripted model and a real DSH runtime. No provider credentials are needed.

## createApp

`createApp` is async: call `await createApp(...)`. It resolves to a unified `DshApp` with `handler`, `run`, `generate`, `stream`, `streamText`, `approvalStatus`, `resume`, `listen` and `close`; preset apps and non-preset composed configs also accept `extensions` (options or a `dsh.extensions.json` path; the same value as `createAgent`; single-operation `mode` configs reject it). Extensions load before compose and merge extension tools/skills/plugins: extension tools are callable in `run`/`generate`/`stream` and may be listed in `requiredTools`, extension skills add prompt instructions (keep `publicText` off), duplicate tool/plugin/skill names or missing plugin capabilities fail with `INVALID_INPUT`, approval-capable extension tools still require `approvals`, and an extension load failure rejects `createApp` before a runtime is built. For plain generation start with `tenant`, `authenticate` and `model`. Here the host also supplies a reviewed order tool and a redaction function. The session validator returns `{ tenant, user }` or `null` and may run several times per request.

```ts
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  tenant: 'shop', authenticate, model,
  instructions: 'Check the order and policy before explaining return eligibility.',
  knowledge: [{ id: 'returns', revision: '7', markdown: 'Returns are allowed within seven days of delivery.' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: redact(input) }),
  tools: [getOrder],
  requiredTools: ['getOrder'],
})
```

## app.run

Pass the business session first, then the question and any options. Reuse the same instance across requests.

```ts
const result = await app.run(session, 'Can I return order A41?', { thread: 'returns-41' })
console.log(result.text, result.citations, result.receipts)
```

- **Knowledge.** Inline Markdown is indexed in memory at creation. Omit `readers` to allow the entire tenant or provide an array of user IDs. Use a knowledge adapter for changing data and permissions. By default the current question drives retrieval. Supply `query` only with knowledge. The SDK rechecks every passage shown to the model, even uncited passages. Handle `INSUFFICIENT_EVIDENCE` without falling back to an ungrounded answer.
- **Memory.** Supply a nonblank `thread` of up to 256 characters exactly when memory is configured. Memory is read-only unless `retain` selects a turn to save. Return `null` to skip a turn. Avoid saving private tool output or passages that may later be revoked.
- **Tools.** Pass individual tools or groups from [OpenAPI](openapi-tools.en.md). A receipt confirms a successful tool call. Verify amounts and eligibility in the business service. For knowledge answers, `validateAnswer` can enforce additional checks before delivery.
- **Host settings.** Use `skills` and `plugins` for reviewed [Skills](skills.md) and [DSH plugins](dsh.md); preset apps and composed configs can also pass `extensions: './dsh.extensions.json'` (see [Load DSH extensions](app-extensions.en.md#dshextensionsjson)); `createAgent({ extensions })` retries a failed extension load on the next call (success is cached). Host-provided `name` and `instructions` become part of the prompt. Keep secrets and permissions outside it. Composed calls use the gateway's `run` operation and share admission checks, quotas, concurrency limits and audit settings. Enforce access to each resource separately.

## app.generate

Choose `generate` instead of `run` for that request. Call `generate(session, input, { output, ...options })`: the host supplies a Zod schema and TypeScript infers the type of `data`.

```ts
const decision = await app.generate(session, 'Can I return order A41?', {
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})
console.log(decision.data.daysLeft, decision.citations)
```

The schema must convert to JSON Schema. Unsupported schemas fail with `INVALID_INPUT` before tool execution. The SDK parses the output locally and validates it before saving memory. Plain generation accepts a single complete JSON code fence. With knowledge, the model returns a JSON object containing `answer` and `citations`. The schema applies to the inner answer, and `validateAnswer` receives that answer as serialized JSON.

Handle `INVALID_OUTPUT` when parsing or validation fails. The SDK never replays tools to repair formatting. Consume the validated `data` for business fields. When [approvals](tool-approval.en.md) are enabled, check `status` first. A `pending_approval` response contains a run ID and review summary instead of a final answer.

## createClient

Mount `createServer(app.handler)` with Node's `node:http` module. The dedicated [POST /v1/app contract](composed.openapi.json) accepts `input` and the applicable `thread` and `query`. A browser can call `client.run` or consume [streaming events](runtime-events.en.md). The server retains control of schemas, tools, approval decisions and credentials.

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const reply = await client.run('Can I return order A41?', { thread: 'returns-41' })
if (reply.status === 'completed') showAnswer(reply.text, reply.citations)
else showReview(reply.runId, reply.approval)
```

The proxy strips `/ai` before forwarding the request. The token callback supplies a current business Bearer session. `generate` and `resume` are server-only methods.

## Keep existing integrations working

The [four explicit modes](app.md) in v0.2.0 retain their paths, response shapes and SSE events. The Vercel adapter, Go and Python clients and existing tenant gateway keep their original contracts. When moving to composition, review the `run` permission, switch the server and browser together and handle both terminal outcomes.
