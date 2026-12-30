# 0.16.0 Feature Notes & Unreleased Roadmap

This page holds the detailed capability matrix, verification boundaries, and recent release notes moved out of the top-level READMEs to keep the front door focused. For chronological commit-level history, see [CHANGELOG.md](../CHANGELOG.md). For installation and package availability, see [distribution.md](distribution.md).

## Release & Package Status

| Package | Version | npm Status | Notes |
| --- | --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` | `0.16.0` | Preparing release | Core SDK; host/no-DSH mode supports Node.js `>=22` (install size budget ≤30 MiB, measured 29.4 MiB / 30 packages). |
| `@yuhangwu97/dsh-app-runtime-dsh` | `0.16.0` | Preparing release | Pins 8 `@deepseek-ai/*@0.3.0-rc.4` packages for DSH mode, DSH plugins, and the capability worker (Node.js `^24.22.3 \|\| >=26.13.1`; DSH mode budget ≤750 MiB, measured 748.5 MiB / 670 packages). |
| `@yuhangwu97/dsh-app-guardrails` | `0.16.0` | Preparing release | Standalone write-guardrail kernel, MCP approval proxy, HTTP sidecar/OpenAPI, Write-Safe conformance suite, and framework adapters (no DSH/core dependency). |
| `@yuhangwu97/dsh-app-studio` | `0.16.0` | Preparing release | Admin console, enterprise/production verifiers, unified DSH Workspace, enterprise knowledge workflows, and Capabilities panel. |
| `@yuhangwu97/dsh-app-plugin-kit` | `0.16.0` | Preparing release | `dsh-plugin` CLI (`test`, `report`, `badge`, `matrix`) for plugin authors and CI. |
| `@yuhangwu97/dsh-app-client` | `0.16.0` | Preparing release | Zero-dependency browser Fetch/SSE client with React, Vue, and Vercel AI SDK adapters. |

Matching tarballs and `SHA256SUMS` are archived on [GitHub Release v0.16.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.16.0).

---

## Standalone Write Guardrails (`@yuhangwu97/dsh-app-guardrails`)

Full reference: [docs/guardrails-package.md](guardrails-package.md) · [docs/write-guardrail-kernel.md](write-guardrail-kernel.md) · [docs/mcp-approval-proxy.md](mcp-approval-proxy.md) · [docs/write-safe-conformance.md](write-safe-conformance.md) · [guardrails/recipes/README.md](../guardrails/recipes/README.md)

| Area | Included in tree | Verification & honest boundaries |
| --- | --- | --- |
| **Kernel & MCP proxy** | Framework-agnostic authorize / approve / execute / reconcile / receipt kernel; stdio + HTTP MCP approval proxy (`headers`/`headerProvider`/OAuth token, SSRF `allowPrivate`, redirect control, status mapping, per-tenant/tool `rateLimit`, `onApproval` hook). | 26 `DshError` codes (no 27th). No reconnect, OAuth refresh, transparent proxy, or distributed rate limiter. |
| **Framework adapters** | Vercel AI SDK, LangGraph, Mastra, Dify. | Vercel AI SDK (`ai@7.1.20`) and LangGraph (`@langchain/langgraph@1.8.2`, structural tool shape rather than `@langchain/core` `tool()` drop-in) verified offline with real packages (`devDependencies` only, not packed). Mastra and Dify are structural/fake-fetch only. |
| **HTTP sidecar & OpenAPI** | `@yuhangwu97/dsh-app-guardrails/http` (`/v1/authorize\|approve\|execute\|reconcile\|receipts/{key}\|audit`) + `guardrails/openapi.json`. | Bearer auth only; no TLS, OAuth, or SSE. |
| **Write-Safe self-check** | `@yuhangwu97/dsh-app-guardrails/conformance` (14 invariants; kernel/HTTP 14/14, MCP 13 pass + 1 honest skip) + `renderWriteSafeBadge`. | Self-check label only — **not** third-party certification, audit opinion, or security guarantee. |
| **Guardrails P0 modules** | `createApprovalInbox` (chains, SoD, delegation without widening, escalation/timeouts, structured Feishu/DingTalk/WeCom/Slack/Teams/Email payload builders), `createPostgresReceiptStore` (structural pool, CAS + `lock_timeout`, `argsHash`), `createReconcileWorker` (host-driven `runOnce`, never executes/resubmits), `createAuditExporter` (JSON/CSV RFC4180 + structural Splunk HEC/Elastic bulk/Teams webhook), `createGuardrailPolicy` (dual control, chains, SoD, budgets, simulate/explain, structural OPA/Cedar), `createAgentIdentity` (delegation chains, RBAC/ABAC, structural OIDC/SCIM), same-key-different-args rejection (`argsHash` → `INVALID_INPUT`). | Published in `@yuhangwu97/dsh-app-guardrails` (70 guardrails tests passing); not yet production-hardened against live backends. Channel payloads, SIEM exporters, OPA/Cedar, and OIDC/SCIM are structural and not verified against live vendor backends. |
| **Write recipes & mock ERP** | 11 contract-skeleton recipes (SAP, NetSuite, Dynamics, Salesforce, Kingdee, Yonyou, DingTalk, WeCom, Feishu, Jira, ServiceNow, payment/refund; 35 tools) + offline loopback `examples/guardrails/mock-erp.mjs`. | All recipes are `contract-skeleton` / `verified: false` — not verified against live vendor APIs. |

---

## Core SDK Additions (0.13.0 Released)

| Capability | Entrypoints & highlights | Honest boundaries | Guide |
| --- | --- | --- | --- |
| **Tool & model middleware** | `/runtime`: `wrapTool` (`retry`, `cache`, `redact`, `timeout`, `metrics`, `validate`, `mock`) and `wrapModel` (`fallback`, `routing`, `retryModel`, `cacheModel`, `repairJson`, `metricsModel`, `timeoutModel`). | Safe write defaults (no implicit retry/cache on writes); redaction applies to logs only; `wrapModel` supports host models only; wrapped approval tools cannot yet be passed directly to `createToolApprovals`. | [middleware.md](middleware.md) |
| **Definitions & registry** | `/runtime`: `definePrompt`/`renderPrompt`, `defineAgent`/`createAgentFromDefinition`, `defineWorkflow`, `createDefinitionRegistry` (version + CAS, deterministic canary, rollback, multi-tenant, YAML/JSON loaders). | Prompts support `{{var}}`/`{{>partial}}` only (no control flow); definitions accept string/HostModel only; file registry is single-process without cross-process lock; `byTenant` canary is in-memory only. | [definitions.md](definitions.md) |
| **Eval & benchmark SDK** | `/testing`: `defineEval`, `runEval`, `compareEval`, `formatEvalReport`, plus CLI `dsh-app eval`. | Offline; judge and baseline are host-injected (no built-in model/network). | [eval.md](eval.md) |
| **A2A & MCP server modes** | `/gateway`: `createA2AServer` (Agent Card + JSON-RPC) and `createMcpServer` (HTTP + optional stdio; approval-gated writes never bypassed). | Structural protocol subsets; MCP server exposes `tools` only (no resources/prompts); not full spec-conformance tested against external clients. | [a2a-mcp-server.md](a2a-mcp-server.md) |
| **OpenAI-compatible & resumable SSE** | `/gateway`: `/v1/chat/completions`, minimal `/v1/responses`, `createResumableSse` (`Last-Event-ID` replay-then-live), and opt-in `resumableSse` wired into `/v1/app`. | Text + function-tools subset (not tested against OpenAI SDK); resumable SSE is in-memory/process-local. | [openai-compatible.md](openai-compatible.md) |
| **Context engineering** | `/runtime`: `createContextPipeline`, `wrapHostModel`, `createPromptCache`, `createWorkingMemory`, `truncateWithMarker`. | Host models only; heuristic token estimates. | [context-engineering.md](context-engineering.md) |
| **Memory depth** | Postgres capability memory store, semantic/hybrid memory store (injectable embed/rerank), TTL/prune/ACL/compression. | Structural Postgres pool (no `pg` dependency); embeddings/rerank are host-injected. | [memory-depth.md](memory-depth.md) |
| **Connectors breadth** | GraphQL → tools (read direct, mutation approval), inbound webhooks (HMAC + dedupe), OAuth single-flight refresh, pagination/idempotencyKey, contract sandbox. | Structural/offline tests; not verified against live GraphQL/OAuth/webhook providers. | [connectors-breadth.md](connectors-breadth.md) |
| **Knowledge depth** | HTML/email adapters, host-injected PDF/audio extractors, host rerank, version/expiry, bounded agentic RAG. | Regex-based HTML/email extraction (not a full HTML/MIME parser); PDF/audio require host callbacks. | [knowledge-depth.md](knowledge-depth.md) |
| **Durable sagas** | `createSaga`/`defineSaga` with reverse-order compensation, host-driven timers/signals, redacted event log, idempotent retry, and reconcile. | Host-driven only — no background daemon, no exactly-once guarantee, and no distributed locks. | [saga.md](saga.md) |
| **Business keys for approval writes** | `approval.idempotencyKey: (input, who) => businessKey` on `tool()` and `defineConnector`/`BusinessGateway` (hashed with tenant + scope + tool; `procurement-feishu` uses `quoteId`), now shared across both direct conditional writes and suspended approval runs (cross-run dedupe/reconcile/replay once completed or receipted). | Tools without `approval.idempotencyKey` keep the legacy args-hash fallback for direct writes (emitting `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` in dev) and per-run keys for suspended approval runs. | [tool-approval.md](tool-approval.md) |
| **P3 capabilities** | Opt-in native memory pack (`memory_*`), local plugin registry + single-level rollback (`plugins rollback/registry/history`), P3 MCP preset isolated install checks (3/20 verified, docs-only). | Memory file store has no Postgres backend yet; plugin rollback is local-only without remote registry/GC; all P3 presets remain docs-only. | [capabilities.md](capabilities.md) |

---

## 0.14.0 Additions (Unified Workspace, Intrinsic DSH Approval & P1 Batch)

These modules were included in `0.14.0`:

| Capability | Entrypoints & highlights | Honest boundaries | Guide |
| --- | --- | --- | --- |
| **DSH plugin intrinsic approval** | `dshPluginProvider` marks adopted DSH plugin tools `requiresApproval: true` by default (fail-closed); explicit `readOnlyTools`/`readOnlyPlugins` opt-in and `writeTools` override. | Requires configured `approval.reviewer` unless opted into read-only; verified offline with fake worker. | [capabilities.md](capabilities.md) |
| **Parallel & streaming tool execution** | `/runtime`: `executeTools`, `runTools`, `streamTools`, `executeToolStream` (default sequential, opt-in concurrency 1..8, input-order results, per-call timeout/deadline/signal, monotonic `seq` events), now wired into the `HostModel` loop via opt-in `parallelToolCalls`/`toolConcurrency`. | Approval-gated tools never invoke directly (require host `approvalScope`); JS promises cannot be force-cancelled (`abortGraceMs`). | [tool-execution.md](tool-execution.md) |
| **Client / UI SDK** | `/gateway` & `/client`: `renderApprovalCard`, `renderToolCall`, `renderCitations`, `renderArtifact`, `createStreamingChat` (opt-in `Last-Event-ID`), `parseUiSse`/`parseUiNdjson`, `createNextProxyHandler`, `createReactServerUi`, React/Vue bindings. | Structural tests only (no live React/Vue/Next runtime tests); plain-text markdown; best-effort redaction (not DLP); Next proxy does not forward cookies. | [ui-sdk.md](ui-sdk.md) |
| **Plugin & Skill SDK** | `/runtime`: `defineSkill`, `skillFromMarkdown`, `evaluateSkill`, `createSkillRegistry`/`createPluginRegistry` (version/CAS/stable/rollback/0600 JSON), `definePlugin`, compatibility & self-tests. | **Hot reload is not implemented**; permissions are descriptive only; file registry is single-process without cross-process locking. | [plugin-skill-sdk.md](plugin-skill-sdk.md) |
| **Trace observability** | `/runtime`: trace viewer/timeline, `traceAt` state inspection, `compareTraces`/`diffTraces`, host-priced cost attribution, `traceToOtelSpans`. | `traceAt` inspects recorded trace state (not deterministic re-execution); no hosted trace storage. | [trace-observability.md](trace-observability.md) |
| **Edge / serverless handlers** | `/gateway`: `createEdgeHandler`, `createFetchHandler`, `createVercelEdgeHandler`, `createCloudflareWorker`, `createDenoHandler`, `createBunHandler` (`/v1/app\|ask\|chat\|run`, JSON + SSE, Bearer/apiKey/tenant, CORS). | Zero Node-only imports, but structural/offline tests only; subset of routes; no platform adapters (Durable Objects/KV/R2); no SSE event-ID resume. | [edge-serverless.md](edge-serverless.md) |

---

## Governance, Security & Outreach Docs

- [Threat model](threat-model.md) · [Compliance mapping](compliance.md) (self-assessment; no certification) · [External security review plan](security-review.md) (no engagement completed yet)
- [Install size budget](size-budget.md) ([中文](size-budget.zh-CN.md)) · [Migrating from 0.12 to 0.13](migration-0.12-to-0.13.md) · [Template convergence](template-convergence.md)
- [Open-core proposal](open-core.md) ([中文](open-core.zh-CN.md)) · [Design partner program](design-partners.md) · [Design partner outreach kit](design-partner-outreach.md) (0 confirmed partners)
