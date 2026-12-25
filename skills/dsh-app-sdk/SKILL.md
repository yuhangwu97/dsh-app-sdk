---
name: dsh-app-sdk
description: "Build, extend, and test applications with DSH App SDK (@yuhangwu97/dsh-app-sdk): choose between createAgent, createApp, and createTenantGateway, scaffold a project, add a reviewed DSH community plugin, implement approval-gated writes with receipt reconciliation, handle DshError codes, and test offline with scripted or cassette models and dsh-app test. Use when writing code, docs, or examples that import the SDK, when running dsh-app CLI commands, or when integrating DSH plugins, Skills, MCP tools, knowledge, or approvals."
license: MIT
metadata:
  owner: dsh-app-sdk
  version: "1"
---

# DSH App SDK

DSH App SDK is an enterprise AI agent application SDK on DeepSeek Harness + a thin DSH capability consumption/governance layer: build agents/apps/gateway/knowledge/approvals/workflows like a normal SDK, and safely bring DSH plugin/connector/preset ecosystem capabilities under policy, approval, quota, audit, observability and Studio control (not a DSH UI clone, not a plugin marketplace/runtime replacement, not a reimplementation of official DSH capabilities; core stays 18 root exports; host/no-DSH works). It provides host business tools with authorization, model orchestration, knowledge retrieval with citation checks, human approvals with receipt reconciliation, DSH plugin and Skill loading, and a multi-tenant HTTP gateway.

## Version check first

The API differs between `0.12.0` and older releases (`0.11.0` and earlier). Confirm which version the project uses before writing code:

| Target | How to detect | What is available |
| --- | --- | --- |
| `0.12.0` (current npm release) | `package.json` pins `@yuhangwu97/dsh-app-sdk@0.12.0` or newer, or the project builds a current checkout | `createAgent` DX: `instructions`, `model: 'deepseek'` / `'deepseek-<name>'`, optional `who` in `run`, `agent.stream()`, `agent.generate()`; async unified `createApp` with positional `app.generate(session, input, { output })`; `dsh.extensions.json` and `dsh-app add skill|mcp|plugin`; `dsh-app migrate` codemod; unified `DshError` ([Errors](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md)); cassette testing toolkit and `dsh-app test` ([Testing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md)); 18-runtime-export root entry (everything else on subpaths; see [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md)); Studio split into the separate `@yuhangwu97/dsh-app-studio` package ([Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md)) |
| `< 0.12.0` (for example `0.11.0`) | `package.json` pins an older release such as `@yuhangwu97/dsh-app-sdk@0.11.0` | `createAgent` with object `model`; `agent.run(input, who, signal?)` requires `who`; `createApp`; approvals; `loadExtensions`; `dsh-app plugins install`; the larger pre-0.12 root entrypoint. See [Migration 0.12 → 1.0](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md) |

On `main` Unreleased the `@deepseek-ai/*@0.3.0-rc.4` dependencies live in `@yuhangwu97/dsh-app-runtime-dsh` (8 pinned packages); the core no longer auto-installs DSH — DSH mode/plugins/capability worker require `npm install @yuhangwu97/dsh-app-runtime-dsh` (missing → `NOT_CONFIGURED` `Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh`); published 0.12.0 still includes optional DSH deps; core-only budget ≤30 MiB (measured 29.4 MiB/30 packages; <15 MiB not adopted — docs/size-budget.md), DSH mode budget ≤750 MiB (measured 748.5 MiB/670 packages); generated general/enterprise templates declare runtime package in optionalDependencies (host-only templates not); new independent `@yuhangwu97/dsh-app-guardrails` (not published; Vercel AI SDK + LangGraph real verified offline — ai@7.1.20, @langchain/langgraph@1.8.2; Mastra/Dify structural only; 21 tests; ai/LangGraph devDeps only; HTTP sidecar/OpenAPI (`@yuhangwu97/dsh-app-guardrails/http`; openapi.json shipped; no TLS/OAuth/SSE) + Write-Safe self-check/badge (`@yuhangwu97/dsh-app-guardrails/conformance`; 14 invariants; kernel/HTTP 14/14, MCP 13 pass + 1 honest skip; not certification; docs/write-safe-conformance.md); P0 (not published): MCP HTTP hardening; approval inbox createApprovalInbox; createPostgresReceiptStore; createReconcileWorker; createAuditExporter/SIEM structural; createGuardrailPolicy; createAgentIdentity; same-key-different-args argsHash; guardrails 70 tests (17+4+10+8+12+10+9); docs/guardrails-package.md §2.1-2.9; SDK batch (Unreleased): UI SDK (renderApprovalCard/ToolCallCard/Citations/Artifacts/streaming chat/Next proxy/RSC; no real React/Vue/Next runtimes, plain-text markdown, best-effort redaction), Plugin/Skill SDK (defineSkill/skillFromMarkdown/evaluateSkill/registries/definePlugin/compatibility/self-tests; hot reload NOT implemented; permissions descriptive), Observability (trace viewer/timeline/traceAt time travel/compare/cost attribution host pricing/OTel spans; not deterministic re-execution), Edge/Serverless (createEdgeHandler etc. Request->Response; /v1/app|ask|chat|run subset; JSON+SSE; no Node-only imports; no platform adapters/Durable Objects/KV/R2); tests 10/10/12/11; docs ui-sdk.md/plugin-skill-sdk.md/trace-observability.md/edge-serverless.md; SDK P1 (Unreleased): parallel/streaming tool execution (/runtime): executeTools/runTools/streamTools/executeToolStream; sequential default, concurrency 1..8, ordered events, approval-gated tools need host approvalScope (never direct invoke), no implicit retry/cache/dedupe, abortGraceMs limit, not wired into HostModel/DSH loops; 12 tests; docs/tool-execution.md; memory depth (Postgres memory store/semantic+compressed memory; DSH write plugins need host approval), connectors breadth (GraphQL/webhooks/OAuth refresh/pagination/contract sandbox; structural/offline), knowledge depth (HTML/email/PDF/audio host-injected/rerank/versioned/agentic RAG), saga (compensation/timers/signals/event log; host-driven, no daemon/exactly-once); tests 10/10/10/13; docs memory-depth.md/connectors-breadth.md/knowledge-depth.md/saga.md; SDK P0 (Unreleased): definitions + registry (/runtime): definePrompt/renderPrompt/renderPromptMessages, defineAgent/createAgentFromDefinition, defineWorkflow/workflowDescriptor, createDefinitionRegistry/createAgentRegistry/createPromptRegistry/resolveAgent, loadDefinitionFile/loadPromptFile/loadAgentFile/loadWorkflowFile; version+CAS/canary/rollback/multi-tenant/file registry; tests 11; docs/definitions.md; eval (`/testing`: defineEval/runEval/compareEval/formatEvalReport; CLI `dsh-app eval`), A2A server (`/gateway`: Agent Card + JSON-RPC message/send|message/stream|tasks/get|tasks/cancel; structural), MCP server mode (initialize/ping/tools/list/tools/call; HTTP + stdio; tools+agents-as-tool; approval never bypassed; tools-only), OpenAI-compatible (`/v1/chat/completions` non-stream/SSE+[DONE]; function tools loop; `/v1/responses` minimal; subset, not OpenAI SDK tested), resumable SSE (monotonic ids, Last-Event-ID replay, TTL/maxEvents; in-memory, not wired into `/v1/app`), context engineering (createContextPipeline/applyContext/wrapHostModel/createPromptCache/createWorkingMemory/truncateWithMarker/estimateTokens; tool-output clipping/untrusted evidence/working memory; host models only); docs eval.md/a2a-mcp-server.md/openai-compatible.md/context-engineering.md; tests 10/10/5/10; Tool/model middleware (/runtime; Unreleased): wrapTool/wrapModel + retry/cache/redact/timeout/metrics/validate/mock and fallback/routing/retryModel/cacheModel/repairJson/metricsModel/timeoutModel; safe write defaults; host models only; wrapped approval tools cannot go to createToolApprovals; docs/middleware.md; write recipes: 11 contract-skeleton recipes (SAP/NetSuite/Dynamics/Salesforce/Kingdee/Yonyou/DingTalk/WeCom/Feishu/Jira/ServiceNow/payment-refund; 35 tools; verified:false, no real vendor API verification, no secrets/URLs) + offline mock ERP `examples/guardrails/mock-erp.mjs`; see `guardrails/recipes/README.md` + `docs/guardrails-package.md` §2.5. The `@deepseek-ai/*` DSH packages are pinned at `0.3.0-rc.4` (npm `latest`/`next` at the time of this upgrade); the official example plugins `@deepseek-ai/dsh-tool-todo` and `@deepseek-ai/dsh-time-context`, and the plugin-kit demo reports, use the same `0.3.0-rc.4` release.

Capabilities: `@yuhangwu97/dsh-app-sdk/capabilities` (exports 60 → 61; new `src/capabilities` layer; 203 files / 938 internal imports in `check-layers`) exposes native read-only `web` (`web_search`/`web_fetch`), opt-in `memory` (`memory_remember`/`memory_search`/`memory_recall`/`memory_forget`), outbound `notify` (no model tools), policy helpers and tool-capable DSH plugin adoption via a warm per-tenant worker (`dshPluginProvider`). Policy `dsh.capabilities.json`: native read-only tools default-enabled; every other tool (including DSH plugin tools) requires an explicit tenant/app allowlist; `dsh-app capabilities enable <tool...> --tenant t [--app a]` writes it. Tool collisions: the first declaration keeps its name; native `web` tools are processed first and keep theirs; colliding DSH plugin tools get deterministic host aliases from origin/provider id + original name (`<prefix>_<original>`, `_2` suffix; `originalName`/`origin` on descriptors; policy allowlist/CLI `call` use the alias; original colliding name not callable); invalid names/unsupported schemas remain blocked. Official DSH presets: `examples/dsh-plugins.json` has four manifest-verified presets (`todo`, `time-context`, `tool-jobs`, `timeline`); `tool-web`, `web-fetch-http`, `tool-ask-user`, `plan-mode`, `tool-goal`, `tool-schedule`, `tool-skill`, `session-search`, `auto-review`, `token-meter` and `tool-present` (probe presents a host path, platform-dependent) are docs-only install commands; catalog has 8 entries; 6/8 verify pass; never enable fs/bash/pwsh/terminal/cordis/worktree/office-frame in app-runtime presets. Studio admin **Capabilities** page + `GET /api/capabilities`, `GET /api/capabilities/notifications`, `POST /api/capabilities/notifications/test` (admin only; env `NOTIFY_WEBHOOK_URL`/`NOTIFY_WEBHOOK_SECRET`, `FEISHU_WEBHOOK_URL`/`FEISHU_WEBHOOK_SECRET`; history persisted per tenant in the console CheckpointStore, 20 max newest-first, in-memory fallback; best-effort `capabilityNotify` audit event with `发送通知测试` label; loopback blocked unless `allowPrivateNotify`; DSH absent → web ready + `dsh-plugins` unavailable). P1 complete; P2 implemented: write-tool approval, enterprise policy store/Postgres/quota/audit, Studio history/audit, connectors catalog/CLI, P3 MCP presets catalog. P3 implemented: native memory pack (opt-in `memory?`; `memory_remember`/`memory_search`/`memory_recall`/`memory_forget`; writes approval-gated, reads default-enabled, tenant+user ACL, in-memory/file stores, no Postgres store yet), plugin install registry + rollback (`plugins rollback`/`registry`/`history`; single-level previous; local-only; no remote registry/tarball integrity/GC), P3 preset isolated install verification (3 verified/17 unverified; all docs-only). Remaining: P3 preset deeper install/review (desktop/OS/client), optional sibling split (evaluated/deferred), existing limits. Worker FIFO per harness and non-interactive. See [Capabilities](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md). Direct writes: `approval.idempotencyKey: (input, who) => businessKey` (e.g. order id) hashes a validated ≤256-char business key into `idempotencyKey`/`runId` (scope/tenant/tool isolated; retries dedupe; different business keys with same args stay separate); legacy args-hash fallback warns `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` once per (scope, tool) in dev (silent in production); suspended writes keep run-scoped key and have no cross-run business-key dedupe yet.

Plugin authors and CI can verify compatibility without the core CLI: `npx dsh-plugin test ./plugins.json --json --report report.json`, `dsh-plugin report ./plugins.json --markdown`, `dsh-plugin badge report.json --output badge.svg` and `dsh-plugin matrix --dir reports --output matrix.html`, from the separate `@yuhangwu97/dsh-app-plugin-kit` package (`0.12.0`, [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md)). These commands run the same verification engine as `dsh-app plugins verify|report`, execute third-party plugin code in the DSH child, require Node.js `^24.22.3 || >=26.13.1` for the DSH-backed runtime, and are an author/CI check — not a sandbox.

From `0.12.0`, console and enterprise APIs are exported from the **Studio package** `@yuhangwu97/dsh-app-studio` (admin console, connector design/releases, model gateway/ledgers, queues/schedules/webhooks, enterprise/production verifiers), not from core `/tooling`. Core `/tooling` keeps plugin catalog/search/install/call, pilots, the local debugger and `add`/`migrate`/`test` helpers. `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` and `init enterprise` require Studio installed alongside the core SDK; otherwise they fail with `NOT_CONFIGURED` and `Install the Studio package: npm install @yuhangwu97/dsh-app-studio`. `@yuhangwu97/dsh-app-sdk/internal/<path>.js` is a sibling-only bridge for Studio and not public API: root `package.json` exposes an explicit whitelist of 44 entries (61 `exports` entries total: root + 15 subpaths including `/capabilities` + `./package.json` + 44 internal; no wildcard).

Do not mix APIs: `instructions`, string `model`, `agent.stream()`, `agent.generate()`, async `createApp`, positional `app.generate(session, input, { output })`, `dsh-app add skill|mcp|test`, `DshError`, `cassetteModel`/`expectToolCall`, the 18-symbol root entry and the separate `@yuhangwu97/dsh-app-studio` package do not exist in `0.11.0` and earlier. On `0.12.0+`, never import Studio symbols from core `/tooling`; use `@yuhangwu97/dsh-app-studio`. Do not claim `0.12.0` features in projects pinned to `< 0.12.0`. For source builds, use `node dist/cli.js ...` after `npm ci --ignore-scripts && npm run build:core`.

## Choose the entry point

1. **Single agent with host tools** → `createAgent({ instructions, tools, model })` plus `tool()` and `z` from `@yuhangwu97/dsh-app-sdk`.
2. **Composed app** (knowledge + memory + tools + approvals + HTTP/SSE + typed output) → `const app = await createApp(config)` from `@yuhangwu97/dsh-app-sdk` (or `/app`); browser side uses `@yuhangwu97/dsh-app-sdk/client`.
3. **Multi-tenant server** (host authentication, quotas, audit, operation grants) → `createTenantGateway` + `createHttpHandler` from `@yuhangwu97/dsh-app-sdk/gateway`, or `createApp` with `authenticate`.
4. **Reviewed extensions** → `loadExtensions` / `createAgent({ extensions: './dsh.extensions.json' })` / `createApp({ extensions: './dsh.extensions.json' })` (Skills, DSH plugins, approved manifests, MCP tools); install or register them with `dsh-app add skill|mcp|plugin` first. A failed extension load or merge is not cached, so a later call retries; a successful state is cached for the agent lifetime.
5. **Orchestration** → `workflow()` (in-process steps/branch/parallel) and `workflow({ durable: { name, version, store, authorize? } })` (persisted runs, `.approval(name, predicate)`, `.run()` auto runId, `.start/.resume/.review/.retry/.reconcile/.status/.result`) plus `createAgentTeam()` from root; `durableWorkflow()` and `dag()` remain exported from `/orchestration` as low-level/advanced APIs; `approvalCheckpoint()` from `/orchestration`; `memoryCheckpointStore` from root. Plain `workflow().approval(...)` throws `NOT_CONFIGURED` with hint `approval requires workflow({ durable })`; default durable `authorize` allows only `owner.tenant === 'local'`.
6. **Capabilities (web, notifications, tool-capable DSH plugin adoption)** → `@yuhangwu97/dsh-app-sdk/capabilities`: `createCapabilityRuntime`, `nativeWebProvider`, `dshPluginProvider`, `webTools`, `createNotifier`/`notifyChannel`; policy `dsh.capabilities.json`; CLI `dsh-app capabilities list|tools|call|enable|disable`; Studio admin **Capabilities** page + `/api/capabilities*` endpoints. Native read-only `web` works in host mode; DSH plugin tools need `dsh-app plugins install` + an explicit tenant/app allowlist (warm worker; first call ≈1.1–1.3 s, warm ≈37–43 ms); colliding plugin tools get deterministic host aliases (`<prefix>_<original>`, `_2` suffix; native web keeps names; allowlist uses the alias); invalid names/unsupported schemas blocked; DSH absent → `DSH_UNAVAILABLE`. See [Capabilities](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) and [Capabilities (Chinese)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.zh-CN.md).
7. **Admin console, connector design, model gateway/ledger, queues/schedules/webhooks, enterprise/production verifiers** → `@yuhangwu97/dsh-app-studio` root (`createEnterpriseConsole`, `createConsoleHandler`, `createModelGateway`, `createStudioBudget`, `verifyEnterprise`, `verifyProduction`, ...). Install it alongside the core SDK (`npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz` for 0.12.0).

Never use `createAgent` for multi-tenant or hosted HTTP servers. In `0.12.0+` the root entry exposes 18 runtime values only (plus curated types): never import tooling, PostgreSQL, gateway, connector, governance, orchestration extras, capabilities or runtime loaders from the root. Use the documented subpaths (`/runtime`, `/orchestration`, `/knowledge`, `/connectors`, `/governance`, `/gateway`, `/tooling`, `/postgres`, `/contracts`, `/app`, `/client`, `/testing`), or run `dsh-app migrate [dir] [--write] [--await]` to rewrite 0.12 imports ([migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md)).

## SOP

### 1. Scaffold a project

Use Node.js 22+ for core/host/no-DSH use; the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) requires Node.js `^24.22.3 || >=26.13.1` (recommended; on Node.js versions outside the DSH 0.3 engine range (Node 22, Node 24 below 24.22.3, Node 25) npm skips optional DSH packages with `EBADENGINE`, and `dsh-app doctor` reports `nodeMinimum: '>=22'`, `dshNodeMinimum: '^24.22.3 || >=26.13.1'`, `nodeSupportsDsh`, `warnings`, `dshInstalled`, `client`, `runtime` and `profile`). In an empty directory, run the CLI for the template you need. The generated project installs dependencies with `npm install --ignore-scripts` and starts offline with scripted models and synthetic data.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

Other templates: `office`, `hr`, `finance`, `inventory`, `procurement`, `sales`, `service`, `replenishment`, `enterprise`, `web`, `returns`, `general`, `knowledge`, `support`, `approval`. `init enterprise` requires `@yuhangwu97/dsh-app-studio` installed (0.12.0+); without it the CLI fails with `NOT_CONFIGURED` and the Studio install hint. See [the template guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/README.md) and [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md). For a standalone local debug loop in an existing project:

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.12.0
npx --no-install dsh-app dev
```

With a local module (`dsh-app dev ./debug.mjs`), `dsh-app dev` watches the entry module and hot-reloads its default-export target without restarting the inspector (same origin/token; `[dsh-app dev] reloaded ...` on stderr; a failed reload keeps the previous target and prints a warning; the previous target's app is closed best-effort on success; `handle.close()` is idempotent and closes the current target's app; static imports of the entry module stay cached and query-busted modules cannot be evicted, so restart the debugger for long sessions; offline mode without a module is unchanged).

Verify with `dsh-app doctor` and run the generated `npm start` command. Keep generated sessions and approvals synthetic until replaced with host authentication, durable storage and authorized reviewers.

### 2. Add a DSH community plugin

Always preview first. Preview resolves the selector and writes nothing; `--trust` downloads, probes and installs third-party code that runs with the worker's OS privileges.

```sh
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust --config dsh.extensions.json
```

In `0.11.0` and earlier, use `dsh-app plugins search <term>`, `dsh-app plugins install <selector> --dry-run|--trust` and `dsh-app plugins tools`. In `0.12.0+`, `add plugin --trust --config <file>` (or `--config=<file>`) registers the pinned plugin in the extension config's `plugins[]` after a successful install: it preserves existing keys, is idempotent, validates only on `--dry-run --config`, and fails closed without writing on duplicate plugin id/source/tool, invalid config or reserved IDs; if the install succeeds but the config write fails, the plugin stays installed in `plugins.json` and the CLI reports `INVALID_INPUT`.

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

### 2b. Verify plugins and publish a compatibility badge (`0.12.0`)

For plugin authors and CI, use the separate `@yuhangwu97/dsh-app-plugin-kit` package (`dsh-plugin` CLI, `0.12.0`) instead of the core CLI:

```sh
npx --no-install dsh-plugin test ./plugins.json --json --report report.json   # exit 1 on any failure
npx --no-install dsh-plugin report ./plugins.json --markdown --output report.md
npx --no-install dsh-plugin badge report.json --label "my-plugin" --output badge.svg
npx --no-install dsh-plugin matrix report-a.json report-b.json --output matrix.html
```

- `test`/`report` accept `<manifest.json>` or `--profile <dir>` and run the same engine as `dsh-app plugins verify|report`; `report` JSON uses `schemaVersion: 1` with environment fields (`sdk`, `node`, `platform`, `arch`, `client`, `runtime`, `nodeMinimum`, `dshNodeMinimum`, `nodeSupportsDsh`), `profile`, `ok`, `plugins[]` and `combined`.
- Verification starts real DSH, loads each plugin and may run configured probes twice. Third-party plugin code executes in the DSH child: review plugins and manifests first, run in a container/CI, provide no secrets, and do not assume network isolation. `dsh-plugin` is an author/CI compatibility check, not a sandbox or security certification.
- The DSH-backed runtime requires Node.js `^24.22.3 || >=26.13.1` (recommended; core/host-only use supports Node.js 22+).
- MCP helpers resolve a relative `cwd` against the config file directory (programmatic entries keep caller-provided `cwd`); `dsh-app add mcp` rejects cross-server local tool-name collisions and invalid existing configs before writing; MCP connections and tool calls honor `AbortSignal` (aborted operations fail with `ABORTED`), and the MCP SDK loads lazily only when an MCP extension is used.
- See [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) and [Plugin compatibility reports](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-compatibility.md).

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
  model: hostModel,             // host-owned model, or scripted(...) in tests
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
  model: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Shipped'),
})
const result = await agent.run('Where is order A41?', { tenant: 'shop', user: 'lin' })
```

- `scripted` steps return text or `{ tool, args }`; assert on `result.text`, `result.receipts`, `result.executedTools`.
- For real-model flows, record once with `cassetteModel(file, { mode: 'record', upstream })` / `recordModel(file, upstream)` — `upstream` can be `'deepseek'` / `'deepseek-<name>'` (reads `DEEPSEEK_API_KEY`), an OpenAI-compatible `{ protocol: 'openai', baseURL, name, apiKey? }` model, or a host model/step — then replay offline and keyless with `cassetteModel(file)` / `replayModel(file)`; `expectToolCall('tool_name')` asserts that a tool receipt exists (check the actual return shape in [Testing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md)). Cassettes are host models: host-mode agents only, no DSH plugins; only model outputs are stored; errors are `INVALID_INPUT` (bad/scripted/unknown upstream), `NOT_CONFIGURED` (missing DeepSeek key), `ABORTED`, `MODEL_UNAVAILABLE` (provider/network) and `INVALID_OUTPUT` (malformed). `dsh-app test [pattern] [--json]` discovers `**/*.agent.test.{mjs,js,ts}` and runs them with Node's test runner without network or model keys.
- Build before importing in examples/tests (`npm run build` builds core, Studio, plugin-kit and the workbench; `npm run build:core` for core only). Run tests with `node --test test/<name>.test.mjs` or `dsh-app test`.
- Use `app.generate(session, input, { output: z.object(...) })` (positional, `0.12.0+`) or `agent.generate(input, { output })` for typed output; handle `INVALID_OUTPUT` and never retry after tools ran.
- Only run live provider tests with explicit approval, synthetic data and a server-side key; they may incur charges.

### 5. Safety rules

- Keep model keys, database pools and business credentials in host code. Browser callers use a short-lived Bearer session only. Never echo secrets, prompts, tool arguments or raw upstream errors; throw `DshError` (`AppError` is an alias) with fixed codes (`INVALID_INPUT`, `INVALID_OUTPUT`, `DENIED`, `NOT_CONFIGURED`, `MISSING_RECEIPT`, `INSUFFICIENT_EVIDENCE`, `ABORTED`, ...), expose `hint`/`docUrl`/`retryable`/`status`, and branch on `code`/`retryable`. See [Errors](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md).
- Knowledge answers verify every passage shown to the model. Handle `INSUFFICIENT_EVIDENCE`; do not bypass it with an ungrounded answer.
- Run third-party plugins and Skills only from trusted, reviewed, pinned sources. `dsh-app add plugin` previews with `--dry-run`; `--trust` executes code without container isolation. Keep install paths and manifests out of request handlers.
- Do not enable `publicText` with tools, skills or instructions; protected output must pass checks before release.
- Do not derive file paths, model names, plugin sources or authorization decisions from model output or HTTP parameters.
- Do not use `createAgent` for multi-tenant servers; use `createTenantGateway` / `createApp` with authenticated principals and operation grants.

## Verification

- `dsh-app doctor`
- `dsh-app test` for offline `**/*.agent.test.{mjs,js,ts}` suites; `dsh-app test --json` for a machine-readable summary
- `npm run build` (or `npm run build:core`), `npm run check:layers` and `npm run audit:surface` (in the SDK source checkout)
- `dsh-app migrate .` (dry run) / `dsh-app migrate . --write --await` when upgrading an existing `0.12` or `0.11` project (maps Studio symbols from root and `/tooling` imports to `@yuhangwu97/dsh-app-studio`, splitting mixed imports; core `/tooling` symbols stay); review changed files and compile
- `node examples/<name>.mjs` from the SDK root; see [examples/README.md](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md) for offline examples
- `node --test test/<name>.test.mjs`

## References

- New docs (0.14.0 released; all six packages on npm; includes UI/tool-execution/plugin-skill/trace-observability/edge batch and unified DSH Workspace): [open-core](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/open-core.md) (proposal) · [outreach](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partner-outreach.md) (0 partners) · [guardrails package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) · template aliases `approval`→`procurement-feishu`, secondary warnings, `init --help` · connector `approval.idempotencyKey`; [ERP 30-min](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md) · [audit sample](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit-report-sample.md) · [design partners](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md) · [template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) (25 init names: 3 primary `replenishment`/`procurement-feishu`/`returns`, 22 secondary) · [write guardrail kernel](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-guardrail-kernel.md) (spec; future `dsh-app-guardrails` provisional) · [MCP approval proxy](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/mcp-approval-proxy.md) (offline MVP prototype) · [docs index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md).
- [llms.txt](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/llms.txt) · [Agent guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) · [README（中文速览）](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md) · [English README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [中文完整指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [Migration 0.12 → 1.0](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md) · [Examples index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md)
- [Errors and `DshError`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md) · [Testing toolkit and `dsh-app test`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) · [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Studio guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio.md) · [Enterprise verification](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/verification.md) · [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [Plugin compatibility](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-compatibility.md)
- [Agent and tool API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-api.md) · [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Tool approval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [Knowledge API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.md) · [DSH plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dsh.md) · [Community plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/community.md) · [Skills](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/skills.md)
- [Security policy](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md)
