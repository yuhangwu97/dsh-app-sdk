# Agent guide for projects using DSH App SDK

Copy this file into your project as `AGENTS.md` (or merge its rules into your existing agent instructions) so coding agents write code that matches the SDK's actual API and safety boundaries. For a shorter machine-readable entry point, point agents at [`llms.txt`](../llms.txt) and the [`dsh-app-sdk` skill](../skills/dsh-app-sdk/SKILL.md).

## Version contract

- Package: `@yuhangwu97/dsh-app-sdk`, Node.js **24.9+**, ESM. The CLI is `dsh-app`.
- **npm `0.11.0`** is the published release. Documented features such as `createApp`, `createTenantGateway`, `tool`, approvals, knowledge, DSH plugins and the browser client work there.
- **This branch (`feat/v1.0-foundation`, unreleased, upcoming `0.12`)** adds `createAgent({ instructions })`, `model: 'deepseek'` / `'deepseek-<name>'` shorthand, optional `who` in `agent.run`, `agent.stream()` / `agent.generate()`, `dsh-app add plugin`, and the slimmer root entry point. Do not claim these work on `0.11.0`; write version-specific code or build from this branch.

## Pick the entry point

| Need | Use | Import |
| --- | --- | --- |
| One agent, host business tools, one run | `createAgent`, `tool`, `z` | `@yuhangwu97/dsh-app-sdk` |
| Composed app: knowledge, memory, tools, approvals, typed output, HTTP handler | `createApp` | `@yuhangwu97/dsh-app-sdk/app` |
| Browser calls to a composed app | `createClient`, `createReactChat` / `createVueChat` (`DshChat`) | `@yuhangwu97/dsh-app-sdk/client` |
| Multi-tenant server with host authentication | `createTenantGateway` + `createHttpHandler` | `@yuhangwu97/dsh-app-sdk` |
| Load reviewed Skills, DSH plugins, manifests and MCP tools together | `loadExtensions` | `@yuhangwu97/dsh-app-sdk`, or `/app` |
| Workflows, DAGs, durable approvals, teams | `workflow`, `dag`, `durableWorkflow`, `approvalCheckpoint`, `createAgentTeam` | root or `/orchestration` |
| Knowledge retrieval and cited answers | `markdownKnowledge`, `textKnowledge`, `askKnowledge` | root or `/knowledge` |
| Offline tests | `scripted` | `@yuhangwu97/dsh-app-sdk/testing` |
| CLI, console and plugin-market helpers | `dsh-app`, plugin install/search | `/tooling` (not the root entry) |
| PostgreSQL knowledge and checkpoints | `postgresKnowledge`, `postgresCheckpointStore` | `/postgres` (not the root entry) |

## Rules for generated code

1. **Authorize every tool.** `tool({ name, description, input, output, authorize, execute })` requires `authorize(principal, args)` to return `true`. Check tenant, user, resource and argument values; never derive permissions from model output.
2. **Keep credentials on the server.** Model keys, database pools and business credentials stay in host code. The browser uses a short-lived business Bearer session only. Never put secrets in prompts, tool descriptions, logs or errors.
3. **Never auto-retry writes.** For non-idempotent actions, use `approval` on the tool and `createApp({ approvals: { name, version, store } })`, then reconcile uncertain outcomes with `readReceipt` / `app.resume(..., { decision: 'reconcile' })`. Do not resend a request whose outcome is unknown.
4. **Use `requiredTools` for receipts.** A required tool must appear in `result.receipts`; skipping it fails with `MISSING_RECEIPT`.
5. **Do not bypass citation checks.** `askKnowledge` and knowledge-enabled `createApp` revalidate passages; handle `INSUFFICIENT_EVIDENCE` instead of falling back to an ungrounded answer.
6. **Do not use `createAgent` for multi-tenant servers.** It is the single-agent, host-trusted Layer 1 API. Use `createTenantGateway` or `createApp` with `authenticate`, quotas and audit.
7. **Use subpaths for tooling and PostgreSQL.** On this branch, the root entry no longer exports `tooling/**` or PostgreSQL adapters; import `/tooling` and `/postgres` directly. Prefer documented subpaths over reaching into root internals.
8. **Treat plugins as untrusted until reviewed.** `dsh-app add plugin` previews with `--dry-run` and requires `--trust` to install and execute code. Plugins run with the worker's OS privileges. Pin exact versions, keep install paths out of request handlers, and isolate untrusted plugins.
9. **Map errors to fixed `AppError` codes.** Never forward raw provider, database or validation messages, prompts or PII. See `src/contracts/errors.ts`.

## Canonical snippets

### `createAgent` (this branch / upcoming 0.12)

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  instructions: 'Answer from order data only.',
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: 'deepseek', // or 'deepseek-<name>'; needs DEEPSEEK_API_KEY on the server
})

const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
console.log(result.text, result.receipts)

for await (const event of agent.stream('Has order A41 shipped?', { who: { tenant: 'shop', user: 'lin' } })) {
  if (event.type === 'run.error') break
}

const typed = await agent.generate('Summarize order A41', {
  output: z.object({ shipped: z.boolean() }),
  who: { tenant: 'shop', user: 'lin' },
})
console.log(typed.data.shipped)
```

- `run(input, who?, signal?)`: `who` defaults to `{ tenant: 'local', user: 'local' }`; pass a verified `Principal` in real services.
- `stream(input, { who?, signal? })` yields `run.start`, runtime events (for example `text.delta`), `usage`, `run.finish`, or `run.error` with a code.
- `generate(input, { output, who?, signal? })` returns `{ ...result, data }`; invalid model output raises `INVALID_OUTPUT` and is not retried.

### `createAgent` (npm `0.11.0`)

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && who.user === 'lin' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Order A41 shipped.') },
})
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
```

Use `{ apiKey: process.env.DEEPSEEK_API_KEY }` (plus optional `name`) for a live DeepSeek model on `0.11.0`. `scripted()` keeps tests offline.

### Approval-gated write

```js
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

// Host functions: check resource access, submit idempotently, and read the
// authoritative receipt without performing a write.
const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision.',
  input: z.object({ id: z.string(), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, args) => canAccessOrder(who, args),
  approval: {
    required: true,
    message: ({ id, revision }) => `Refund order ${id} at revision ${revision}`,
    reviewer: (who, args, review) => canReview(who, args, review.owner),
  },
  execute: submitRefund,
  readReceipt: readRefundReceipt,
})

const app = createApp({ tenant: 'shop', authenticate, model, tools: [refund], approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() } })
```

The requester and reviewer must be different users. After an uncertain write, call `app.resume(reviewerSession, runId, { decision: 'reconcile' })` instead of resubmitting.

### Community plugin (this branch / upcoming 0.12)

```sh
dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # resolve and preview; executes nothing
dsh-app add plugin dsh-calc-tool@0.1.0 --trust     # after reviewing source and dependencies
```

`dsh-app add plugin` requires the branch/0.12 CLI: build the SDK checkout and run `node dist/cli.js add plugin ...`, or use the installed `dsh-app` binary once 0.12 is published. Then load the project manifest with `loadPlugins('./plugins.json')` (or `loadApprovedPlugins` with an allow-list) and pass `plugins` to `createAgent`, or use `loadExtensions({ manifests: [{ file, trust, allow }] })` to resolve reviewed manifests together with Skills and tools. On `0.11.0` use `dsh-app plugins install <selector> --trust`. Full guide: [community plugins](community.md), [DSH plugins](dsh.md).

## Testing and verification

- Use `scripted(...)` from `@yuhangwu97/dsh-app-sdk/testing` for deterministic offline agent tests; examples use the same pattern.
- Run `npm run build:core` before `node examples/<name>.mjs` or tests that import the built package.
- In this repository: `npm run build`, `npm run check:layers`, and `node --test test/<name>.test.mjs`. See [CONTRIBUTING.md](../CONTRIBUTING.md).
- Prefer offline tests; live provider tests require explicit flags and keys, may incur charges, and must use synthetic data.

## Further reading

- [README](../README.md) · [llms.txt](../llms.txt) · [Agent and tool API](agent-api.md) · [Composed apps](composed-app.en.md) · [Tool approval](tool-approval.en.md) · [Knowledge API](knowledge-api.md) · [Extensions](app-extensions.en.md) · [Examples](../examples/README.md) · [Security policy](../SECURITY.md)
