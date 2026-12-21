---
name: dsh-app-sdk
description: "Build, extend, and test applications with DSH App SDK (@yuhangwu97/dsh-app-sdk): choose between createAgent, createApp, and createTenantGateway, scaffold a project, add a reviewed DSH community plugin, implement approval-gated writes with receipt reconciliation, and test offline with scripted models. Use when writing code, docs, or examples that import the SDK, when running dsh-app CLI commands, or when integrating DSH plugins, Skills, MCP tools, knowledge, or approvals."
license: MIT
metadata:
  owner: dsh-app-sdk
  version: "1"
---

# DSH App SDK

DSH App SDK is a TypeScript SDK for building AI agent applications on DeepSeek Harness. It provides host business tools with authorization, model orchestration, knowledge retrieval with citation checks, human approvals with receipt reconciliation, DSH plugin and Skill loading, and a multi-tenant HTTP gateway.

## Version check first

The API differs between the published release and this branch (`feat/v1.0-foundation`, upcoming `0.12`). Confirm which one the project uses before writing code:

| Target | How to detect | What is available |
| --- | --- | --- |
| npm `0.11.0` (current published release) | `package.json` pins `@yuhangwu97/dsh-app-sdk@0.11.0` or the project installs from npm | `createAgent` with object `model`; `agent.run(input, who, signal?)` requires `who`; `createApp`; approvals; `loadExtensions`; `dsh-app plugins install` |
| This branch (`feat/v1.0-foundation`) / upcoming `0.12` (unreleased) | Project builds a source checkout of this branch | Additional `createAgent` DX: `instructions`, `model: 'deepseek'` / `'deepseek-<name>'`, optional `who` in `run`, `agent.stream()`, `agent.generate()`, `dsh-app add plugin`, slimmer root entry |

Do not mix APIs: `instructions`, string `model`, `agent.stream()` and `agent.generate()` do not exist on npm `0.11.0`. Never present unreleased features as published. For source builds, use `node dist/cli.js ...` after `npm ci --ignore-scripts && npm run build:core`.

## Choose the entry point

1. **Single agent with host tools** → `createAgent({ instructions, tools, model })` plus `tool()` and `z` from `@yuhangwu97/dsh-app-sdk`.
2. **Composed app** (knowledge + memory + tools + approvals + HTTP/SSE + typed output) → `createApp` from `@yuhangwu97/dsh-app-sdk/app`; browser side uses `@yuhangwu97/dsh-app-sdk/client`.
3. **Multi-tenant server** (host authentication, quotas, audit, operation grants) → `createTenantGateway` + `createHttpHandler` from the root, or `createApp` with `authenticate`.
4. **Reviewed extensions** → `loadExtensions` (Skills, DSH plugins, approved manifests, MCP tools); install community code with the CLI first.
5. **Orchestration** → `workflow()`, `dag()`, `durableWorkflow()`, `approvalCheckpoint()`, `createAgentTeam()`.

Never use `createAgent` for multi-tenant or hosted HTTP servers. Never import tooling or PostgreSQL helpers from the root on this branch: use `/tooling` and `/postgres`; prefer the documented subpaths (`/app`, `/client`, `/orchestration`, `/knowledge`, `/gateway`, `/connectors`, `/governance`, `/testing`).

## SOP

### 1. Scaffold a project

Use Node.js 24.9+. In an empty directory, run the CLI for the template you need. The generated project installs dependencies with `npm install --ignore-scripts` and starts offline with scripted models and synthetic data.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

Other templates: `office`, `hr`, `finance`, `inventory`, `procurement`, `sales`, `service`, `replenishment`, `enterprise`, `web`, `returns`, `general`, `knowledge`, `support`, `approval`. See [the template guide](../../examples/templates/README.md). For a standalone local debug loop in an existing project:

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.11.0
npx --no-install dsh-app dev
```

Verify with `dsh-app doctor` and run the generated `npm start` command. Keep generated sessions and approvals synthetic until replaced with host authentication, durable storage and authorized reviewers.

### 2. Add a DSH community plugin

Always preview first. Preview resolves the selector and writes nothing; `--trust` downloads, probes and installs third-party code that runs with the worker's OS privileges.

```sh
# this branch / upcoming 0.12
npx dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run
npx dsh-app add plugin dsh-calc-tool@0.1.0 --trust

# npm 0.11.0 equivalent
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
```

Review the npm release (or pinned GitHub commit), its dependencies and the probed tool names before `--trust`. Then load the reviewed manifest and pass it to the agent:

```js
import { createAgent, loadPlugins } from '@yuhangwu97/dsh-app-sdk'

const plugins = await loadPlugins('./plugins.json')
const agent = createAgent({ model, plugins })
```

For a shared manifest, use `loadApprovedPlugins('./plugins.json', { trust: true, allow: { 'dsh-calc-tool@0.1.0': ['calc'] } })`. Never take plugin selectors, manifests or raw tool names from HTTP input or model output. `extensions` examples: `node examples/app-extensions.mjs --trust`, `node examples/approved-plugins.mjs --trust` (review first).

### 3. Implement tools and approval-gated writes

Every tool needs `authorize(principal, args)` that checks tenant, user, resource and arguments. Return only authorized fields from `execute`. Forward `context.signal` and recheck access with `context.checkAccess()` where the host supports it.

For a write that needs a second person:

```js
const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision.',
  input: z.object({ id: z.string(), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, args) => canAccessOrder(who, args),          // host function
  approval: {
    required: true,
    message: ({ id, revision }) => `Refund order ${id} at revision ${revision}`,
    reviewer: (who, args, review) => canReview(who, args, review.owner), // host function
  },
  execute: submitRefund,        // host function; check idempotencyKey atomically
  readReceipt: readRefundReceipt, // host function; return original receipt or null
})

const app = createApp({
  tenant: 'shop',
  authenticate,                 // host: session -> { tenant, user } | null
  model: hostModel,             // host-owned model, or { script: scripted(...) } in tests
  tools: [refund],
  approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() },
})
```

- The requester and reviewer must be different users in the same tenant.
- After `app.run(...)` returns `pending_approval`, a reviewer calls `app.resume(reviewerSession, runId, { decision: 'approve' | 'reject' })`.
- If the outcome is unknown (`status: 'running'`), reconcile the original receipt with `app.resume(..., { decision: 'reconcile' })`. Never resend a write, and never auto-retry non-idempotent steps.
- Use `requiredTools: ['refund']` when every successful run must produce a receipt; skipping it raises `MISSING_RECEIPT`.
- Use `postgresCheckpointStore` / `postgresKnowledge` from `/postgres` for durable or multi-instance deployments.

### 4. Test with scripted models

Keep tests offline and deterministic with `scripted(...)` from `@yuhangwu97/dsh-app-sdk/testing`:

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get order status.',
  input: z.object({ id: z.string() }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Shipped') },
})
const result = await agent.run('Where is order A41?', { tenant: 'shop', user: 'lin' })
```

- `scripted` steps return text or `{ tool, args }`; assert on `result.text`, `result.receipts`, `result.executedTools`.
- Build the package before importing it in examples/tests (`npm run build:core`). Run tests with `node --test test/<name>.test.mjs`.
- Use `createApp(...).generate({ ..., output: z.object(...) })` or (on this branch) `agent.generate(input, { output })` for typed output; handle `INVALID_OUTPUT` and never retry after tools ran.
- Only run live provider tests with explicit approval, synthetic data and a server-side key; they may incur charges.

### 5. Safety rules

- Keep model keys, database pools and business credentials in host code. Browser callers use a short-lived Bearer session only. Never echo secrets, prompts, tool arguments or raw upstream errors; use `AppError` codes (`INVALID_INPUT`, `INVALID_OUTPUT`, `DENIED`, `NOT_CONFIGURED`, `MISSING_RECEIPT`, `INSUFFICIENT_EVIDENCE`, `ABORTED`, ...).
- Knowledge answers verify every passage shown to the model. Handle `INSUFFICIENT_EVIDENCE`; do not bypass it with an ungrounded answer.
- Run third-party plugins and Skills only from trusted, reviewed, pinned sources. `dsh-app add plugin` previews with `--dry-run`; `--trust` executes code without container isolation. Keep install paths and manifests out of request handlers.
- Do not enable `publicText` with tools, skills or instructions; protected output must pass checks before release.
- Do not derive file paths, model names, plugin sources or authorization decisions from model output or HTTP parameters.
- Do not use `createAgent` for multi-tenant servers; use `createTenantGateway` / `createApp` with authenticated principals and operation grants.

## Verification

- `dsh-app doctor`
- `npm run build:core` and `npm run check:layers` (in the SDK source checkout)
- `node examples/<name>.mjs` from the SDK root; see [examples/README.md](../../examples/README.md) for offline examples
- `node --test test/<name>.test.mjs`

## References

- [llms.txt](../../llms.txt) · [Agent guide](../../docs/agent-guide.md) · [README](../../README.md) · [Examples index](../../examples/README.md)
- [Agent and tool API](../../docs/agent-api.md) · [Composed apps](../../docs/composed-app.en.md) · [Tool approval](../../docs/tool-approval.en.md) · [Knowledge API](../../docs/knowledge-api.md) · [DSH plugins](../../docs/dsh.md) · [Community plugins](../../docs/community.md) · [Skills](../../docs/skills.md)
- [Security policy](../../SECURITY.md) · [Contributing](../../CONTRIBUTING.md)
