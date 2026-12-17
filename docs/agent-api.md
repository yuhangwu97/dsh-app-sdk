# Agent and business tool API

Use this reference with the dev.12 Node.js SDK. Follow the [Node.js guide](node-api.md) to install it. The example below looks up one order and shows where to check identity, tool execution and token usage. For HTTP clients, see the [gateway protocol](http.md).

## createAgent

`createAgent(config?: AgentOptions)` synchronously returns an object with `ready` and `run` methods. It checks tool names, plugin IDs, skills and call limits at construction. The first probe or run starts DeepSeek Harness. The host needs permission to write temporary files, listen on loopback and start child processes.

**Run a first lookup** by saving this example as `order.mjs` and running `node order.mjs`. The scripted model chooses the steps. DSH and the business tool run locally without a model key.

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const row = { id: 'A41', tenant: 'shop', owner: 'lin', status: 'shipped' }
const lookup = tool({
  name: 'lookup_order',
  description: 'Look up an order for the current user',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, args) =>
    who.tenant === row.tenant && who.user === row.owner && args.id === row.id,
  execute: () => ({ status: row.status })
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted(
    { tool: 'lookup_order', args: { id: 'A41' } },
    'Order A41 shipped.'
  ) }
})
const who = { tenant: 'shop', user: 'lin' }
const report = await agent.ready()
const result = await agent.run('Has order A41 shipped?', who)
console.log(report.profile, report.tools.join(', '))
console.log(result.runtimeStatus, result.receipts.join(', '))
console.log(result.text)
```

The first line shows the registered inventory. The second shows the execution receipt. The third is the scripted answer.

```text
sdk-minimal lookup_order
completed lookup_order
Order A41 shipped.
```

## AgentOptions

Every field is optional. Use `createAgent().ready()` to inspect an empty runtime. Supply a [Model](#model) for `run`.

| Field | Type and default | Behavior |
| --- | --- | --- |
| `tools` | `readonly BusinessTool[]`, empty | Host business tools share a namespace with plugin tools |
| `plugins` | `readonly Plugin[]`, empty | Declare tools or a nonblank `contextIncludes`. IDs must be unique. The SDK reserves `business-tools` and `app-llm-pi-ai` |
| `skills` | `readonly Skill[]`, empty | Up to eight distinct names from [loadSkill](skills.md). Instructions precede the request and grant no tool permissions |
| `model` | `Model`, no usable key by default | Script, DeepSeek or an OpenAI-compatible service |
| `requiredTools` | `readonly string[]`, empty | Host tools that must succeed on every run |
| `maxModelCalls` | Positive safe integer, 8 | Per-run model request limit. Choosing a tool and generating the answer each cost one call in the example |
| `maxTokens` | Positive safe integer, unset | Overrides `max_tokens` on each forwarded model request. Track total usage separately |
| `timeoutMs` | Integer from 1 to 2,147,483,647, default 60,000 | Separate deadlines for the probe and run. The first request can wait for both |
| `checkAccess` | `() => Promise<void>`, unset | Can run repeatedly during a request. Throw `new AppError('DENIED')` to revoke access. Returning a boolean has no effect |
| `onTrace` | `TraceSink`, unset | Receives an isolated [RunTrace](#runtrace) copy when each run ends |

Name collisions, unknown required tools and invalid limits trigger `INVALID_INPUT`. The agent snapshots its settings. Construct and probe a new agent after changing the model, skills or plugins.

## Model

Choose one configuration. When importing the SDK directly, pass the key from your server code. The SDK does not read workspace environment variables automatically.

| Configuration | Required fields | Options and defaults |
| --- | --- | --- |
| Local script | `script(request, index)` | Index starts at zero. Return text or `{ tool, args }` synchronously. The example uses `scripted(...steps)` |
| DeepSeek | Nonblank `apiKey` | Omit `protocol` or use `'deepseek'`. The default `name` is `deepseek-v4-flash` |
| OpenAI-compatible | `protocol: 'openai'`, `baseURL`, `name` and an `apiKey` outside loopback | `contextWindow` defaults to 32,768, maximum 2,000,000. `maxTokens` defaults to the smaller of 4,096 and the window size, maximum 1,000,000 and never above the window |

Both limits for a compatible model must be positive safe integers. The nested `model.maxTokens` describes the model entry. Top-level `AgentOptions.maxTokens` controls each forwarded request. Keep both within the provider's limits.

**Switch to DeepSeek** by setting a key on the server and replacing the first example's agent declaration with this snippet. The model receives the prompt and tool results. Charges may apply.

```js
const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey?.trim()) throw new Error('Missing DEEPSEEK_API_KEY')
const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { apiKey },
  maxModelCalls: 4,
  maxTokens: 1024
})
```

**Use a compatible endpoint** by passing an object like this as `model`. Choose an approved name and URL on the server. The SDK appends `/chat/completions` to the base URL.

```json
{
  "protocol": "openai",
  "baseURL": "http://127.0.0.1:8080/v1",
  "name": "local-model",
  "contextWindow": 32768,
  "maxTokens": 4096
}
```

Only `127.0.0.1`, `localhost` and `[::1]` allow HTTP or an omitted key. Other hosts require HTTPS and a key. Omit credentials, query parameters and fragments from the URL.

## tool

`tool(spec)` synchronously returns a `BusinessTool`. All fields below are required. The example lets the model supply only the order ID. The host supplies the tenant and user.

| Field | Type | Contract |
| --- | --- | --- |
| `name` | `string` | 1 to 64 characters. Start with an ASCII letter and continue with ASCII letters, digits or underscores |
| `description` | `string` | Explain when to use the tool and what it does. Keep credentials out of the description |
| `input` | Zod object | Defines the model's arguments. Unknown object keys are rejected recursively |
| `output` | Zod schema | Parses the result. Serialized JSON must fit within 64,000 bytes |
| `authorize(principal, data)` | Boolean or promise of a boolean | Only `true` allows execution. Check the tenant, user, resource and operation |
| `execute(data, context)` | Business result or promise of one | Receives parsed input. Scope data access to `context.principal` and forward `context.signal` downstream |

**Input schema limits** apply to strings, numbers, integers, booleans, closed objects and typed arrays. Nest up to four object or array levels below the root. Allow at most 32 properties per object and 64 across the schema. The keys `__proto__`, `constructor` and `prototype` are forbidden. References, unions, tuples and open objects may fail conversion to DSH parameters.

## BusinessTool.invoke

`await lookup.invoke(args, context)` validates input, authorizes access, optionally rechecks access, executes the operation and validates its output. It resolves to a **JSON string**. Supply a `Context` with `principal`, `signal` and an optional `checkAccess`.

```js
const json = await lookup.invoke({ id: 'A41' }, {
  principal: who,
  signal: new AbortController().signal
})
console.log(JSON.parse(json).status)
```

With `lookup` and `who` from the first example, this prints `shipped`. Direct calls produce no agent receipts. Passing `{ id: 'B12' }` instead causes authorization to fail with `DENIED` before execution.

## loadSkillSet

`loadSkillSet(root: string | URL, names: readonly string[]) → Promise<readonly Skill[]>` reads 1–8 reviewed local `<name>/SKILL.md` files in order and returns a frozen array. Names must be distinct, NFKC-normalized and match the directory and frontmatter. Invalid names, traversal, links or invalid files fail the operation with `INVALID_INPUT`. No scanning, script execution or tool grants occur.

```js
import { loadSkillSet, createAgent } from '@yuhangwu97/dsh-app-sdk'

const skills = await loadSkillSet('./.dsh/skills', ['policy-review', 'review-plan'])
const reviewer = createAgent({ skills, model })
```

Use the [enterprise skill files](ecosystem.md) and a host-configured model. For individual files use `loadSkill`, or list headers with `listSkills`. See [format and permissions](skills.md).

## requiredTools

With `requiredTools: ['lookup_order']`, every successful run needs at least one receipt for that business tool. Only names listed in the same configuration's `tools` are valid. If the model skips the lookup and returns text directly, `run` rejects with `MISSING_RECEIPT`.

A receipt records only the tool name. Bind the order in `authorize` and verify writes against your own transaction records. If the outcome is unknown, check the original request ID before retrying.

## agent.ready

`agent.ready()` returns a `Promise<Report>`. A local script probes registered tools and plugin context without calling a hosted model or executing host business tools. Loading plugins still runs third-party code. [Review plugins](community.md) before allowing them.

Concurrent checks on the same agent share a promise. Successful probes are cached. A failed probe can be retried. The first run probes automatically. Verify model credentials, provider connectivity and business permissions separately.

## Report

| Field | Type | Meaning |
| --- | --- | --- |
| `profile` | `'sdk-minimal'` | Harness profile |
| `tools` | `string[]` | Sorted business and plugin tool names observed by the probe |
| `plugins` | `string[]` | Configured plugin IDs in configuration order |

## identity

`identity({ tenant, user })` returns a frozen `Principal` copy containing only `tenant` and `user`. Both must be nonblank strings or the call throws `DENIED`. The host must authenticate the session and verify tenant membership before supplying this identity.

## agent.run

`agent.run(input, who, signal?)` returns a promise. Each run uses a fresh DSH process and temporary directory. Use [conversation memory](memory.md) to retain information across calls.

| Argument | Requirement | Meaning |
| --- | --- | --- |
| `input` | Required string | Rejects blank prompts and leading slashes after leading whitespace is removed |
| `who` | Required `Principal` | Tenant and user from the verified session |
| `signal` | Optional `AbortSignal` | Defaults to a fresh signal. Cancel on client disconnect. An in-flight shared probe may finish first |

**Successful result**

| Field | Type | Meaning |
| --- | --- | --- |
| `text` | `string` | Final response. Verify writes against business records |
| `runtimeStatus` | `string` | Success currently requires `completed` and a nonblank answer |
| `receipts` | `string[]` | Successful host tools in completion order |
| `executedTools` | `string[]` | Tool names correlated from DSH call and result events. May include plugin tools |
| `modelCalls` | `number` | Model requests for this run, excluding the probe |
| `usage` | `ModelUsage` or `null` | Aggregate usage. Treat missing usage as unknown |
| `trace` | `RunTrace` | Execution trace for this call |

## ModelUsage

`inputTokens` includes cache reads and writes. `outputTokens` includes reasoning tokens. `totalTokens` is their sum. `cacheReadTokens` is a subset of input tokens and becomes `null` if a request omits cache reads. Missing, interrupted or inconsistent accounting can make the entire `usage` value `null`. See [model usage](model-usage.md).

## RunTrace

`onTrace(trace)` can observe success, failure and cancellation. Fields include `traceId`, `spanId`, `role`, `status`, `durationMs`, `modelCalls`, `usage` and `operations`. A standalone agent has role `agent`. Status is `succeeded`, `failed` or `cancelled`.

Each operation records its `kind`, optional tool name `tool`, relative start `offsetMs`, `durationMs` and status. The SDK does not await observers. Observer errors have no effect on the result. Use [auditing](audit.md) for mandatory records.

## AppError

Check `error instanceof AppError` before using `error.code`. Replace the first example's run and print statements with this snippet to forward cancellation.

```js
import { AppError } from '@yuhangwu97/dsh-app-sdk'

const controller = new AbortController()
// Call controller.abort() from the client disconnect handler.
try {
  const answer = await agent.run('Check A41', who, controller.signal)
  console.log(answer.text)
} catch (error) {
  if (!(error instanceof AppError)) throw error
  console.error(error.code)
}
```

| Code | First action |
| --- | --- |
| `INVALID_INPUT` / `INVALID_OUTPUT` | Check configuration, schemas, arguments and serialized size |
| `DENIED` | Verify the session, resource owner and authorization callback. Keep access denied |
| `NOT_CONFIGURED` / `MODEL_UNAVAILABLE` | Check credentials, endpoint and provider availability |
| `MODEL_LIMIT` | Check for tool loops and review the call budget |
| `PLUGIN_CAPABILITY_MISSING` / `UNEXPECTED_TOOL` | Compare plugin versions, approved tools and context markers |
| `MISSING_RECEIPT` | Investigate why the required tool produced no successful receipt |
| `TOOL_FAILED` / `RUNTIME_FAILED` | Distinguish business exceptions, process errors and incomplete answers |
| `ABORTED` | Check cancellation and timeout. External operations already in flight may still complete |
