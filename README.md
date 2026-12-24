<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>Enterprise AI agent application SDK on DeepSeek Harness + a thin DSH capability consumption and governance layer.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0"><img src="https://img.shields.io/badge/npm-v0.12.0-0ea5e9?style=flat-square" alt="npm v0.12.0"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/">Website</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md">Capabilities</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md">Docs</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/llms.txt">llms.txt</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">Changelog</a>
</p>

## Positioning

**Build agents and enterprise apps like a normal SDK; bring DSH ecosystem capabilities in safely.** DSH App SDK is an enterprise AI agent application SDK on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). On its own it is a complete application SDK — `createAgent`/`createApp`, multi-tenant gateway, knowledge and memory, approvals and durable workflows, connectors, clients and observability. On top of that it carries a **thin DSH capability consumption and governance layer** (`@yuhangwu97/dsh-app-sdk/capabilities`): native read-only web + outbound notifications, tool-capable DSH plugin adoption, official DSH presets, connector catalogs and reviewed MCP presets — all under one policy, approval, quota, audit, observability and Studio control plane.

## What it is / what it is not

- **It is** an enterprise agent **application** SDK (agents, composed apps, gateway, knowledge, approvals, workflows, Studio, clients) with a thin layer that lets apps consume DSH ecosystem capabilities without reimplementing them.
- **It is not** a DSH UI clone, a plugin marketplace or a DSH runtime replacement. DSH provides the harness/runtime; the SDK stays the enterprise app + governance side.
- **It is not** a reimplementation of official DSH capabilities: official presets (`todo`, `time-context`, `tool-jobs`, `timeline`, …) are verified and pinned; official connectors and P3 MCP presets are listed and installed through DSH tooling.
- The core stays lean: **18 root runtime exports**, host/no-DSH mode works (native `web`/`notify` included), and DSH plugin code runs only in the DSH child worker — never in the host.

## Capability map

| Domain | What is included | Entry points / docs |
| --- | --- | --- |
| Agent runtime | `createAgent`, host-authorized `tool()`/`z`, `agent.run`/`stream`/`generate`, system instructions, host and DeepSeek/OpenAI-compatible models | [`agent-api.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-api.md) · [`node-api.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md) |
| Composed apps & workflows | `await createApp(...)` (`DshApp`), HTTP/SSE handler, app presets, conversations, `workflow()` / `workflow({ durable })`, DAGs, agent teams, approval checkpoints | [`composed-app.en.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [`durable-workflow.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/workflow.md) |
| Knowledge & memory | Markdown/Office ingestion, chunking, citation-checked `askKnowledge`, PostgreSQL RLS + pgvector hybrid retrieval, Dify/RAGFlow sync, conversation memory | [`knowledge-api.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.md) · [`rag.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md) |
| Business connectors | HR/finance/inventory/procurement/sales/support operations, `defineConnector`, OpenAPI tool + UI generation, Feishu/Gitea/PostgreSQL-view connectors | [`connectors.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connectors.md) · [`openapi.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openapi.md) |
| Approvals & reliability | Conditional tool approval (`approval.required`, deterministic keys, `reconcile`), multi-stage review checkpoints, durable runs, receipts, `DshError` (26 codes), recovery/rollback | [`tool-approval.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md) · [`durable.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) |
| Multi-tenant gateway & governance | `createTenantGateway` + `createHttpHandler`, OIDC/SSO, inbox/tasks, audit journal, budgets/ledger, quotas, usage/OTel/Prometheus, PostgreSQL HA/Patroni | [`http.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [`tenant-gateway.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tenant-gateway.md) · [`architecture.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) |
| **DSH capability layer** | `/capabilities`: native read-only `web` + outbound `notify` + opt-in P3 `memory`; tool-capable DSH plugin adoption via a warm DSH worker (deterministic aliases for collisions) + local install registry/rollback (`plugins rollback`/`registry`/`history`); policy `dsh.capabilities.json` (allow/deny/approval); approval-gated write tools (`reviewer`/`reconcile`/`summary`); file/memory/PostgreSQL policy store + shared PostgreSQL quotas + best-effort audit; Studio policy editor/audit/notifications; official presets (4 manifest-verified + 11 docs-only); connector catalog + `connectors list`/`install`; P3 reviewed MCP presets (3 isolated verified/17 unverified, docs-only) | [`capabilities.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) · [`enterprise-capability-design.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-capability-design.md) · [`capability-packs-plan.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capability-packs-plan.md) |
| Studio | Enterprise console (connector design, model gateway/ledgers, queues/schedules/webhooks, budget, evaluations), employee workbench, enterprise/production verifiers, **Capabilities** admin page (policy editor, capability audit, notifications) | [`studio-package.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [`studio.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio.md) |
| Clients & interfaces | TypeScript/Node.js, Go 1.22+, Python 3.10+ in-process and HTTP/SSE clients, zero-dependency browser client (`@yuhangwu97/dsh-app-client`) with React/Vue/Vercel adapters, OpenAPI | [`client-compatibility.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md) · [Go](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md) · [Python](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md) |
| CLI & templates | `dsh-app` (`doctor`, `add`, `plugins`, `capabilities`, `connectors`, `migrate`, `test`, `dev`, `console`, `verify`, `init`) + 15 project templates | [`dsh.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dsh.md) · [templates](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/README.md) |
| Testing & engineering | `scripted`, cassette record/replay (`cassetteModel`/`recordModel`/`replayModel`), `expectToolCall`, `dsh-app test`, plugin-kit `test`/`report`/`badge`/`matrix`, 5-layer guard and release checks | [`testing.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) · [`plugin-kit.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [`architecture.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) |
| Docs & site | Documentation site (zh/en), 9 deep-dive articles, interactive tours/playground, `llms.txt`, `AGENTS.md`-style agent guide, migrated 0.12→1.0 guide | [Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [`agent-guide.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) · [`migration-0.12-to-1.0.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md) |

## DSH capability layer

`@yuhangwu97/dsh-app-sdk/capabilities` is the thin layer between enterprise apps and the DSH ecosystem:

- **Native packs:** read-only `web` (`web_search`/`web_fetch`; keyless DuckDuckGo + configurable providers; SSRF/allow-deny/redirect/content-type/output bounds) and outbound `notify` (HMAC-signed webhook + Feishu; no model tools). Host/no-DSH mode works.
- **Plugin adoption:** reuse `dsh-app plugins install` pins/trust; only tool-capable DSH plugins are adopted; no plugin tool is exposed until a tenant/app allowlist entry; plugin code runs only in a warm per-tenant DSH worker (first call ≈1.1–1.3 s, warm ≈37–43 ms); colliding tools get deterministic host aliases (`<prefix>_<original>`, `_2` suffix; native web keeps names); invalid names/unsupported schemas still fail closed.
- **Policy & write approval:** `dsh.capabilities.json` allow/deny plus global `approval` classification; runtime `approval.reviewer`/`reconcile`/`summary`; `createApp` approval flow (suspend → reviewer approve/reject → execute once/reconcile). Native read-only tools cannot be approval-classified; non-native approval tools without a reviewer stay blocked.
- **Enterprise controls:** file/memory/PostgreSQL policy store (CAS, refresh TTL, fail closed), shared PostgreSQL quota limiter (fixed 60 s window + concurrency leases across nodes; per-node in-memory fallback), best-effort capability audit events (`invoke`/`deny`/`error`/`quota`), and Studio admin-only **Capabilities** page (policy editor, capability audit view, notification tests/history, provider/tool inventory).
- **Ecosystem catalog:** official presets (`examples/dsh-plugins.json`: 4 manifest-verified + 11 docs-only; `tool-present` docs-only because its probe is host-path dependent; promotion investigated — no candidate qualifies), connectors (`examples/dsh-connectors.json`: 7 DSH profile-level bundles; `dsh-app connectors list`/`install`), and P3 reviewed MCP presets (`examples/mcp-presets.json`: 20 unverified docs-only presets, not verification).
- **CLI:** `dsh-app capabilities list|tools|call|enable|disable`, `dsh-app connectors list [term] [--json]`, `dsh-app connectors install <id|package> [--profile web] [--dry-run] [--trust]` (fixed `dsh plugin --profile web add` command; only `--trust` executes).

## Current maturity & boundaries

**Strengths:** approval-gated writes with receipts and deterministic keys; durable workflows and recovery/rollback; multi-tenant gateway with audit/ledger/quotas and PostgreSQL HA; a genuinely thin DSH ecosystem adoption layer (plugins, connectors, presets) with deterministic aliases and enterprise policy/quota/audit; offline testing and cassette replay; Studio console + capability governance. Current tree: **200 source files / 937 internal imports / 0 layer violations**, **485 pack files** (~841 KiB packed), 723 tests passing.

**Limits & remaining work:** P3 implemented: the **opt-in native memory pack** (`memory_remember`/`memory_search`/`memory_recall`/`memory_forget`; runtime `memory?` default disabled; writes intrinsic approval-gated, reads default-enabled; tenant+user ACL; in-memory/file stores, 4 MiB/0600/atomic; no Postgres store yet; untrusted data/no silent capture/no memory text in audit), **local plugin install registry + rollback** (`plugins rollback`/`registry`/`history`; `.dsh-plugins/registry.v1.json` + snapshots; single-level `previous` consumed; no remote registry/auto-upgrades/tarball integrity/GC), and **P3 preset isolated install verification** (3 verified — `modlens`/`dsh-genui`/`next-ai-drawio` — 7 failed, 3 skipped, 4 dry-run, 1 not-found, 2 not-applicable; 17 unverified; all docs-only, no automatic install/app-runtime adoption). **Remaining:** P3 preset deeper install/review (desktop/OS/client), optional sibling-package split (evaluated and deferred — keep the core `./capabilities` subpath), plus existing limits: write approval is a global host classification with no built-in idempotency key/downstream transaction and default `reconcile: null`; Studio policy editor writes only the local file policy (raw JSON; audit covers only `capabilityNotify`/`capabilityPolicy`); `dsh-app connectors install` needs a local DSH CLI; no DSH UI/shell/fs/desktop/vision; official preset promotion closed (4 manifest-verified + 11 docs-only); no DSH UI/shell/fs/desktop/vision is implemented. **npm:** core `@yuhangwu97/dsh-app-sdk@0.12.0` is published; Studio, plugin-kit and the browser client ship via GitHub Release archives pending first npm publication; `main` carries Unreleased changes (see [CHANGELOG](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md)).

## Create an agent in five lines

`createAgent` is the Layer 1 API: host-owned instructions and tools, one model, no gateway.

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
const lookup = tool({ name: 'lookup_order', description: 'Get order status', input: z.object({ id: z.string() }), output: z.object({ status: z.string() }), authorize: (who, { id }) => who.tenant === 'local' && id === 'A41', execute: async () => ({ status: 'shipped' }) })
const agent = createAgent({ instructions: 'Answer using order data only.', tools: [lookup], requiredTools: ['lookup_order'], model: 'deepseek' })
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

`run()` uses the local principal `{ tenant: 'local', user: 'local' }`; in a service pass the verified session as the second argument (`agent.run(input, who)`) and check it in `authorize`. The core SDK supports **Node.js 22+**; `scripted`/DeepSeek models and DSH plugins (pinned DSH `0.3.0-rc.4`) need **Node.js `^24.22.3 || >=26.13.1`** and `DEEPSEEK_API_KEY` on the server. Upgrading from `0.11.0` or `0.12.0`? Run `dsh-app migrate`; see the [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md) and [Node.js guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md).

## Install

The core SDK `@yuhangwu97/dsh-app-sdk@0.12.0` is available on npm. Studio, plugin-kit and the browser client are temporarily distributed as versioned [GitHub Release archives](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) while their first npm publication is pending. Release archives retain the same npm package names, versions and import paths; see the [distribution guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md) for SHA-256 checks and offline install.

| Package (all `0.12.0`) | What it is |
| --- | --- |
| `@yuhangwu97/dsh-app-sdk` (core, this package) | Agents, tools, composed apps, knowledge, approvals, gateway APIs, plugins, capabilities layer, pilots and the `dsh-app` CLI |
| `@yuhangwu97/dsh-app-studio` | Console, tenant/publishing services, connector design, model gateway/ledgers, queues/schedules/webhooks, enterprise/production verifiers and the employee workbench; needed by `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` and `init enterprise` |
| `@yuhangwu97/dsh-app-plugin-kit` | `dsh-plugin` CLI for plugin authors and CI: `test`, `report`, `badge`, `matrix` |
| `@yuhangwu97/dsh-app-client` | Zero-dependency Fetch/SSE browser client with React, Vue and Vercel AI SDK adapters |

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

`dsh-app doctor --json` reports `nodeMinimum` (`>=22`), `dshNodeMinimum` (`^24.22.3 || >=26.13.1`) and DSH availability. The core tarball ships `dist`, `examples/templates`, five example manifests (`examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/dsh-connectors.json`, `examples/mcp-presets.json`), `examples/course.mjs`, `skills/dsh-app-sdk/SKILL.md`, `README.md`, `LICENSE` and `llms.txt`; docs, apps and other examples live in this [repository](https://github.com/yuhangwu97/dsh-app-sdk) and on the [documentation site](https://yuhangwu97.github.io/dsh-app-sdk/en/). Details: [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [Distribution](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md).

Run a full app offline (templates ship a demo and scripted model; no key or database):

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase
```

`enterprise` needs Studio installed; see [templates](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/README.md) and [examples](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md).

## Links

- **Start building:** [Quickstart](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/quickstart.md) · [Capabilities layer](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) · [Agent guide for coding agents](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) · [DSH plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dsh.md) · [Plugin development](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-development.md) · [HTTP gateway](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md)
- **Operations:** [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Production checks](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/production.md) · [Security policy](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md)
- **Project:** [Full overview (long-form)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [MIT License](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)

[Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [中文 README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [Deep-dive articles](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)
