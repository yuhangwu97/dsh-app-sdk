<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source enterprise AI Agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.13.0"><img src="https://img.shields.io/badge/npm-v0.13.0-0ea5e9?style=flat-square" alt="npm v0.13.0"></a>
  <a href="#three-language-sdk"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/articles/"><img src="https://img.shields.io/badge/Articles-9%20Deep--Dives-f59e0b?style=flat-square" alt="9 Engineering Deep-Dives"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md">中文速览</a> · <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文完整指南</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#what-is-dsh-app-sdk">Overview</a> ·
  <a href="#feature-list">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#three-language-sdk">3-Language SDK</a> ·
  <a href="#engineering-deep-dives">Articles</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">Changelog</a>
</p>

<a id="positioning"></a>

## Positioning

**Build agents and enterprise apps like a normal SDK; bring DSH ecosystem capabilities in safely.** DSH App SDK is an enterprise AI agent application SDK on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): `createAgent`/`createApp`, multi-tenant gateway, knowledge and memory, approvals and durable workflows, connectors, clients and observability. On top of that it carries a **thin DSH capability consumption and governance layer** (`@yuhangwu97/dsh-app-sdk/capabilities`) — native read-only web + outbound notifications, tool-capable DSH plugin adoption, official presets, connector catalogs and reviewed MCP presets — under one policy, approval, quota, audit, observability and Studio control plane.

## What it is / what it is not

- **It is** an enterprise agent **application** SDK with a thin layer that consumes DSH ecosystem capabilities under enterprise governance.
- **It is not** a DSH UI clone, a plugin marketplace or a DSH runtime replacement; DSH provides the harness/runtime and the SDK stays the enterprise app + governance side.
- **It is not** a reimplementation of official DSH capabilities: official presets are verified and pinned; connectors and P3 MCP presets are listed and installed through DSH tooling.
- The core stays lean: **18 root runtime exports**, host/no-DSH mode works, and DSH plugin code runs only in the DSH child worker.

## Capability map

| Domain | What is included | Docs |
| --- | --- | --- |
| Agent runtime | `createAgent`, host-authorized `tool()`/`z`, `run`/`stream`/`generate`, instructions, host and DeepSeek/OpenAI-compatible models | [Agent API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-api.md) · [Node.js](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md) |
| Composed apps & workflows | `createApp`/HTTP/SSE, presets, conversations, `workflow({ durable })`, DAGs, teams, approval checkpoints | [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Durable workflows](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/workflow.md) |
| Knowledge & memory | Ingestion, citation-checked `askKnowledge`, PostgreSQL RLS + pgvector, Dify/RAGFlow, conversation memory | [Knowledge API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.md) · [RAG](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md) |
| Business connectors | Six domains, `defineConnector`, OpenAPI tools/UI, Feishu/Gitea/PostgreSQL view | [Connectors](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors.md) |
| Approvals & reliability | Conditional approval, deterministic keys, `reconcile`, checkpoints, durable runs, `DshError` (26 codes), recovery | [Tool approval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md) · [Durable](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) |
| Gateway & governance | Tenant gateway/http, OIDC/SSO, inbox/tasks, audit, budgets/ledger, quotas, OTel/Prometheus, PostgreSQL HA | [HTTP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [Architecture](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) |
| **DSH capability layer** | `/capabilities`: native web/notify, warm-worker DSH plugin adoption + aliases, policy allow/deny/approval, approval-gated writes, file/memory/Postgres policy store, shared Postgres quotas, audit, Studio policy editor/audit/notifications, official presets, connector catalog + `connectors list`/`install`, P3 MCP presets | [Capabilities](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) · [Design](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-capability-design.md) |
| Studio | Console/connector design/model gateway/ledgers/queues/webhooks/verifiers, workbench, Capabilities admin page | [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) |
| Clients & interfaces | TypeScript/Node.js, Go, Python in-process + HTTP/SSE, browser client + React/Vue/Vercel, OpenAPI | [Client compatibility](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md) |
| CLI & templates | `dsh-app` (`doctor`/`add`/`plugins`/`capabilities`/`connectors`/`migrate`/`test`/`dev`/`console`/`verify`/`init`) + **25** `init` names (3 primary: `replenishment`, `procurement-feishu`, `returns`; 22 secondary) | [DSH](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dsh.md) · [Templates](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/README.md) · [Template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) |
| Testing & engineering | `scripted`, cassette record/replay, `expectToolCall`, `dsh-app test`, plugin-kit `test`/`report`/`badge`/`matrix`, 5-layer guard | [Testing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) · [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [Architecture](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) |
| Docs & site | Documentation site (zh/en), 9 deep-dive articles, tours/playground, `llms.txt`, agent guide, migration | [Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [Agent guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) |

See the quick [Chinese README capability map](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md#能力地图) and the full [Capabilities](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) reference for details.

## Current maturity & boundaries

**Strengths:** approval-gated writes with receipts and deterministic keys; durable workflows and recovery/rollback; multi-tenant gateway with audit/ledger/quotas and PostgreSQL HA; a genuinely thin DSH ecosystem adoption layer (plugins, connectors, presets) with deterministic aliases and enterprise policy/quota/audit; offline testing and cassette replay; Studio console + capability governance. Current tree: **203 source files / 938 internal imports / 0 layer violations**, **490 pack files** (~1013 KiB packed), **787 tests** passing.

**Limits & remaining work:** 0.13.0 released: DSH runtime split to `@yuhangwu97/dsh-app-runtime-dsh` (core no longer auto-installs DSH; published 0.12.0 still includes optional DSH deps; core-only budget ≤30 MiB (measured 29.4 MiB/30 packages; SDK ~4.04 MiB + deps ~25.36 MiB; <15 MiB not adopted — see docs/size-budget.md); DSH mode budget ≤750 MiB (measured 748.5 MiB/670 packages / 390 @deepseek-ai dirs)); new `@yuhangwu97/dsh-app-guardrails` independent package (released in 0.13.0; first npm publication pending); template aliases (`approval` → `procurement-feishu`, secondary deprecation warnings, `init --help`); connector-level `idempotencyKey` in `defineConnector`/`BusinessGateway` (top-level or nested `approval`; `procurement-feishu` uses `({ quoteId }) => quoteId`; same key retries dedupe, different business keys stay separate; approval flow unchanged; invalid config → `INVALID_INPUT`); open-core/outreach docs are proposals (0 confirmed partners). P3 implemented: the **opt-in native memory pack** (`memory_remember`/`memory_search`/`memory_recall`/`memory_forget`; runtime `memory?` default disabled; writes intrinsic approval-gated, reads default-enabled; tenant+user ACL; in-memory/file stores 4 MiB/0600/atomic; no Postgres store yet; untrusted data/no silent capture/no memory text in audit), **local plugin install registry + rollback** (`plugins rollback`/`registry`/`history`; `.dsh-plugins/registry.v1.json` + snapshots; single-level `previous` consumed; no remote registry/auto-upgrades/tarball integrity/GC), and **P3 preset isolated install verification** (3 verified — `modlens`/`dsh-genui`/`next-ai-drawio` — 7 failed, 3 skipped, 4 dry-run, 1 not-found, 2 not-applicable; 17 unverified; all docs-only, no automatic install/app-runtime adoption). **Remaining:** P3 preset deeper install/review (desktop/OS/client), optional sibling-package split (evaluated and deferred — keep the core `./capabilities` subpath), plus existing limits: write approval is a global host classification; direct writes can supply `approval.idempotencyKey` (business key hashed; legacy args-hash fallback warns in dev; no downstream transaction); suspended writes have no cross-run business-key dedupe; default `reconcile: null`; Studio policy editor writes only the local file policy (raw JSON; audit covers only `capabilityNotify`/`capabilityPolicy`); `dsh-app connectors install` needs a local DSH CLI; no DSH UI/shell/fs/desktop/vision; official preset promotion closed (4 manifest-verified + 11 docs-only). **npm:** core `@yuhangwu97/dsh-app-sdk@0.13.0` is published; Studio, plugin-kit and the browser client ship via GitHub Release archives pending first npm publication; `main` carries Unreleased changes (see [CHANGELOG](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md)).

---


## New guides and templates (0.13.0 released + Unreleased next)

These guides ship with 0.13.0 (tag `v0.13.0`, GitHub Release; core SDK 0.13.0 on npm; five companion packages first npm publication pending); the latest UI/tool-execution/plugin-skill/trace-observability/edge batch is post-0.13.0 Unreleased:

- [Connect your ERP in 30 minutes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md) ([中文](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md)) — generate `procurement-feishu`, run the offline demo, connect an ERP, approvals/idempotency/receipts/audit.
- [procurement-feishu template guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/procurement-feishu.md) — files, env, PostgreSQL default/fail-closed, Feishu notifications, deterministic offline demo and limits.
- [Template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) — **25** `dsh-app init` names (10 base + 6 domain + 9 pilots); three primary (`replenishment`, `procurement-feishu`, `returns`), 22 secondary; no deletion in 0.13.0.
- [Audit report sample](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit-report-sample.md) · [Design partner program](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md) · [Documentation index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md).
- [Write guardrail kernel spec](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-guardrail-kernel.md) and [MCP approval proxy](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/mcp-approval-proxy.md) are extracted into [`@yuhangwu97/dsh-app-guardrails`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) (`guardrails/`, 0.13.0, **first npm publication pending**; no DSH/core dependency; kernel + MCP proxy + Vercel AI SDK/Mastra/LangGraph/Dify structural adapters; fake/structural tests only; 26 error codes, no 27th; release integration pending); `@yuhangwu97/dsh-app-runtime-dsh` is the new DSH runtime package (first npm publication pending).
- [Open-core and license boundary](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/open-core.md) (proposal) · [Design partner outreach kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partner-outreach.md) (0 confirmed partners) · template aliases: `dsh-app init approval` now generates `procurement-feishu` with a deprecated-alias warning, secondary templates warn to stderr naming the primary three, primary templates are silent, `init --help` works (see [template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md)).

<a id="what-is-dsh-app-sdk"></a>

## What Is DSH App SDK?

**DSH App SDK** is an open-source **enterprise AI Agent application SDK** built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It unifies model orchestration, knowledge retrieval, persistent conversations, six-domain business connectors, OpenAPI tool & UI generation, React / Vue components, multi-stage approvals, and production observability under one cohesive, strongly typed API.

### Packages

| Package | Contents | Install |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` (core) | Agent runtime, tools, composed apps, knowledge, approvals, gateway APIs, plugin catalog/install/call, pilots, local debugger, `dsh-app` CLI, and the thin capabilities layer (`/capabilities`: native read-only web, outbound notifications, tool-capable DSH plugin adoption). Root exposes 18 runtime exports; `package.json` has 61 `exports` entries (root + 15 subpaths including `/capabilities` + `./package.json` + 44 explicit `./internal/<path>.js` Studio-bridge entries, no wildcard). Ships `dist`, `examples/templates`, `examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/dsh-connectors.json`, `examples/mcp-presets.json`, `examples/course.mjs`, `skills/dsh-app-sdk/SKILL.md`, `README.md`, `LICENSE` and `llms.txt`. | `npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0` |
| `@yuhangwu97/dsh-app-studio` (Studio) | Admin console, tenant/publishing services, connector design, model gateway/ledgers, queues/schedules/webhooks, enterprise and production verifiers, employee workbench (locally adapted MIT frame pieces; `enterprise-web/THIRD_PARTY_NOTICES.md`; no DSH client UI deep imports). Ships `dist`, `console`, `enterprise-web`. | `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.12.0.tgz` |
| `@yuhangwu97/dsh-app-plugin-kit` (plugin-kit) | `dsh-plugin` CLI and programmatic helpers for plugin authors and CI: `test` (manifest or installed-profile verification), `report` (JSON/Markdown), `badge` (SVG) and `matrix` (self-contained HTML across DSH × SDK versions). Ships `dist`, `README.md`, `LICENSE`. | `npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz` |
| `@yuhangwu97/dsh-app-client` (browser client) | Zero-dependency Fetch/SSE client with React, Vue and Vercel AI SDK adapters; also re-exported as `@yuhangwu97/dsh-app-sdk/client`. Shipped from `clients/browser` as its own package. | `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.12.0.tgz` |

| `@yuhangwu97/dsh-app-runtime-dsh` (DSH runtime, **first npm publication pending**) | `0.13.0` released (tag `v0.13.0`; first npm publication pending): eight pinned `@deepseek-ai/*@0.3.0-rc.4` dependencies for DSH mode/plugins/capability worker; core no longer auto-installs DSH — `npm install @yuhangwu97/dsh-app-runtime-dsh`; core-only budget ≤30 MiB (measured 29.4 MiB/30 packages; <15 MiB not adopted), DSH mode budget ≤750 MiB (measured 748.5 MiB/670 packages); generated `general`/`enterprise` templates declare the runtime package in `optionalDependencies` (host-only templates such as `procurement-feishu` do not); DSH mode still needs Node `^24.22.3 || >=26.13.1`; release candidate `0.13.0` predates this split. |
| `@yuhangwu97/dsh-app-guardrails` (guardrails, **first npm publication pending**) | `0.13.0` released (tag `v0.13.0`; first npm publication pending): independent kernel + MCP approval proxy; Vercel AI SDK + LangGraph real verified offline (`ai@7.1.20`: `tool()`/`generateText`/`MockLanguageModelV4`; `@langchain/langgraph@1.8.2`: node/`StateGraph`/`interrupt()`/`Command(resume)` — structural tool shape, not a `@langchain/core` `tool()` drop-in); Mastra structural only (`@mastra/core@1.91.0` not installed), Dify structural fake fetch; `ai`/`@langchain/langgraph` devDependencies only (not packed; runtime size unchanged); 21 tests (17+4); 26 error codes, no 27th; release integration pending; also HTTP sidecar/OpenAPI (`@yuhangwu97/dsh-app-guardrails/http`: `/v1/authorize|approve|execute|reconcile|receipts/{key}|audit`; `guardrails/openapi.json` shipped in the package; no TLS/OAuth/SSE) and Write-Safe self-check/badge (`@yuhangwu97/dsh-app-guardrails/conformance`; 14 invariants; kernel/HTTP 14/14, MCP 13 pass + 1 honest skip; self-check label, not certification/audit/security guarantee; no central authority/single maintainer; skipped checks reported honestly) — see [Write-Safe conformance](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-safe-conformance.md); Tool/model middleware (released in 0.13.0; `/runtime`): `wrapTool`/`wrapModel` with `retry`/`cache`/`redact`/`timeout`/`metrics`/`validate`/`mock` (tool) and `fallback`/`routing`/`retryModel`/`cacheModel`/`repairJson`/`metricsModel`/`timeoutModel` (model); safe write defaults, logs-only redaction, usage preserved, 13 tests — see [Middleware](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/middleware.md); SDK P0/P1 (released in 0.13.0); Post-0.13.0 Unreleased batch: Client/UI SDK (`/gateway`/`/client`: `renderApprovalCard`/`renderToolCall`/`renderCitations`/`renderArtifact`/`summarizeToolInput`; `createStreamingChat` deltas/tool events/cancel/error/opt-in `Last-Event-ID` reconnect; `parseUiSse`/`parseUiNdjson`; `createNextProxyHandler`/`createReactServerUi`; React/Vue bindings; no real React/Vue/Next runtime tests, plain-text markdown, best-effort redaction not DLP, Next no cookie forwarding); Plugin/Skill SDK (`/runtime`: `defineSkill`/`renderSkill`/`skillFromMarkdown`/`evaluateSkill`/`runSkillEval`; `createSkillRegistry`/`createPluginRegistry` version/CAS/stable/rollback/0600 file; `definePlugin`/`pluginDescriptor`/compatibility/self-tests; **hot reload NOT implemented**; permissions descriptive); Observability (`/runtime`: trace viewer/timeline, `traceAt` time travel, `compareTraces`/`diffTraces`, cost attribution host pricing, cache tokens, `traceToOtelSpans`; trace state is not deterministic re-execution); Edge/Serverless (`/gateway`: `createEdgeHandler` etc. Request→Response, /v1/app|ask|chat|run subset, JSON+SSE, Bearer/apiKey/tenant, CORS; no Node-only imports; no platform adapters/Durable Objects/KV/R2; structural/offline tests only). See [UI SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/ui-sdk.md) · [Plugin/Skill SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-skill-sdk.md) · [Trace observability](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/trace-observability.md) · [Edge/serverless](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/edge-serverless.md);  Parallel/streaming tool execution (Unreleased; `/runtime`): `executeTools`/`runTools`/`streamTools`/`executeToolStream` (sequential default, concurrency 1..8, input-order results, per-call errors/continueOnError, maxToolCalls 64, timeout/deadline/signal, progress/result events, increasing seq, ordered best-effort onEvent; direct tools keep authorize/receipts/idempotency/wrapTool; **approval-gated tools never invoke directly** — host `approvalScope` required else NOT_CONFIGURED; no implicit retry/cache/dedupe; events have no args/error detail; event-only redaction/clipping, returned results keep full output; JS promises cannot be force-cancelled — abort signals + `abortGraceMs`; not wired into HostModel/DSH loops); 12 tests — see [Parallel and streaming tool execution](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-execution.md);  memory depth (`createPostgresCapabilityMemoryStore`/`postgresCapabilityMemoryStoreSchema`; `createSemanticMemoryStore` injectable embed/rerank; `createMemoryDepthStore`/`createCompressedMemory` TTL/prune/ACL/compress; DSH plugin tools require intrinsic approval by default — readOnlyTools/readOnlyPlugins opt safe tools/plugins into read-only, writeTools overrides; configure approval.reviewer); connectors breadth (GraphQL→tools read/write approval; inbound webhooks HMAC/dedupe/no auto model call; OAuth refresh single-flight/401 retry; pagination/idempotencyKey; contract tests/sandbox structural); knowledge depth (HTML/email regex extraction not full parser; PDF/audio host-injected extractPdf/transcribe; host rerank; version/expiry; bounded agentic RAG); saga (reverse compensation/timers/signals/event log no args/idempotent retry/reconcile/tenant; host-driven, no daemon, no exactly-once/distributed locks). See [Memory depth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/memory-depth.md) · [Connectors breadth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors-breadth.md) · [Knowledge depth](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-depth.md) · [Saga](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/saga.md);  Definitions and registry (released in 0.13.0; `/runtime`): `definePrompt`/`renderPrompt`/`renderPromptMessages` (only `{{var}}`/`{{>partial}}`, no JS/conditionals/loops; missing/unknown → `INVALID_INPUT`; 32 KiB template/64 KiB output/depth 8); `defineAgent`/`createAgentFromDefinition` (one of `instructions`/`instructionsPath`/`prompt`; string or HostModel model only; tools name refs; approvals descriptor metadata; fail-closed; does not call `createAgent`); `defineWorkflow`/`workflowDescriptor` (structural steps, no execution); `createDefinitionRegistry`/`createAgentRegistry`/`createPromptRegistry`/`resolveAgent` (version+CAS, deterministic canary bucket, `byTenant` memory-only, rollback, multi-tenant, file registry 0600/≤1 MiB/no cross-process lock); YAML/JSON loaders (≤256 KiB, relative instructionsPath ≤64 KiB, safety validation); 11 tests — see [Definitions and registry](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/definitions.md);  Eval/Benchmark SDK (`/testing`: `defineEval`/`runEval`/`compareEval`/`formatEvalReport`; offline; host-injected judge/baseline; CLI `dsh-app eval`), A2A server (`/gateway`: Agent Card, JSON-RPC `message/send`/`message/stream`/`tasks/get`/`tasks/cancel`; structural A2A, not full spec compliance), MCP server mode (`initialize`/`ping`/`tools/list`/`tools/call`; HTTP + optional stdio; tools/agents-as-tool; approval-gated writes never bypassed; tools only), OpenAI-compatible endpoints (`/v1/chat/completions` non-stream/SSE+`[DONE]`, function tools loop, usage; `/v1/responses` minimal; subset, not OpenAI SDK tested) + recoverable SSE (monotonic ids, Last-Event-ID replay-then-live, TTL/maxEvents; in-memory/process-local, not wired into `/v1/app`), context engineering (`createContextPipeline`/`applyContext`/`wrapHostModel`/`createPromptCache`/`createWorkingMemory`/`truncateWithMarker`/`estimateTokens`; tool-output clipping/untrusted evidence/working memory/prompt cache; host models only). See [Eval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/eval.md) · [A2A/MCP server](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/a2a-mcp-server.md) · [OpenAI-compatible](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openai-compatible.md) · [Context engineering](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/context-engineering.md); also 11 contract-skeleton write recipes (SAP/NetSuite/Dynamics/Salesforce/Kingdee/Yonyou/DingTalk/WeCom/Feishu/Jira/ServiceNow/payment-refund; 35 tools; `contract-skeleton`, `verified:false`, not verified against real vendor APIs, no secrets/URLs) P0 productization (library in tree; package **not published**; not production-hardened): MCP HTTP hardening (headers/headerProvider/oauth token, SSRF allowPrivate, redirect error/follow, 401/403/429/timeout mapping, per-tenant/tool rateLimit, onApproval hook; stdio unchanged; no reconnect/OAuth refresh/transparent proxy/distributed limiter); approval inbox `createApprovalInbox` (multi-level chains/SoD/delegation no widening/escalation/reminders/tick/timeouts/idempotent decisions; memory/file/custom stores; tenant isolation; Feishu/DingTalk/WeCom/Slack/Teams/Email structural payload builders; not an executor; Studio inbox separate); `createPostgresReceiptStore`/`postgresReceiptStoreSchema` (structural pool, CAS + lock_timeout, 16 KiB output, argsHash/requestId no raw args, no pg dependency); `createReconcileWorker` (runOnce/pending/close host-called no timers; null stays pending/attempts/backoff; CAS conflict retry; never executes/resubmits); `createAuditExporter` (allowlist fields/redactKeys/filter/JSON/CSV RFC4180/retention; structural Splunk HEC/Elastic bulk/Teams webhook; no PDF/WORM/durable archive; not verified against real SIEM); `createGuardrailPolicy` (conditions/outcomes dual_control/chains/SoD/budgets host usage/simulate/explain/versioned CAS/OPA/Cedar structural/procurement-expense-refund templates); `createAgentIdentity` (chain validation/delegation no widening/service accounts/OIDC/SCIM structural/RBAC/ABAC/approval authority/tenant isolation); same-key-different-args (argsHash → `INVALID_INPUT`, no execute/overwrite; secret-like keys excluded; legacy receipts compatible). Tests: guardrails 70 (17 package + 4 real + 10 inbox + 8 ops + 12 HTTP/Write-Safe + 10 recipes + 9 policy/identity). See [Guardrails package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md). and an offline mock ERP sandbox `examples/guardrails/mock-erp.mjs` — see [recipes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/guardrails/recipes/README.md); [package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md). |

**DSH runtime split (0.13.0):** the core package no longer ships `@deepseek-ai/*` as `optionalDependencies`; DSH mode, DSH plugins and the capability DSH worker require `npm install @yuhangwu97/dsh-app-runtime-dsh` (missing → `NOT_CONFIGURED` `Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh`). Published `0.12.0` still includes optional DSH deps; core-only budget ≤30 MiB (measured 29.4 MiB/30 packages; <15 MiB not adopted — docs/size-budget.md), DSH mode budget ≤750 MiB (measured 748.5 MiB/670 packages); DSH Node range is unchanged (`^24.22.3 || >=26.13.1`).

**Node.js requirements:** all packages support **Node.js 22+** for core/host-only use (no DSH runtime). The DSH-backed runtime — `scripted` / DeepSeek / OpenAI models, DSH plugins and `dsh-plugin` verification — requires **Node.js `^24.22.3 || >=26.13.1`**, which is recommended; on Node.js versions outside the DSH 0.3 engine range (Node 22, Node 24 below 24.22.3, Node 25) npm skips the optional DSH packages with `EBADENGINE`. `dsh-app doctor` works without optional DSH and reports `nodeMinimum` (`>=22`), `dshNodeMinimum` (`^24.22.3 || >=26.13.1`), `nodeSupportsDsh` and `warnings` (plus `dshInstalled`, `client`, `runtime` and `profile`). The DSH 0.3 engine range is `^24.22.3 || >=26.13.1` (Node 25 is unsupported). The optional `@deepseek-ai/*` DSH packages are pinned at `0.3.0-rc.4` (npm `latest`/`next` at the time of this upgrade).

`0.12.0` splits Studio and the plugin-kit CLI out of the core package. The core SDK `@yuhangwu97/dsh-app-sdk@0.13.0` is available on npm. Studio, plugin-kit and the browser client are temporarily distributed as versioned [GitHub Release archives](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) while their first npm publication is pending. Console and enterprise APIs now come from `@yuhangwu97/dsh-app-studio` instead of `@yuhangwu97/dsh-app-sdk/tooling`; `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` and `init enterprise` load Studio dynamically and print an install hint when it is missing. Plugin authors and CI use `npx --no-install dsh-plugin test ./plugins.json --report report.json`, then `dsh-plugin badge` / `dsh-plugin matrix`; see the [plugin kit guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md). Core npm no longer ships `docs/`, `apps/`, most examples or skills other than `skills/dsh-app-sdk/SKILL.md`; they remain in this GitHub repository and on the [documentation site](https://yuhangwu97.github.io/dsh-app-sdk/en/), and README/`llms.txt`/SKILL links use absolute GitHub URLs. See the [Studio package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md).

### Why Choose DSH App SDK?

- **One composable API, multiple delivery paths**: Define `createApp()` once to combine knowledge, conversation history, domain `features` / `preset`s, MCP/Skills/plugins, and approvals—and get in-process calls, Zod-typed `generate()`, real-time `stream()`, an HTTP/SSE handler, and the `dsh-app dev` loopback debugger from the same instance.
- **Connect an API visually.** In an enterprise project generated from this source, run `npm run studio` (needs `@yuhangwu97/dsh-app-studio`; see the [Studio package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md)) and open the [connector marketplace](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-market.md). The [HTTP designer](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http-actions.zh-CN.md) adds eight templates, a tenant template library, OAuth 2.0 client credentials, up to six GET steps with branches, approved writes and direct APIs. Import OpenAPI or enter a path and sample response. Map single or paginated GETs, choose visible fields and limit access by role and department. Use `npm run connectors` for initial deployment. Publish and roll back changes online within trusted origins.
- **Reuse domain templates and connectors.** Start with HR, Finance, Inventory, Procurement, Sales, and Support templates, map paths and fields with `defineConnector`, or generate tools and React / Vue components from OpenAPI 3.0/3.1. The host integrates employee identity and authorization and connects idempotent writes and receipt lookup to the business system.
- **Ready-made frontend & interactive UX**: Ships with a zero-runtime-dependency standalone browser client (`@yuhangwu97/dsh-app-client`), React / Vue chat views (`DshChat`), proactive follow-ups & dynamic forms, business cards, reviewer/applicant approval inboxes, resumable tasks (`useDshTask`), and Vercel AI SDK `useChat` (`/vercel`).
- **Multiple languages and offline validation.** TypeScript, Go 1.22+, and Python 3.10+ support local agents and the composed app HTTP API. The [client matrix](#three-language-sdk) shows which features each client supports. Deterministic `scripted()` models let you exercise application flows offline.
- **Production orchestration & engineering reliability**: Includes `workflow()` (in-process steps, parallel groups and branches) and `workflow({ durable })` (persisted runs with approval gates, explicit retry and receipt reconciliation), low-level `durableWorkflow`/`dag`, multi-agent `createAgentTeam()`, opt-in durable task scheduling with lease recovery, multi-stage human approvals with idempotent receipt reconciliation, plus multi-tenant isolation, host-owned credentials, context/cost budgets, audit trails, and OpenTelemetry / Prometheus observability.

---

<a id="feature-list"></a><a id="core-advantages"></a><a id="core-security-boundary"></a>

## Feature List

| Capability Area | What You Get Out of the Box | Key Entrypoints & Docs |
| --- | --- | --- |
| **1. Composed Apps, Presets & Typed Output** | • **Define once, run anywhere**: Combine knowledge, conversation history, tools, domain `features`, and approvals in `createApp()` for in-process `run()`, `generate()`, `stream()`, and `POST /v1/app` HTTP/SSE<br>• **8 App Presets & Zod output**: Includes the `office` preset; `app.generate()` returns Zod-validated business objects `data` + verified citations<br>• **Loopback debugger & streaming**: `dsh-app dev` inspects every retrieval, tool call, citation, and usage step locally | [`@yuhangwu97/dsh-app-sdk/app`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md)<br>[Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [App presets](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-presets.en.md) · [Local debugger](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dev-tools.en.md) |
| **2. Six Enterprise Domains & Connector Mapping** | • **Ready-made business operations (8 reads + 7 approval writes)**: Covers **HR** (profile/leave), **Finance** (budget/expenses), **Inventory** (stock/reserve/transfer), **Procurement** (PO/requisition), **Sales** (orders/returns), and **Support** (tickets/assign)<br>• **Adapt existing HR/ERP/WMS**: `defineConnector` and `dsh-app add business` map real service paths and fields; directory-backed role & employee identity binding<br>• **OpenAPI automation**: `openapi()` and `dsh-app add openapi --ui` generate read-only GET tools, approval-gated POST tools, and typed React / Vue cards & forms | [`@yuhangwu97/dsh-app-sdk/connectors`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-mapping.en.md)<br>[Office agent](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/business.en.md) · [Connector mapping](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-mapping.en.md) · [Domain templates](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/business-templates.en.md) · [OpenAPI tools](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openapi-tools.en.md) |
| **3. Multi-Stage Approvals, Inbox & Durable Tasks** | • **Tool-level & multi-stage approvals**: Supports conditional tool approval (`approval.required` predicate executes below-threshold writes directly with business idempotency keys (`approval.idempotencyKey`; legacy args-hash fallback warns in dev); `summary`/`reconcile` aliases), single- and two-stage reviews (e.g. warehouse transfer + procurement/finance purchase approval), role verification, and React / Vue reviewer & applicant Inboxes<br>• **Lost-reply receipt reconciliation**: Atomic CAS checkpoints (memory / PostgreSQL) + deterministic `Idempotency-Key` reconcile uncertain writes via `readReceipt` instead of blind retries<br>• **Orchestration & task workers**: `workflow()` with named steps, parallel/branch composites and `workflow({ durable })` for approval-gated persisted runs (`durableWorkflow`/`dag` remain low-level APIs), `createAgentTeam()`, opt-in background task scheduling with lease renewal, and `useDshTask` reload recovery | [`@yuhangwu97/dsh-app-sdk/orchestration`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md)<br>[Replenishment (2-stage)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.en.md) · [Approval inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md) · [Tool approval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [Task workers](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-worker.en.md) |
| **4. Enterprise Knowledge & Persistent Conversations** | • **Multi-source retrieval & RLS**: Inline Markdown index, PostgreSQL `FORCE RLS` + `pgvector` RRF hybrid search (with Han bigrams), Dify / RAGFlow adapters, and resumable incremental sync<br>• **Persistent threads & interactive prompts**: `POST /v1/conversations` with thread listing, reload reattachment, and cancellation; `ctx.ask` proactive follow-ups, dynamic forms, and host-managed file references<br>• **Strict citation verification**: Re-verifies every passage shown to the model before answering; fails closed on revoked access | [`@yuhangwu97/dsh-app-sdk/knowledge`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md)<br>[Source registry](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-presets.en.md) · [Publish a Dify or RAGFlow app](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-deploy.md#external-knowledge)<br>[Refund end-to-end flow](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/refund.en.md) · [Postgres](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/postgres.md) · [Incremental sync](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/sync.md) |
| **5. Standalone Browser Client, React / Vue & Vercel AI SDK** | • **Zero-dep browser package**: `@yuhangwu97/dsh-app-client` (sharing `/client` & `/vercel` with the SDK) handles Fetch/SSE, `ClientError`, and bearer-token auth (no cookies, redirects, or model keys)<br>• **Drop-in UI components & hooks**: React / Vue chat views (`DshChat` / `useDshChat`), business cards, approval inboxes, `useDshTask`, and `createDshTransport` for Vercel AI SDK `useChat` | [`@yuhangwu97/dsh-app-client`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md)<br>[Standalone client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md) · [React / Vue UI](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md) · [Task client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/task-client.en.md) |
| **6. Polyglot SDKs, Extensions & Production Governance** | • **Pure-stdlib Go & Python**: Go 1.22+ and Python 3.10+ ship both **in-process runtimes** (tools, agents, knowledge, durable workflows, local DSH bridge) and **composed / gateway clients**<br>• **Capabilities layer**: `@yuhangwu97/dsh-app-sdk/capabilities` adds native read-only web, outbound notifications and tool-capable DSH plugin adoption under `dsh.capabilities.json` policy; `dsh-app capabilities` CLI; Studio Capabilities panel<br>• **Unified extensions & observability**: `loadExtensions` loads MCP, Agent Skills, DSH plugins, and host tools together; declare them in `dsh.extensions.json` and manage entries with `dsh-app add plugin`, `add skill` or `add mcp`<br>• **Unified errors & offline testing**: `DshError` (alias `AppError`) carries stable codes, `hint`, `docUrl`, `retryable` and `status`; `cassetteModel`/`expectToolCall` from `/testing` and `dsh-app test` run deterministic tests offline. Built-in context budgets, evaluation comparisons, load sampling, OIDC, quotas, HMAC audit, and zero-dep OTel / Prometheus `/healthz` `/readyz` `/metrics` | [Go SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md) · [Python SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md)<br>[Extensions](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-extensions.en.md) · [Production budgets & evals](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-production.en.md) · [Observability](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/observability.md) · [Security](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md) |

---

<a id="architecture"></a>

## Architecture Overview

<p align="center"><a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK — System Architecture Overview across Client SDKs, Trusted Host Runtime, and Enterprise Assets"></a></p>

- **Client Layer (3-Language SDKs & Frontend Components)**: Run directly in-process in TypeScript, Go, or Python—or connect via `@yuhangwu97/dsh-app-client` (React / Vue / Vercel `useChat`), Go, Python, or OpenAPI 3.1 using business session tokens only (zero model keys in callers).
- **Core Layer (Trusted Host Runtime & Multi-Tenant Gateway)**: Owns OIDC/directory identity verification, quotas, budgets, HMAC audit, `createApp` / domain presets / conversations / multi-stage approvals / task workers, and isolates a zero-credential DSH subprocess over an ephemeral `127.0.0.1` proxy.
- **Asset Layer (Enterprise Ecosystem)**: Connects HR / ERP / WMS services (`defineConnector` / `openapi()`), PostgreSQL `FORCE RLS` + `pgvector`, Dify / RAGFlow, DeepSeek / OpenAI-compatible / vLLM / Ollama models, MCP, Agent Skills, and DSH plugins. The thin **capabilities layer** (`@yuhangwu97/dsh-app-sdk/capabilities`) exposes native read-only web tools, outbound webhook/Feishu notifications and adopted tool-capable DSH plugin tools under host policy (`dsh.capabilities.json`).

### Capabilities Layer

`@yuhangwu97/dsh-app-sdk/capabilities` (exports 60 → 61; root stays 18; new `src/capabilities` layer; 203 files / 938 internal imports in `check-layers`) is the thin DSH capability consumption and governance layer:

- **Native `web` (read-only)**: host `web_search`/`web_fetch` with keyless DuckDuckGo + configurable providers, SSRF/allow-deny, redirect/content-type/output bounds; official DSH web presets are preferred when the DSH runtime is present.
- **Native `notify` (no model tools)**: HMAC-signed webhook + Feishu custom bot with retries for safe statuses, SSRF/host allowlist guards, plus Studio notifications and test-send panel (`/api/capabilities/notifications`).
- **DSH plugin adoption**: reuse `dsh-app plugins install` pins/trust; only tool-capable plugins; no plugin tool exposed until a tenant/app allowlist entry; plugin code runs in a warm per-tenant DSH worker (first call ≈1.1–1.3 s, warm ≈37–43 ms vs `callPluginTool` ≈1.1–2.0 s); DSH absent → provider `unavailable` (`DSH_UNAVAILABLE`).
- **Tool aliases for collisions**: the first declaration keeps its name (native `web` tools are processed first and keep theirs); colliding DSH plugin tools get deterministic host aliases from origin/provider id + original name (`<prefix>_<original>`, `_2` suffix); aliased descriptors carry `originalName`/`origin`; policy allowlist and CLI `call` use the canonical alias; invalid names/unsupported schemas remain blocked fail-closed.
- **CLI**: `dsh-app capabilities list|tools|call|enable|disable`; local policy `dsh.capabilities.json` (native read-only default; every other tool needs an allowlist; 256 KiB/1,024 entries; atomic `0600` writes).
- **Write-tool approval and enterprise governance**: policy root `approval` classifies canonical/alias tools as write tools (native read-only tools blocked; missing `approval.reviewer` blocked `approval reviewer not configured`); runtime `approval` provides `reviewer`/`reconcile`/`summary`; write tools use `requiresApproval: true` with strict zod input and bounded output; `createApp` suspend/approve/reject/reconcile flow; `policyStore` (file/memory/PostgreSQL CAS, `postgresHaPool`/Patroni, refresh TTL, fail-closed), per-tenant `quota` (per-node in-memory), best-effort `audit` events/sinks; `examples/dsh-connectors.json` + `dsh-app connectors list [term] [--json]` (7 profile-level DSH connectors; no `dsh-app connectors install` wrapper); `examples/mcp-presets.json` (20 docs-only unverified P3 presets). Remaining: P3 preset deeper install/review, optional sibling split (evaluated/deferred), existing limits. Decided: keep 26 `DshError` codes (no 27th); official preset promotion investigated (no candidate qualifies).
- **Studio**: admin **Capabilities** page + `GET /api/capabilities`, `GET /api/capabilities/notifications`, `POST /api/capabilities/notifications/test` (admin only; read-only provider/tool view; env-configured webhook/Feishu channels; per-tenant notification history persisted in the console CheckpointStore, last 20, in-memory fallback; best-effort `capabilityNotify` audit event in Operations Audit; no URLs/secrets).

See [Capabilities](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md), [Enterprise capability layer design](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-capability-design.md) and [Official DSH presets](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md#official-dsh-presets).

> Explore [Architecture & 5 ADRs](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) for the [Security Boundary diagram](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/security-boundary.svg), [5-Layer Dependency Graph](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/layers-architecture.svg), and the CI-enforced `npm run check:layers` gate.

---

<a id="quickstart"></a><a id="10-second-code-showcase"></a>

## Quickstart

Use **Node.js 22+** for the SDK core or **Node.js `^24.22.3 || >=26.13.1`** (recommended) for the DSH-backed runtime used by the scripted-model demos, DeepSeek/OpenAI models and DSH plugins; the quickstart demos below run DSH and need Node.js `^24.22.3 || >=26.13.1`. An internet connection is needed for the initial install; `npm ci` requires npm 11 (`packageManager: npm@11.21.3`; use `npx --yes npm@11.21.3 ci` locally), and `build:core` needs DSH declarations on Node 22. Run `npm run check:docs` before committing README/llms changes (it checks the pinned DSH `0.3.0-rc.4`, the DSH Node range and host Node 22+ statements). The `0.12.0` replenishment and office demos use simulated inventory and reviewers and a scripted model. No API key is required.

`createApp` is async and resolves to a unified `DshApp`; `app.generate` takes positional arguments `(session, input, { output, ...options })`. Upgrading from `0.11.0` or `0.12.0`? Run `npx dsh-app migrate [dir] [--write] [--await]`; see [Migrating from 0.12 to 1.0](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md). For [single-turn reads](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md#conversations-and-cards) or [PostgreSQL usage recovery](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/postgres-model-ledger.zh-CN.md), use the same `0.12.0` versions for the gateway and clients. Before upgrading Studio, pause submissions, drain the old queue and reconcile outstanding requests. See the [rollout checklist](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/sdk-rollout.md).

<a id="1-run-a-complete-business-agent-in-30-seconds-offline-zero-keys"></a>

### 1. Run a purchase approval

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.13.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

The east warehouse needs eight units. The west warehouse cannot spare enough stock, so the agent checks the quote and the budget. After the purchasing and finance reviewers approve, look for purchase request **`PO-001`** in the terminal.

Run `npm start -- lost-reply` to simulate a connection dropping after a stock transfer. The ledger shows `writeCalls: 1` and `receiptQueries: 1`. The agent looked up the receipt without repeating the write. [More scenarios](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.en.md)

<details>
<summary>Other ways to get started</summary>

**Office agent.** From a separate directory, create an app for HR, finance, inventory, procurement, sales and support.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.13.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
```

**Existing Node.js app.** Install the SDK and launch the [local debugger](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dev-tools.en.md).

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.13.0
npx --no-install dsh-app dev
```

With a local module (`dsh-app dev ./debug.mjs`), the entry module is watched and its default-export target is hot-reloaded in place: same origin and page token, `[dsh-app dev] reloaded ...` notices on stderr, a failed reload keeps the previous target and prints a warning, and static imports of the entry module stay cached (offline mode without a module is unchanged).

**Existing gateway.** Install the [standalone browser client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md) in your frontend project.

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

[Replenishment ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)) · [Office Agent ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256))

</details>

### 2. Code Integration: One `createApp()` Across Server & HTTP (`/app`)

Define `createApp()` once for in-process `app.run()`, Zod-typed `app.generate()`, real-time `app.stream()`, and HTTP/SSE `app.handler` (see [Composed Apps Guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md)). Call `await createApp(...)`: the unified `DshApp` exposes `handler`, `run`, `generate`, `stream`, `streamText`, `approvalStatus`, `resume`, `listen` and `close`:

```ts
import { createServer } from 'node:http'
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  tenant: 'shop',
  authenticate, // Host session resolver -> { tenant, user } | null
  model,        // Host-owned DeepSeek / OpenAI-compatible model or offline scripted()
  instructions: 'Answer using order data and return policy; never promise refunds.',
  knowledge: [{ id: 'returns', revision: '7', markdown: 'Items can be returned within 7 days of delivery.' }],
  memory: createMemory(),
  retain: ({ input }) => ({ user: input }),
  tools: [lookupOrder],
})

// 1) Grounded answer with citations, tool receipts, and usage
const reply = await app.run(session, 'Can I still return order A41?', { thread: 'returns-41' })

// 2) Typed structured business object validated by Zod
const structured = await app.generate(session, 'Can I still return order A41?', {
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})

// 3) Mount the exact same instance over HTTP/SSE (POST /v1/app)
createServer(app.handler).listen(8787, '127.0.0.1')
```

<details>
<summary><strong>Example A: Browser Event Streaming (<code>/client</code>), React/Vue Chat &amp; Vercel AI SDK <code>useChat</code> (<code>/vercel</code>)</strong></summary>

```ts
// Zero-dependency Fetch/SSE browser client (business bearer token only)
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
}
```

```tsx
// Vercel AI SDK useChat transport (compatible with ai@7 ChatTransport<UIMessage>)
import { useChat } from '@ai-sdk/react'
import { createDshTransport } from '@yuhangwu97/dsh-app-sdk/vercel'

const transport = createDshTransport({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
export const useHandbook = () => useChat({ transport })
```

> For protected SSE requests, the server can send status, progress, and heartbeats while checks are in progress. It delivers answer text and citations only after authorization and applicable evidence checks pass. A failed check ends the response with an error. See [SSE events](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/runtime-events.en.md), [React / Vue components](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md), and [Approval Inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md).

</details>

<details>
<summary><strong>Example B: Generate Approval-Gated Write Tools from OpenAPI (<code>openapi()</code> + <code>app.resume()</code>)</strong></summary>

```ts
import { createApp, openapi } from '@yuhangwu97/dsh-app-sdk/app'

const tools = await openapi({
  spec: './refunds.json',
  baseURL: 'https://orders.example.com/v1',
  tenant: 'shop',
  include: ['createRefund'],
  fields: { createRefund: ['reference'] },
  authorize: (who, op) => permissions.canUse(who, op),
  headers: (who, op, signal) => vault.businessHeaders(who, op, signal),
  writes: {
    createRefund: {
      authorize: (owner, args) => orders.canRequestRefund(owner, args.order),
      message: (args) => `Request refund for ${args.order} (rev ${args.revision})`,
      reviewer: (who, args, review) => orders.canReview(who, args.order, review.owner),
      readReceipt: ({ principal, idempotencyKey, signal }) =>
        orders.lookupReceipt(principal, idempotencyKey, signal),
    },
  },
})

const app = await createApp({ tenant: 'shop', authenticate, model, tools, approvals: { name: 'refunds', version: '1', store } })
const proposal = await app.run(session, 'Request a refund for order A41')
if (proposal.status === 'pending_approval') {
  const state = await app.resume(reviewerSession, proposal.runId, { decision: 'approve' })
  if (state.status === 'running') {
    await app.resume(reviewerSession, proposal.runId, { decision: 'reconcile' }) // check receipt only; never replay write
  }
}
```

> See [OpenAPI Tools](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openapi-tools.en.md), [Connector Mapping](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-mapping.en.md), and [Tool Approval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md).

</details>

<details>
<summary><strong>Example C: Go 1.22+ In-Process (pure stdlib, zero external deps / zero Node.js)</strong></summary>

```go
lookupOrder, _ := dshapp.NewTool(dshapp.ToolSpec{
	Name:        "lookup_order",
	Description: "Check remaining return days for the signed-in customer order",
	Parameters:  map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}, "required": []string{"id"}, "additionalProperties": false},
	Authorize:   func(_ context.Context, p dshapp.Principal, args map[string]any) (bool, error) { return p.Tenant == "shop" && p.User == "lin" && args["id"] == "A41", nil },
	Execute:     func(_ context.Context, _ dshapp.ToolContext, _ map[string]any) (any, error) { return map[string]any{"days": 4}, nil },
})

agent, _ := dshapp.NewAgent(dshapp.AgentConfig{
	Tools:         []*dshapp.Tool{lookupOrder},
	RequiredTools: []string{"lookup_order"},
	Model:         dshapp.ScriptedModel(dshapp.ScriptToolCall("lookup_order", map[string]any{"id": "A41"}), dshapp.ScriptText("Order A41 has 4 return days left.")),
})

res, _ := agent.Run(ctx, "Can I still return order A41?", dshapp.Principal{Tenant: "shop", User: "lin"})
fmt.Println(res.Text, res.Receipts) // Order A41 has 4 return days left. [lookup_order]
```

> Full offline examples: [`clients/go/examples/inprocess/main.go`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/examples/inprocess/main.go) · [Go composed client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/examples/composed/main.go) · [Go SDK README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md)

</details>

<details>
<summary><strong>Example D: Python 3.10+ In-Process (pure stdlib, zero external deps, sync &amp; <code>asyncio</code>)</strong></summary>

```python
from dsh_app_sdk import Principal, ScriptedModel, create_agent, tool

lookup_order = tool(
    name="lookup_order",
    description="Check remaining return days for the signed-in customer order",
    input_schema={"type": "object", "properties": {"id": {"type": "string", "minLength": 1}}, "required": ["id"], "additionalProperties": False},
    authorize=lambda who, args: who.tenant == "shop" and who.user == "lin" and args["id"] == "A41",
    execute=lambda args, _ctx: {"days": 4 if args["id"] == "A41" else 0},
)

agent = create_agent(
    tools=[lookup_order],
    required_tools=["lookup_order"],
    model=ScriptedModel({"tool": "lookup_order", "args": {"id": "A41"}}, "Order A41 has 4 return days left."),
)

res = agent.run("Can I still return order A41?", Principal(tenant="shop", user="lin"))
print(res.text, res.receipts)  # Order A41 has 4 return days left. ['lookup_order']
```

> Full offline examples: [`clients/python/examples/inprocess.py`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/inprocess.py) · [Python composed client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/composed.py) · [Python SDK README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md)

</details>

### 3. Add a community plugin, skill or MCP server

Declare reviewed extensions once in `dsh.extensions.json` and load them into an agent or an app. `dsh-app add` commands and `dsh.extensions.json` loading are available in `0.12.0`:

```sh
npx --no-install dsh-app add skill ./skills/returns
npx --no-install dsh-app add mcp https://mcp.example.com/mcp --tools lookup_order --id orders
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # review, then --trust
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust --config dsh.extensions.json   # also register the pinned plugin
```

`createAgent({ extensions })` retries a failed extension load or merge on the next call (success is cached), and `createApp` non-preset composed configs accept the same `extensions` value (single-operation `mode` configs reject it), merging tools/skills/plugins before compose; extension skills add prompt instructions, so keep `publicText` off. `add plugin --trust --config <file>` (or `--config=<file>`) also registers the pinned plugin in `dsh.extensions.json` after a successful install, failing closed on duplicate IDs/sources/tools or invalid configs; `--dry-run --config` only validates. `add mcp` rejects cross-server local tool-name collisions and invalid existing configs before writing; an MCP `cwd` resolves relative to the config directory; MCP connections and tool calls honor `AbortSignal`; and the MCP SDK loads lazily only when an MCP extension is used.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({ extensions: './dsh.extensions.json', model: 'deepseek' })
```

Use `loadExtensions('./dsh.extensions.json')` and spread `skills`, `plugins` and `tools` into a composed app, or pass `extensions` to a preset `createApp`. JSON entries cannot express host functions or custom grants. See [DSH plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dsh.md#one-config-for-skills-plugins-and-mcp), [Load extensions](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-extensions.en.md#dshextensionsjson), [MCP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/mcp.md#add-an-mcp-server-from-the-cli) and [Migrating from 0.12 to 1.0](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md).

### 4. Handle errors and test offline

SDK failures are `DshError` instances (`AppError` is an alias) with a stable `code`, `hint`, `docUrl`, `retryable` flag and HTTP `status`. Branch on `code`/`retryable`; never expose raw provider errors. See [Errors](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md).

`cassetteModel(file, options)` from `@yuhangwu97/dsh-app-sdk/testing` replays a recorded cassette by default (`mode: 'replay'`); pass `{ mode: 'record', upstream }` once (or call `recordModel(file, upstream)`) to record concrete steps — `upstream` can be a real model: `'deepseek'`/`'deepseek-<name>'` (reads `DEEPSEEK_API_KEY`), an OpenAI-compatible `{ protocol: 'openai', baseURL, name, apiKey? }` model, or a host model/step — then replay them offline and keyless with `replayModel(file)`. Cassettes are host models: host-mode agents only, no DSH plugins; they store only model outputs (`{ version: 1, steps: [...] }`, up to 1 MiB), and replay matches steps in order without re-checking prompts or tools, so assert receipts with `expectToolCall('tool_name')(result)`. Recording errors are `INVALID_INPUT` (bad/scripted/unknown upstream), `NOT_CONFIGURED` (missing DeepSeek key), `ABORTED`, `MODEL_UNAVAILABLE` (provider/network) and `INVALID_OUTPUT` (malformed response). Run `dsh-app test [pattern] [--json]` to discover and execute `**/*.agent.test.{mjs,js,ts}` with Node's test runner. See [Testing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md).

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

// lookup: a tool() such as lookup_order from the earlier examples
const agent = createAgent({ tools: [lookup], model: cassetteModel('./orders.cassette.json') })
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(result)
```

---

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK & Browser Transports

| Capability | TypeScript SDK / Browser Client 0.12.0 | Go 1.22+ / Python 3.10+ |
| --- | --- | --- |
| Local agents and composed apps | In-process Node.js agents (Harness / `host`) and `/v1/app` over JSON / SSE | In-process agents and `/v1/app` clients over JSON / SSE |
| [Task HTTP API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/task-client.en.md) | `start`, `status`, `cancel`, `result`, plus client-side `watch` | Supported by the Go and Python SDKs |
| [Approval Inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md) | `/v1/inbox` server and TypeScript client | Supports listing, fetching the original request, reviewing or reconciling external receipts, reassigning, and withdrawing |
| [Conversations HTTP contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/conversations.openapi.json) | `/v1/conversations` client | Supports `list`, `read`, `send`, `answer`, `cancel`, `review`, multilingual forms, and opt-in business cards |
| [React / Vue](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md) components | Provided by the TypeScript browser client | — |

Use the Go or Python client and gateway from the same `0.12.0` release. Enable `conversations` on the preset app. Opt in to cards with `WithCards()` in Go or `cards=True` in the synchronous or `asyncio` Python client. [Conversations and cards](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md#conversations-and-cards)

Go and Python versions are independent of the npm release. See the [client compatibility matrix](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md), [Go SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md), and [Python SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md). Other languages can use the [HTTP contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md).

---

<a id="engineering-deep-dives"></a>

## Engineering Deep-Dives

**9 code-backed bilingual engineering articles** are live on the docs site ([browse all 9 articles →](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)):

| Area | Featured Article | Key Topics |
| --- | --- | --- |
| **Runtime Security** | [Zero-Trust Agent Runtime: Host-Child Loopback Bridge & Tool Inventory Enforcement](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/zero-trust-runtime/) | Isolated temp dirs, dual-UUID loopback bridge, `checkToolInventory`, bounded schemas |
| **Access Control** | [Defending Against Mid-Flight Revocation (TOCTOU): From OAuth Introspection to Citation Reload](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/toctou-revocation/) | Uncached RFC 7662 introspection, multi-point `checkSession`/`checkAccess`, citation reload |
| **Storage & Isolation** | [PostgreSQL FORCE RLS & Hybrid Retrieval: Database-Enforced Multi-Tenant Isolation](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/postgres-rls/) | `FORCE RLS` split roles, Han bigrams, `pgvector` RRF hybrid search & scaling limits |
| **Durability** | [Never Blindly Retry Side Effects: Durable Approvals & Downstream Receipt Reconciliation](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/durable-receipts/) | SHA-256 plan digests, CAS claims, deterministic idempotency keys, `reconcileOnError` |
| **Architecture** | [Taming a 100+ File TypeScript SDK: 5-Layer Architecture & Zero-Dep CI Gate](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/five-layer-architecture/) | Five patterns that broke a 9-file runtime cycle, `check:layers` 0 violations |
| **Polyglot & OTel** | [In-process agents, gateway contracts, and observability for TypeScript, Go, and Python](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/multi-language-observability/) | Pure-stdlib Go/Python in-process runtimes, gateway SSE/409 receipts, PII-free OTel/Prometheus |

---

<a id="optional-companion-apps"></a>

## Optional Companion Apps: the Studio Package

The core SDK requires zero frontend components. For a visual admin console or an editable employee workbench, install the separate `@yuhangwu97/dsh-app-studio` package alongside the same core version:

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
```

| Companion App | Now ships in | Launch & Docs |
| --- | --- | --- |
| **Enterprise App Studio** (canvas orchestration, app market, knowledge search, queues, schedules, webhooks, OIDC/API key admin console) | `@yuhangwu97/dsh-app-studio` (`console/`, `dist/`) | `npx --no-install dsh-app console --studio` or `npm run studio` in a generated enterprise project · [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Studio guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio.md) · [Docker deployment](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-deploy.md) |
| **Enterprise Knowledge Workbench** (customizable React 18 employee search and Q&A starter) | `@yuhangwu97/dsh-app-studio` (`enterprise-web/`); the template code stays in the [repository](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/enterprise.mjs) | `npx --no-install dsh-app init enterprise my-service` (requires Studio) · [Workbench guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/enterprise.md) |

The all-in-one [dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)) bundles the workspace for local use. Studio commands (`dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*`, `init enterprise`) fail with a `NOT_CONFIGURED` install hint when `@yuhangwu97/dsh-app-studio` is missing.

<a id="deep-dive-documentation"></a>

---

Use the [manual rollout checklist (Chinese)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/sdk-rollout.md) to record results for access revocation, replenishment receipts, task recovery, client compatibility, and capacity in your target environment.

[Replenishment](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.en.md) · [Office agent](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/business.en.md) · [Connector mapping](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-mapping.en.md) · [Domain templates](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/business-templates.en.md) · [Approval inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md) · [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Standalone client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md) · [Enterprise guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-guide.md) · [Architecture](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
