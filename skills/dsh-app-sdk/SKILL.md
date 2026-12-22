---
name: dsh-app-sdk
description: "Build, extend, and test applications with DSH App SDK (@yuhangwu97/dsh-app-sdk): choose between createAgent, createApp, and createTenantGateway, scaffold a project, add a reviewed DSH community plugin, implement approval-gated writes with receipt reconciliation, handle DshError codes, and test offline with scripted or cassette models and dsh-app test. Use when writing code, docs, or examples that import the SDK, when running dsh-app CLI commands, or when integrating DSH plugins, Skills, MCP tools, knowledge, or approvals."
license: MIT
metadata:
  owner: dsh-app-sdk
  version: "1"
---

# DSH App SDK

DSH App SDK is a TypeScript SDK for building AI agent applications on DeepSeek Harness. It provides host business tools with authorization, model orchestration, knowledge retrieval with citation checks, human approvals with receipt reconciliation, DSH plugin and Skill loading, and a multi-tenant HTTP gateway.

## Version check first

The API differs between the published release and this branch (`feat/v1.0-foundation`, version `0.12.0` release candidate, not yet on npm). Confirm which one the project uses before writing code:

| Target | How to detect | What is available |
| --- | --- | --- |
| npm `0.11.0` (current published release) | `package.json` pins `@yuhangwu97/dsh-app-sdk@0.11.0` or the project installs from npm | `createAgent` with object `model`; `agent.run(input, who, signal?)` requires `who`; `createApp`; approvals; `loadExtensions`; `dsh-app plugins install` |
| This branch (`feat/v1.0-foundation`), version `0.12.0` release candidate (not yet on npm) | Project builds a source checkout of this branch | Additional `createAgent` DX: `instructions`, `model: 'deepseek'` / `'deepseek-<name>'`, optional `who` in `run`, `agent.stream()`, `agent.generate()`; async unified `createApp` with positional `app.generate(session, input, { output })`; `dsh.extensions.json` and `dsh-app add skill|mcp|plugin`; `dsh-app migrate` codemod; unified `DshError` ([Errors](../../docs/errors.md)); cassette testing toolkit and `dsh-app test` ([Testing](../../docs/testing.md)); 18-runtime-export root entry (everything else on subpaths; see [migration guide](../../docs/migration-0.12-to-1.0.md)); Studio split into the separate `@yuhangwu97/dsh-app-studio` package ([Studio package](../../docs/studio-package.md)) |

Plugin authors and CI can verify compatibility without the core CLI: `npx dsh-plugin test ./plugins.json --json --report report.json`, `dsh-plugin report ./plugins.json --markdown`, `dsh-plugin badge report.json --output badge.svg` and `dsh-plugin matrix --dir reports --output matrix.html`, from the separate `@yuhangwu97/dsh-app-plugin-kit` package `0.12.0` ([Plugin kit](../../docs/plugin-kit.md)). These commands run the same verification engine as `dsh-app plugins verify|report`, execute third-party plugin code in the DSH child, require Node.js 24.9+ for the DSH-backed runtime, and are an author/CI check — not a sandbox.

From `0.12.0`, console and enterprise APIs are exported from the **Studio package** `@yuhangwu97/dsh-app-studio` (admin console, connector design/releases, model gateway/ledgers, queues/schedules/webhooks, enterprise/production verifiers), not from core `/tooling`. Core `/tooling` keeps plugin catalog/search/install/call, pilots, the local debugger and `add`/`migrate`/`test` helpers. `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` and `init enterprise` require Studio installed alongside the core SDK; otherwise they fail with `NOT_CONFIGURED` and `Install the Studio package: npm install @yuhangwu97/dsh-app-studio`. `@yuhangwu97/dsh-app-sdk/internal/*.js` is a sibling-only bridge for Studio and not public API.

Do not mix APIs: `instructions`, string `model`, `agent.stream()`, `agent.generate()`, async `createApp`, positional `app.generate(session, input, { output })`, `dsh-app add skill|mcp|test`, `DshError`, `cassetteModel`/`expectToolCall`, the 18-symbol root entry and the separate `@yuhangwu97/dsh-app-studio` package do not exist on npm `0.11.0`. On 0.12.0+, never import Studio symbols from core `/tooling`; use `@yuhangwu97/dsh-app-studio`. Never present 0.12.0-only features as published. For source builds, use `node dist/cli.js ...` after `npm ci --ignore-scripts && npm run build:core`.

## Choose the entry point

1. **Single agent with host tools** → `createAgent({ instructions, tools, model })` plus `tool()` and `z` from `@yuhangwu97/dsh-app-sdk`.
2. **Composed app** (knowledge + memory + tools + approvals + HTTP/SSE + typed output) → `const app = await createApp(config)` from `@yuhangwu97/dsh-app-sdk` (or `/app`); browser side uses `@yuhangwu97/dsh-app-sdk/client`.
3. **Multi-tenant server** (host authentication, quotas, audit, operation grants) → `createTenantGateway` + `createHttpHandler` from `@yuhangwu97/dsh-app-sdk/gateway`, or `createApp` with `authenticate`.
4. **Reviewed extensions** → `loadExtensions` / `createAgent({ extensions: './dsh.extensions.json' })` (Skills, DSH plugins, approved manifests, MCP tools); install or register them with `dsh-app add skill|mcp|plugin` first.
5. **Orchestration** → `workflow()` (in-process steps/branch/parallel) and `workflow({ durable: { name, version, store, authorize? } })` (persisted runs, `.approval(name, predicate)`, `.run()` auto runId, `.start/.resume/.review/.retry/.reconcile/.status/.result`) plus `createAgentTeam()` from root; `durableWorkflow()` and `dag()` remain exported from `/orchestration` as low-level/advanced APIs; `approvalCheckpoint()` from `/orchestration`; `memoryCheckpointStore` from root. Plain `workflow().approval(...)` throws `NOT_CONFIGURED` with hint `approval requires workflow({ durable })`; default durable `authorize` allows only `owner.tenant === 'local'`.
6. **Admin console, connector design, model gateway/ledger, queues/schedules/webhooks, enterprise/production verifiers** → `@yuhangwu97/dsh-app-studio` root (`createEnterpriseConsole`, `createConsoleHandler`, `createModelGateway`, `createStudioBudget`, `verifyEnterprise`, `verifyProduction`, ...). Install it alongside the core SDK (`npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-studio@0.12.0` for 0.12.0).

Never use `createAgent` for multi-tenant or hosted HTTP servers. On this branch the root entry exposes 18 runtime values only (plus curated types): never import tooling, PostgreSQL, gateway, connector, governance, orchestration extras or runtime loaders from the root. Use the documented subpaths (`/runtime`, `/orchestration`, `/knowledge`, `/connectors`, `/governance`, `/gateway`, `/tooling`, `/postgres`, `/contracts`, `/app`, `/client`, `/testing`), or run `dsh-app migrate [dir] [--write] [--await]` to rewrite 0.12 imports ([migration guide](../../docs/migration-0.12-to-1.0.md)).

## SOP

### 1. Scaffold a project

Use Node.js 22+ for core/host/no-DSH use; the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) requires Node.js 24.9+ (recommended; on Node.js 22 npm skips optional DSH packages with `EBADENGINE`, and `dsh-app doctor` reports `nodeMinimum: '>=22'`, `dshNodeMinimum: '>=24.9.0'`, `nodeSupportsDsh`, `warnings`, `dshInstalled`, `client`, `runtime` and `profile`). In an empty directory, run the CLI for the template you need. The generated project installs dependencies with `npm install --ignore-scripts` and starts offline with scripted models and synthetic data.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

Other templates: `office`, `hr`, `finance`, `inventory`, `procurement`, `sales`, `service`, `replenishment`, `enterprise`, `web`, `returns`, `general`, `knowledge`, `support`, `approval`. `init enterprise` requires `@yuhangwu97/dsh-app-studio` installed (0.12.0+); without it the CLI fails with `NOT_CONFIGURED` and the Studio install hint. See [the template guide](../../examples/templates/README.md) and [Studio package](../../docs/studio-package.md). For a standalone local debug loop in an existing project:

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.11.0
npx --no-install dsh-app dev
```

Verify with `dsh-app doctor` and run the generated `npm start` command. Keep generated sessions and approvals synthetic until replaced with host authentication, durable storage and authorized reviewers.

### 2. Add a DSH community plugin

Always preview first. Preview resolves the selector and writes nothing; `--trust` downloads, probes and installs third-party code that runs with the worker's OS privileges.

```sh
# 0.12.0 release candidate (this branch)
npx dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run
npx dsh-app add plugin dsh-calc-tool@0.1.0 --trust

# npm 0.11.0 equivalent
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
```

Review the npm release (or pinned GitHub commit), its dependencies and the probed tool names before `--trust`. Skills and MCP servers can be registered in `dsh.extensions.json`:

```sh
dsh-app add skill ./skills/refunds --config dsh.extensions.json
dsh-app add mcp https://mcp.example.internal/mcp --id orders --tools lookup_order
```

Then load the reviewed extensions or manifest and pass them to the agent:

```js
import { createAgent, loadExtensions } from '@yuhangwu97/dsh-app-sdk'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const agent = createAgent({ extensions: './dsh.extensions.json', model })
const plugins = await loadPlugins('./plugins.json')
const agentWithManifest = createAgent({ model, plugins })
```

`dsh.extensions.json` allows `version: 1`, `skills`, `plugins`, `manifests` and `mcp` (unknown keys fail closed); relative paths resolve against the config directory. Programmatic `tools` stay in `ExtensionOptions` code — JSON cannot carry functions. MCP tools default to tenant `local`; production hosts should grant custom policy via programmatic `mcpTool`. For a shared manifest, use `loadApprovedPlugins('./plugins.json', { trust: true, allow: { 'dsh-calc-tool@0.1.0': ['calc'] } })` (from `/runtime`). Never take plugin selectors, manifests or raw tool names from HTTP input or model output. `extensions` examples: `node examples/app-extensions.mjs --trust`, `node examples/approved-plugins.mjs --trust` (review first).

### 2b. Verify plugins and publish a compatibility badge (0.12.0 release candidate)

For plugin authors and CI, use the separate `@yuhangwu97/dsh-app-plugin-kit` package (`dsh-plugin` CLI, `0.12.0`, not yet on npm) instead of the core CLI:

```sh
npx --no-install dsh-plugin test ./plugins.json --json --report report.json   # exit 1 on any failure
npx --no-install dsh-plugin report ./plugins.json --markdown --output report.md
npx --no-install dsh-plugin badge report.json --label "my-plugin" --output badge.svg
npx --no-install dsh-plugin matrix report-a.json report-b.json --output matrix.html
```

- `test`/`report` accept `<manifest.json>` or `--profile <dir>` and run the same engine as `dsh-app plugins verify|report`; `report` JSON uses `schemaVersion: 1` with environment fields (`sdk`, `node`, `platform`, `arch`, `client`, `runtime`, `nodeMinimum`, `dshNodeMinimum`, `nodeSupportsDsh`), `profile`, `ok`, `plugins[]` and `combined`.
- Verification starts real DSH, loads each plugin and may run configured probes twice. Third-party plugin code executes in the DSH child: review plugins and manifests first, run in a container/CI, provide no secrets, and do not assume network isolation. `dsh-plugin` is an author/CI compatibility check, not a sandbox or security certification.
- The DSH-backed runtime requires Node.js 24.9+ (recommended; core/host-only use supports Node.js 22+).
- See [Plugin kit](../../docs/plugin-kit.md) and [Plugin compatibility reports](../../docs/plugin-compatibility.md).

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
    // Optional; default true. A predicate executes directly when it returns false.
    required: ({ revision }) => revision > 1,
    // Exactly one of `summary` (canonical) or `message` (alias).
    summary: ({ id, revision }) => `Refund order ${id} at revision ${revision}`,
    reviewer: (who, args, review) => canReview(who, args, review.owner), // host function
  },
  execute: submitRefund,        // host function; check idempotencyKey atomically
  readReceipt: readRefundReceipt, // host function; or approval.reconcile / reconcile (exactly one)
})

const app = await createApp({
  tenant: 'shop',
  authenticate,                 // host: session -> { tenant, user } | null
  model: hostModel,             // host-owned model, or { script: scripted(...) } in tests
  tools: [refund],
  approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() },
})
```

Approval is conditional: with `approvals` configured, `approval.required(input)` returning `false` executes the write directly after `authorize`/`checkAccess` (no durable record or suspension, output validated ≤64 KiB, counted as a completed receipt for `requiredTools`) with deterministic `idempotencyKey`/`runId` derived from tenant, approvals name (or tool name without approvals), tool and canonical (key-sorted) args (`idempotencyKey = sha256(JSON.stringify([tenant, scope, tool, canonicalArgs]))`). `required: true` (or omitted) suspends as `pending_approval`; without an approvals scope, `required: false` still executes directly, while `required: true` fails with `NOT_CONFIGURED` (`approval`), and the predicate is only evaluated on the initial invoke (never on finalize/status/resume/reconcile). Exact-one rules: `summary` (canonical) or `message`; for receipt lookup, top-level `readReceipt`, `approval.reconcile` or top-level `reconcile` (top-level keys are rejected without `approval`; `readReceipt` inside `approval` is rejected). Custom `approvals.router` `plan` requires an explicit `planRoute`; a plan without `planRoute` returns `INVALID_INPUT` (legacy implicit `replenishStock` fallback removed).

`createApp` is async and unified: single-operation, composed and integrated configs all return one `DshApp` with `handler`, `run(session, input, options?)`, `listen(port?)` and `close()`. Composed/integrated apps also expose `generate(session, input, { output, ... })` (positional), `stream`, `streamText`, `approvalStatus` and `resume`; calling those on a single-operation app raises `NOT_CONFIGURED`. Import `memoryCheckpointStore` from the root (or `/orchestration`).

- The requester and reviewer must be different users in the same tenant.
- After `app.run(...)` returns `pending_approval`, a reviewer calls `app.resume(reviewerSession, runId, { decision: 'approve' | 'reject' })`.
- If the outcome is unknown (`status: 'running'`), reconcile the original receipt with `app.resume(..., { decision: 'reconcile' })`. Never resend a write, and never auto-retry non-idempotent steps.
- Use `requiredTools: ['refund']` when every successful run must produce a receipt; skipping it raises `MISSING_RECEIPT`.
- Use `postgresCheckpointStore` / `postgresKnowledge` from `/postgres` for durable or multi-instance deployments.

### 4. Test offline: scripted, cassette record/replay and `dsh-app test`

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
- For real-model flows, record concrete host-model steps once with `cassetteModel(file, options)` and replay them offline; `expectToolCall('tool_name')` asserts that a tool receipt exists (check the actual return shape in [Testing](../../docs/testing.md)). `dsh-app test [pattern] [--json]` discovers `**/*.agent.test.{mjs,js,ts}` and runs them with Node's test runner without network or model keys.
- Build before importing in examples/tests (`npm run build` builds core, Studio and the workbench; `npm run build:core` for core only). Run tests with `node --test test/<name>.test.mjs` or `dsh-app test`.
- Use `app.generate(session, input, { output: z.object(...) })` (positional, on this branch) or `agent.generate(input, { output })` for typed output; handle `INVALID_OUTPUT` and never retry after tools ran.
- Only run live provider tests with explicit approval, synthetic data and a server-side key; they may incur charges.

### 5. Safety rules

- Keep model keys, database pools and business credentials in host code. Browser callers use a short-lived Bearer session only. Never echo secrets, prompts, tool arguments or raw upstream errors; throw `DshError` (`AppError` is an alias) with fixed codes (`INVALID_INPUT`, `INVALID_OUTPUT`, `DENIED`, `NOT_CONFIGURED`, `MISSING_RECEIPT`, `INSUFFICIENT_EVIDENCE`, `ABORTED`, ...), expose `hint`/`docUrl`/`retryable`/`status`, and branch on `code`/`retryable`. See [Errors](../../docs/errors.md).
- Knowledge answers verify every passage shown to the model. Handle `INSUFFICIENT_EVIDENCE`; do not bypass it with an ungrounded answer.
- Run third-party plugins and Skills only from trusted, reviewed, pinned sources. `dsh-app add plugin` previews with `--dry-run`; `--trust` executes code without container isolation. Keep install paths and manifests out of request handlers.
- Do not enable `publicText` with tools, skills or instructions; protected output must pass checks before release.
- Do not derive file paths, model names, plugin sources or authorization decisions from model output or HTTP parameters.
- Do not use `createAgent` for multi-tenant servers; use `createTenantGateway` / `createApp` with authenticated principals and operation grants.

## Verification

- `dsh-app doctor`
- `dsh-app test` for offline `**/*.agent.test.{mjs,js,ts}` suites; `dsh-app test --json` for a machine-readable summary
- `npm run build` (or `npm run build:core`), `npm run check:layers` and `npm run audit:surface` (in the SDK source checkout)
- `dsh-app migrate .` (dry run) / `dsh-app migrate . --write --await` when upgrading a 0.12 project (maps Studio symbols from root and `/tooling` imports to `@yuhangwu97/dsh-app-studio`, splitting mixed imports; core `/tooling` symbols stay); review changed files and compile
- `node examples/<name>.mjs` from the SDK root; see [examples/README.md](../../examples/README.md) for offline examples
- `node --test test/<name>.test.mjs`

## References

- [llms.txt](../../llms.txt) · [Agent guide](../../docs/agent-guide.md) · [README](../../README.md) · [Migration 0.12 → 1.0](../../docs/migration-0.12-to-1.0.md) · [Examples index](../../examples/README.md)
- [Errors and `DshError`](../../docs/errors.md) · [Testing toolkit and `dsh-app test`](../../docs/testing.md) · [Studio package](../../docs/studio-package.md) · [Studio guide](../../docs/studio.md) · [Enterprise verification](../../docs/verification.md) · [Plugin kit](../../docs/plugin-kit.md) · [Plugin compatibility](../../docs/plugin-compatibility.md)
- [Agent and tool API](../../docs/agent-api.md) · [Composed apps](../../docs/composed-app.en.md) · [Tool approval](../../docs/tool-approval.en.md) · [Knowledge API](../../docs/knowledge-api.md) · [DSH plugins](../../docs/dsh.md) · [Community plugins](../../docs/community.md) · [Skills](../../docs/skills.md)
- [Security policy](../../SECURITY.md) · [Contributing](../../CONTRIBUTING.md)
