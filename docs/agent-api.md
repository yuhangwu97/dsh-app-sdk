# Agent and business tool API

The example uses the Node.js SDK to look up one order and show where to check identity, tool execution and token usage. See the [Node.js guide](node-api.md) for installation and the [gateway protocol](http.md) for HTTP clients.

## createAgent

`createAgent(config?: AgentOptions)` synchronously returns an object with `ready`, `run`, `stream` and `generate` methods. It checks tool names, plugin IDs, skills and call limits at construction. When using DSH, a probe or run needs permission to write temporary files, listen on loopback and start child processes. A model with `protocol: 'host'` uses an in-process runner. See the [host runtime guide](host-runtime.md) for setup and the [agent guide](agent-guide.md) for the 1.0 additions.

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
  model: scripted(
    { tool: 'lookup_order', args: { id: 'A41' } },
    'Order A41 shipped.'
  )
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
| `plugins` | `readonly Plugin[]`, empty | DSH only. Declare tools or a nonblank `contextIncludes`. IDs must be unique. The SDK reserves `business-tools` and `app-llm-pi-ai` |
| `skills` | `readonly Skill[]`, empty | Up to eight distinct names from [loadSkill](skills.md). Instructions precede the request and grant no tool permissions |
| `instructions` | `string`, empty | Host-owned system instructions (at most 16,000 characters) prepended before Skills and the request. Disables `publicText` |
| `extensions` | `ExtensionOptions \| string`, unset | Reviewed extensions or a path to `dsh.extensions.json`, loaded lazily once before `ready()`, `run()`, `stream()` or `generate()`. See [extensions](#extensions) |
| `model` | `Model \| string`, DeepSeek with `DEEPSEEK_API_KEY` when omitted | Local script, DeepSeek, OpenAI-compatible service or host adapter. `'deepseek'` and `'deepseek-<name>'` are shorthands; see [Model](#model) |
| `requiredTools` | `readonly string[]`, empty | Host tools that must succeed on every run |
| `maxModelCalls` | Positive safe integer, 8 | Per-run model request limit. Choosing a tool and generating the answer each cost one call in the example |
| `maxTokens` | Positive safe integer, unset | Overrides `max_tokens` on each forwarded DSH model request. Host adapters receive the value on each step and enforce it as an output limit |
| `timeoutMs` | Integer from 1 to 2,147,483,647, default 60,000 | DSH uses separate deadlines for a probe and a run. Host uses one deadline for model steps and SDK access checks, including the final check |
| `checkAccess` | `() => Promise<void>`, unset | Read-only check that can run repeatedly. Throw `new AppError('DENIED')` to revoke access. Returning a boolean has no effect |
| `onTrace` | `TraceSink`, unset | Receives an isolated [RunTrace](#runtrace) copy when each run ends |

Name collisions, unknown required tools and invalid limits trigger `INVALID_INPUT`. The agent snapshots its settings. Construct and probe a new agent after changing the model, skills or plugins.

## Model

Choose one configuration. When importing the SDK directly, pass the key from your server code, or use the `'deepseek'` shorthand or omit `model` to read `DEEPSEEK_API_KEY` from the host process. No `.env` file is loaded automatically.

| Configuration | Required fields | Options and defaults |
| --- | --- | --- |
| Local script | `script(request, index)` | Index starts at zero. Return text or `{ tool, args }` synchronously. The example uses `scripted(...steps)` |
| DeepSeek | Nonblank `apiKey` | Omit `protocol` or use `'deepseek'`. The default `name` is `deepseek-v4-flash` |
| String shorthand | `'deepseek'` or `'deepseek-<name>'` | Reads `DEEPSEEK_API_KEY` from the host process. `'deepseek'` uses the default name `deepseek-v4-flash`; `'deepseek-<name>'` sets the model name (for example `'deepseek-chat'`). Unknown strings raise `INVALID_INPUT` |
| OpenAI-compatible | `protocol: 'openai'`, `baseURL`, `name` and an `apiKey` outside loopback | `contextWindow` defaults to 32,768, maximum 2,000,000. `maxTokens` defaults to the smaller of 4,096 and the window size, maximum 1,000,000 and never above the window |
| Host adapter | `protocol: 'host'`, nonblank `name` and `step` | Each call returns final text or one registered tool request. The adapter owns the provider connection and credentials |

Both limits for a compatible model must be positive safe integers. The nested `model.maxTokens` describes the model entry. Top-level `AgentOptions.maxTokens` controls each forwarded request. Keep both within the provider's limits.

Host mode allows up to 64,000 UTF-8 bytes each for tool arguments and tool results, and 4 MiB for final text. Plugins and `conversations.nativeQuestions` are available only in DSH mode. See the [host runtime guide](host-runtime.md) for the step contract, usage and interactive forms.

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
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadSkillSet } from '@yuhangwu97/dsh-app-sdk/runtime'

const skills = await loadSkillSet('./.dsh/skills', ['policy-review', 'review-plan'])
const reviewer = createAgent({ skills, model })
```

Use the [enterprise skill files](ecosystem.md) and a host-configured model. For individual files use `loadSkill`, or list headers with `listSkills`. See [format and permissions](skills.md).

## extensions

`extensions` (new in `0.12.0`) accepts the same options as `loadExtensions`, or a local `dsh.extensions.json` path (or `file:` URL). The agent loads them lazily once before `ready()`, `run()`, `stream()` or `generate()` and merges the returned Skills, plugins and tools with any supplied directly. Invalid files, unknown config keys, duplicate names and unavailable plugins fail before the run; a failed load or merge (for example a duplicate tool) is not cached and is retried on the next `ready()`/`run()`/`stream()`/`generate()` call (concurrent first-use calls share one attempt), while a successful state is cached for the agent lifetime.

```js
const agent = createAgent({ extensions: './dsh.extensions.json', model: 'deepseek' })
```

Create the file with `dsh-app add skill <path>`, `dsh-app add mcp <url|command ...>` and `dsh-app add plugin <selector> --trust`; relative paths resolve from the config directory. JSON cannot express host functions or per-caller grants; use programmatic `loadExtensions`/`mcpTool` for custom authorization. See [Load DSH extensions](app-extensions.en.md#dshextensionsjson), [DSH plugins](dsh.md#one-config-for-skills-plugins-and-mcp) and [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

## requiredTools

With `requiredTools: ['lookup_order']`, every successful run needs at least one receipt for that business tool. Only names listed in the same configuration's `tools` are valid. If the model skips the lookup and returns text directly, `run` rejects with `MISSING_RECEIPT`.

A receipt records only the tool name. Bind the order in `authorize` and verify writes against your own transaction records. If the outcome is unknown, check the original request ID before retrying.

## agent.ready

`agent.ready()` returns a `Promise<Report>`. In host mode it reads the configured business tool inventory locally. In DSH mode a local script probes the registered tools and plugin context. Loading plugins executes their code. [Review plugins](community.md) before allowing them.

Concurrent checks on the same agent share a promise. Successful reports are cached, and failed checks can be retried. A standalone DSH run reuses a requested `ready()` check and starts one automatically when plugins are configured. Without plugins or an earlier `ready()` call, DSH starts directly and verifies the full tool inventory before forwarding its first model request. Host runs can start directly. Verify model credentials, provider connectivity and business permissions separately.

## Report

| Field | Type | Meaning |
| --- | --- | --- |
| `profile` | `'sdk-minimal'` or `'host'` | DSH Harness profile or in-process host runtime |
| `tools` | `string[]` | Sorted tool names observed by the DSH probe or registered with the host runtime |
| `plugins` | `string[]` | Configured DSH plugin IDs in configuration order. Empty for host |

## identity

`identity({ tenant, user })` returns a frozen `Principal` copy containing only `tenant` and `user`. Both must be nonblank strings or the call throws `DENIED`. The host must authenticate the session and verify tenant membership before supplying this identity.

## agent.run

`agent.run(input, who, signal?)` returns a promise. DSH uses a fresh process and temporary directory for each run. Host mode starts a fresh tool history in the application process. Use [conversation memory](memory.md) to retain information across calls.

| Argument | Requirement | Meaning |
| --- | --- | --- |
| `input` | Required string | Rejects blank prompts and leading slashes after leading whitespace is removed |
| `who` | Optional `Principal` | Tenant and user from the verified session. Defaults to `{ tenant: 'local', user: 'local' }` |
| `signal` | Optional `AbortSignal` | Defaults to a fresh signal. Cancel on client disconnect. An in-flight shared DSH probe may finish first |

In host mode, cancellation or timeout ends waits for model steps and read-only access checks with `ABORTED`. The SDK checks access before emitting opted-in public text on tool-free runs and rechecks before returning. Access callbacks should set their own I/O timeouts. The SDK waits for a started business tool to settle and a timeout cannot roll back committed operations.

**Successful result**

| Field | Type | Meaning |
| --- | --- | --- |
| `text` | `string` | Final response. Verify writes against business records |
| `runtimeStatus` | `string` | Success currently requires `completed` and a nonblank answer |
| `receipts` | `string[]` | Successful host tools in completion order |
| `executedTools` | `string[]` | DSH tool names correlated from call and result events, including plugin tools. In host mode this matches `receipts` |
| `modelCalls` | `number` | Model requests for this run, excluding the probe |
| `usage` | `ModelUsage` or `null` | Aggregate usage. Treat missing usage as unknown |
| `trace` | `RunTrace` | Execution trace for this call |

## agent.stream

`agent.stream(input, { who?, signal? })` returns an async generator that yields `run.start`, runtime events (for example `text.delta`), `usage`, `run.finish` or `run.error` with a code. Cancellation and failures end with `run.error`; not every run emits `text.delta` (a non-streaming result is emitted before `run.finish`).

```js
for await (const event of agent.stream('Has order A41 shipped?', { who })) {
  if (event.type === 'run.error') break
}
```

## agent.generate

`agent.generate(input, { output, who?, signal? })` runs one structured-output request and returns `{ ...result, data }`. `output` is a Zod schema that converts to JSON Schema (serialized form at most 65,536 characters). Parsing or validation failures raise `INVALID_OUTPUT`; tools are never replayed to repair formatting.

```js
const typed = await agent.generate('Summarize order A41', {
  output: z.object({ shipped: z.boolean() }),
  who,
})
console.log(typed.data.shipped)
```

## Testing

Use `scripted(...)` (a `HostModel`) for fixed steps, or `cassetteModel(file, options)` from `@yuhangwu97/dsh-app-sdk/testing` to record concrete steps once (from a host model/step, `'deepseek'`/`'deepseek-<name>'`, or an OpenAI-compatible provider model) and replay them offline and keyless (host-mode agents only; no DSH plugins); `expectToolCall('tool_name')` asserts that a tool receipt is present. `dsh-app test [pattern] [--json]` discovers and runs `**/*.agent.test.{mjs,js,ts}` with Node's test runner without model keys or network. See [Testing](testing.md) for the toolkit and cassette format.

## ModelUsage

`inputTokens` includes cache reads and writes. `outputTokens` includes reasoning tokens. `totalTokens` is their sum. `cacheReadTokens` is a subset of input tokens and becomes `null` if a request omits cache reads. Missing, interrupted or inconsistent accounting can make the entire `usage` value `null`. See [model usage](model-usage.md).

## RunTrace

`onTrace(trace)` can observe success, failure and cancellation. Fields include `traceId`, `spanId`, `role`, `status`, `durationMs`, `modelCalls`, `usage` and `operations`. A standalone agent has role `agent`. Status is `succeeded`, `failed` or `cancelled`.

Each operation records its `kind`, optional tool name `tool`, relative start `offsetMs`, `durationMs` and status. The SDK does not await observers. Observer errors have no effect on the result. Use [auditing](audit.md) for mandatory records.

<a id="apperror"></a>
## AppError and DshError

`AppError` is an alias of `DshError` (`AppError === DshError`). Check `error instanceof DshError` (or `AppError`) before using `error.code`. Every error also carries `hint`, `docUrl`, `retryable` and `status` (plus optional `requestId` and `cause`). Replace the first example's run and print statements with this snippet to forward cancellation and surface the retry guidance.

```js
import { DshError } from '@yuhangwu97/dsh-app-sdk'

const controller = new AbortController()
// Call controller.abort() from the client disconnect handler.
try {
  const answer = await agent.run('Check A41', who, controller.signal)
  console.log(answer.text)
} catch (error) {
  if (!(error instanceof DshError)) throw error
  console.error(error.code, error.retryable, error.status, error.hint, error.docUrl)
}
```

Codes are unified in `DshErrorCode`: the 20 SDK codes in the table below plus the HTTP-only codes `UNAUTHORIZED`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `BODY_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` and `TIMEOUT`. See [Errors](errors.md) for all codes, default hints, HTTP statuses and retry guidance.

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
