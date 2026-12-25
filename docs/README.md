# Documentation index

A short entry point for the guides added around 0.13.0 (released: tag `v0.13.0` / GitHub Release; core SDK 0.13.0 on npm; five companion packages first npm publication pending; latest UI/tool-execution/plugin-skill/trace/observability/edge batch is post-0.13.0 Unreleased) procurement/approval focus. The full documentation set is linked from the [README](../README.md) and the [site](https://yuhangwu97.github.io/dsh-app-sdk/). The site's curated ordering lives in `site/content.mjs`; this page only gets you to the right guide from a checkout.

## New in 0.13.0: ERP write workflows

| Guide | Read it for |
| --- | --- |
| [Connect your ERP in 30 minutes](erp-integration-30min.md) · [中文](erp-integration-30min.zh-CN.md) | Generate `procurement-feishu`, run the offline demo, connect an ERP, configure approvals, idempotency, receipts and Feishu. |
| [0.13.0 feature notes & Unreleased roadmap](unreleased.md) | Full capability matrix, verification boundaries, and post-0.13.0 (`main` Unreleased) batch summary moved out of the top-level READMEs. |
| [Audit report sample](audit-report-sample.md) | Who approved what, when, and the receipt: real audit/approval/receipt fields, export snippets, retention and PII. |
| [Design partners](design-partners.md) | The three-partner, eight-week program: target profile, onboarding, weekly questions, success criteria and data handling. |
| [Template convergence](template-convergence.md) | The 25 `dsh-app init` names, the primary three (`replenishment`, `procurement-feishu`, `returns`), the `approval` alias, secondary warnings and the no-deletion rule for 0.13.0. |
| [Template guide](../examples/templates/procurement-feishu.md) | The generated project's own setup, env and limits. |
| [Write guardrail kernel](write-guardrail-kernel.md) | The framework-agnostic write-guardrail spec: authorize/approve/execute/reconcile/receipt, failure taxonomy, invariants, adapter seam; extracted as `@yuhangwu97/dsh-app-guardrails` (0.13.0 released; first npm publication pending; see Guardrails package). |
| [MCP approval proxy](mcp-approval-proxy.md) | The runnable offline MVP prototype for MCP write guardrails: conservative read/write classification, approval, receipt CAS, lost-reply reconcile, redacted audit; not a production package. |
| [Write-Safe conformance](write-safe-conformance.md) | Self-check/badge spec for the guardrail contract: 14 invariants, levels (self-check/kernel/MCP/HTTP/adapters), report shape, honest skips, `renderWriteSafeBadge`; self-check label — **not certification/audit/security guarantee**, no central authority, single maintainer. HTTP sidecar/OpenAPI (`@yuhangwu97/dsh-app-guardrails/http`, `guardrails/openapi.json`; no TLS/OAuth/SSE). |
| [Eval and benchmark SDK](eval.md) | `defineEval`/`runEval`/`compareEval`/`formatEvalReport`; expectations/judge/thresholds/baseline; offline, host-injected judge/baseline, no built-in model/network; CLI `dsh-app eval`; limitations. |
| [A2A and MCP server modes](a2a-mcp-server.md) | A2A server (Agent Card, JSON-RPC `message/send`/`message/stream`/`tasks/get`/`tasks/cancel`) + MCP server (initialize/ping/tools/list/tools/call; HTTP + optional stdio; approval never bypassed); structural protocol shapes, not full spec/real-client tested. |
| [OpenAI-compatible endpoints and recoverable SSE](openai-compatible.md) | `/v1/chat/completions` non-stream/SSE+`[DONE]`, function tools loop, usage, auth/tenant; `/v1/responses` minimal; recoverable SSE (Last-Event-ID replay, TTL/maxEvents, in-memory); subset, not OpenAI SDK tested. |
| [Context engineering](context-engineering.md) | `createContextPipeline`/`applyContext`/`wrapHostModel`/`createPromptCache`/`createWorkingMemory`/`truncateWithMarker`/`estimateTokens`; tool-output clipping, untrusted evidence, working memory, prompt cache; heuristic token estimates; host models only. |
| [Agent, prompt and workflow definitions + registry](definitions.md) | `definePrompt`/`renderPrompt`/`renderPromptMessages`; `defineAgent`/`createAgentFromDefinition`; `defineWorkflow`/`workflowDescriptor`; `createDefinitionRegistry`/`createAgentRegistry`/`createPromptRegistry`/`resolveAgent`; version+CAS/canary/rollback/multi-tenant; YAML/JSON loaders; 11 tests; limitations. |
| [Memory depth](memory-depth.md) | Postgres memory store (`createPostgresCapabilityMemoryStore`/schema); semantic/hybrid memory (`createSemanticMemoryStore` injectable embed/rerank); depth/compression TTL/prune/ACL/compress; DSH plugin tools require intrinsic approval by default (read-only opt-in via dshPlugins); 10 tests. |
| [Connectors breadth](connectors-breadth.md) | GraphQL→tools (narrow profile; mutations host approval); inbound webhooks (HMAC/dedupe/no auto model call); OAuth refresh (single-flight/401 retry); pagination/idempotencyKey; contract tests/sandbox structural; 10 tests. |
| [Knowledge depth](knowledge-depth.md) | HTML/email adapters (regex not full parser); PDF/audio host-injected extractPdf/transcribe; host rerank; versioned/expiry; bounded agentic RAG; 10 tests. |
| [Durable sagas](saga.md) | `createSaga`/`defineSaga`: reverse compensation, host-driven timers/signals, event log (no args/secrets), idempotent retry, reconcile, tenant; durable checkpoint; no daemon/exactly-once/distributed locks; 13 tests. |
| [Parallel and streaming tool execution](tool-execution.md) | `executeTools`/`runTools`/`streamTools`/`executeToolStream`: bounded concurrency, input-order results, per-call errors, timeout/deadline/signal, progress/result events, approval scope (never direct invoke for approval-gated tools); standalone not wired into HostModel/DSH loops; JS abort grace limit; 12 tests. |
| [Client/UI SDK](ui-sdk.md) | Cards (`renderApprovalCard`/`renderToolCall`/`renderCitations`/`renderArtifact`/`summarizeToolInput`), `createStreamingChat` (deltas/tool events/cancel/opt-in `Last-Event-ID`), `parseUiSse`/`parseUiNdjson`, `createNextProxyHandler`/`createReactServerUi`, React/Vue bindings; no real framework runtimes; plain-text markdown; best-effort redaction; 10 tests. |
| [Plugin and Skill SDK](plugin-skill-sdk.md) | `defineSkill`/`renderSkill`/`skillFromMarkdown`/`evaluateSkill`/`runSkillEval`; `createSkillRegistry`/`createPluginRegistry` (version/CAS/rollback/0600); `definePlugin`/`pluginDescriptor`/compatibility/self-tests; **hot reload NOT implemented**; permissions descriptive; 10 tests. |
| [Trace observability](trace-observability.md) | Trace viewer/timeline, `traceAt` time travel (not re-execution), compare/diff, cost attribution (host pricing/cache tokens/fail-closed), `traceToOtelSpans`; trace fields safe/no args; 12 tests. |
| [Edge/serverless handlers](edge-serverless.md) | `createEdgeHandler` etc. Request→Response; `/v1/app|ask|chat|run` subset; JSON+SSE; Bearer/apiKey/tenant/CORS; no Node-only imports; no platform adapters/Durable Objects/KV/R2; subset only; 11 tests. |
| [Tool/model middleware](middleware.md) | `wrapTool`/`wrapModel` pipelines: retry/cache/redact/timeout/metrics/validate/mock (tools) and fallback/routing/retryModel/cacheModel/repairJson/metricsModel/timeoutModel (host models); safe write defaults; limitations; 13 tests. |
| [Guardrails package](guardrails-package.md) | `@yuhangwu97/dsh-app-guardrails` (0.13.0, **first npm publication pending**): independent kernel + MCP proxy; Vercel AI SDK + LangGraph real verified offline, Mastra/Dify structural only; 21 documented tests (17+4) plus new P0 modules in the tree (inbox, HTTP sidecar, audit export/SIEM, reconcile worker, conformance, recipes, `argsHash`; `test/guardrails-p0-ops.test.mjs` 8 tests; package README/docs may lag); `ai`/`@langchain/langgraph` devDependencies only; no DSH/core dependency; P0 productization: MCP HTTP hardening, approval inbox, Postgres receipts, reconcile worker, audit export/SIEM (structural), policy engine, agent-on-behalf-of identity, same-key-different-args, 11 contract-skeleton write recipes + offline mock ERP sandbox; 70 tests; package not published/not production-hardened. |
| [Install size budget](size-budget.md) · [中文](size-budget.zh-CN.md) | Adopted budgets: core-only ≤30 MiB (29.4 MiB/30 packages), DSH mode ≤750 MiB (748.5 MiB/670 packages); `<15 MiB` not adopted (cut analysis); `node scripts/core-size.mjs` gate. |

## Licensing and partner outreach

| Guide | Read it for |
| --- | --- |
| [Open-core and license boundary](open-core.md) · [中文](open-core.zh-CN.md) | Decision proposal: what stays MIT, what could be paid/hosted/enterprise, pricing anchors, gates, risks and the future-code checklist. Not legal advice; no license change in 0.13.0. |
| [Design partner outreach kit](design-partner-outreach.md) | 0 partners now: target profiles, channels, email templates, 30-minute call script, onboarding checklist, metrics and consent. Program details in [Design partners](design-partners.md). |

## Security, compliance and migration

| Guide | Read it for |
| --- | --- |
| [Threat model](threat-model.md) | Assets, trust boundaries, threats/controls, known gaps (MCP annotations untrusted; Dify/Mastra structural; no WORM/PDF/Helm/K8s/Terraform/SCIM/KMS; single maintainer; no certification), test mapping and reporting. Not a certification or legal advice. |
| [External security review plan](security-review.md) | Proposed external review/pen-test scope, exclusions, evidence/artifacts, reviewer checklist, timeline/budget placeholders and coordinated disclosure. **No external review has been completed.** |
| [Compliance mapping](compliance.md) | Self-assessment mapping to SOC 2, ISO 27001 and GDPR control areas, PII/KMS/data-residency/DPA notes and current gaps. **No certification; not legal advice.** |
| [Migrating from 0.12 to 0.13](migration-0.12-to-0.13.md) | 0.12.0 → 0.13.0 released guidance (companions first-publish pending): DSH runtime split/package install, scripted HostModel, idempotency keys, template aliases, size budgets, breaking/deprecation, checklist and rollback. 0.13.0 is released (tag `v0.13.0`); core SDK is on npm; five companion packages are first-publish pending. |

## Core guides these pages build on

- [Quickstart](quickstart.md) · [Agent guide](agent-guide.md) · [Composed apps](composed-app.md) · [Tool approval](tool-approval.md)
- [Inbox](inbox.md) · [Audit journal](audit.md) · [PostgreSQL](postgres.md) · [PostgreSQL HA](postgres-ha.zh-CN.md)
- [Business templates](business-templates.md) · [Connector mapping](connector-mapping.md) · [Employee identity](office-identity.md)
- [Console](console.md) · [Replenishment](replenishment.md) · [Refund](refund.md)
- [Example templates](../examples/templates/README.md) · [Examples index](../examples/README.md)

## Verification

- `node scripts/check-docs-versions.mjs` checks the DSH/Node version statements that CI enforces.
- `npm run build --prefix site` and `npm run check --prefix site` build and check the public documentation site; new pages are linked into the site's curated navigation by the docs owner.
- For a quick local link check of these guides, verify relative paths and headings; the site check is authoritative for pages that are published there.
