<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source enterprise AI Agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.1.0"><img src="https://img.shields.io/badge/npm-v0.1.0-0ea5e9?style=flat-square" alt="npm v0.1.0"></a>
  <a href="#three-language-sdk"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#three-language-sdk">3-Language SDK</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/reference/">API Reference</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/plugins/">Plugins</a> ·
  <a href="docs/enterprise-guide.md">Enterprise Guide</a>
</p>

**DSH App SDK** is an open-source enterprise AI Agent SDK built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): run **in-process** or through one zero-trust multi-tenant HTTP/SSE gateway across **TypeScript / Node.js, Go, and Python**. Your application retains full control of identity, data access, model keys, and human approvals; the bundled [App Studio and Knowledge Workbench](#optional-companion-apps) are optional frontends and never required to use the SDK.

<a id="architecture"></a>

## Architecture Overview

<p align="center"><a href="docs/architecture.md"><img src="docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK — System Architecture Overview across Client SDKs, Trusted Host Runtime, and Enterprise Assets"></a></p>

- **Client Layer (3-Language SDKs & Optional UIs)**: Run directly in-process in TypeScript, Go, or Python—or call `/v1/*` HTTP/SSE from Go, Python, TypeScript, or OpenAPI 3.1 with business session tokens only (zero model keys in callers).
- **Core Layer (Trusted Host Runtime & Multi-Tenant Gateway)**: Owns OIDC/TOCTOU enforcement, quotas, HMAC audit, `createAgent` / DAG / durable approvals, and isolates a zero-credential DSH subprocess over an ephemeral `127.0.0.1` proxy (built-in shell/FS disabled by default).
- **Asset Layer (Enterprise Ecosystem)**: Connects PostgreSQL `FORCE RLS` + `pgvector`, Dify / RAGFlow, DeepSeek / OpenAI-compatible / vLLM / Ollama models, plus MCP v1/v2, Agent Skills, DSH plugins, and read-only enterprise connectors.

> Explore [Architecture & 5 ADRs](docs/architecture.md) for the deep-dive [Security Boundary diagram](docs/assets/security-boundary.svg), [5-Layer Dependency Graph](docs/assets/layers-architecture.svg), and the CI-enforced `npm run check:layers` gate.

<a id="quickstart"></a><a id="10-second-code-showcase"></a>

## Quickstart

Install the core SDK (Node.js 24.9+; checksum-pinned offline tarballs in [distribution guide](docs/distribution.md), modular layer subpaths in [architecture](docs/architecture.md)):

```sh
npm install @yuhangwu97/dsh-app-sdk
```

Declare a host-authorized business tool with Zod schemas via `tool()` and run it inside `createAgent()` — offline with `scripted()` by default, or live by setting `DEEPSEEK_API_KEY` (and any OpenAI-compatible model):

```ts
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookupOrder = tool({
  name: 'lookup_order',
  description: 'Check remaining return days for the signed-in customer order',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ days: z.int().nonnegative() }),
  authorize: (who, { id }) => who.tenant === 'shop' && who.user === 'lin' && id === 'A41',
  execute: ({ id }) => ({ days: id === 'A41' ? 4 : 0 }),
})

const agent = createAgent({
  tools: [lookupOrder],
  requiredTools: ['lookup_order'],
  model: process.env.DEEPSEEK_API_KEY
    ? { apiKey: process.env.DEEPSEEK_API_KEY }
    : { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Order A41 has 4 return days left.') },
})

const res = await agent.run('Can I still return order A41?', { tenant: 'shop', user: 'lin' })
console.log(res.text, res.receipts) // Order A41 has 4 return days left. ['lookup_order']
```

**3-Line CLI Starters & Community Plugins** (review [package source & dependencies](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) before running `--trust` in an isolated environment; more starters in [quickstart guide](docs/quickstart.md)):

```sh
npx --no-install dsh-app init support service-desk                                # Scaffold offline support agent
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust              # Install an audited DSH plugin
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK (In-Process & Gateway)

**TypeScript, Go, and Python** all support two first-class operating modes ([compatibility matrix](docs/client-compatibility.md)):

- **In-Process Mode (zero Node.js, pure stdlib in Go & Python):** Run host-authorized business tools, native tool-calling agents, tenant/ACL knowledge with TOCTOU citation reloads, durable approval workflows with receipt reconciliation, and an optional ephemeral loopback DSH subprocess bridge (`StartDSHBridge` in Go; `DSHBridgeServer` in Python) directly inside your service.
- **HTTP Gateway Mode:** Centralize model keys, DB pools, and tenant grants inside one Node.js host across all 6 gateway operations (`run`, `chat`, `team`, `search`, `ask`, `sync`), SSE progress streaming, concurrent workflows, 409 partial sync receipts, and health/metrics probes.

| Stack / Runtime | In-Process Mode (zero gateway / zero ext. deps) | HTTP Gateway Mode | Docs & Examples |
| --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | `tool` · `createAgent` · `askKnowledge` · `dag()` · `durableWorkflow` · loopback DSH bridge | Multi-tenant HTTP/SSE host · 6 ops · `/healthz` `/readyz` `/metrics` · OTel | [Node.js guide](docs/node-api.md) · [Support starter](examples/templates/support.mjs) |
| **Go 1.22+** | `NewTool` · `NewAgent` · `AskKnowledge` · `NewDurableWorkflow` · `StartDSHBridge` | Stdlib `Client` · 6 ops · `Workflow` / `Parallel` · SSE · `AsSyncConflict` | [Go SDK](clients/go/README.md) · [In-process example](clients/go/examples/inprocess/main.go) · [Gateway example](clients/go/examples/workflow/main.go) |
| **Python 3.10+** | `tool` · `create_agent` · `ask_knowledge` · `durable_workflow` · `DSHBridgeServer` (sync & `asyncio`) | Sync `Client` / `asyncio` `AsyncDshClient` · 6 ops · `AsyncWorkflow` · `SyncConflictError` | [Python SDK](clients/python/README.md) · [In-process example](clients/python/examples/inprocess.py) · [Gateway example](clients/python/examples/workflow.py) |
| **Other languages (HTTP)** | N/A (gateway wire spec) | [OpenAPI 3.1](docs/openapi.json) REST / SSE · `reportPartial` · `/healthz` `/readyz` `/metrics` | [HTTP contract](docs/http.md) · [Client matrix](docs/client-compatibility.md) |

> In-process mode gives all three languages native CAS durable approval workflows with `reconcileOnError` receipt reconciliation; in shared gateway mode, cross-service PostgreSQL checkpoints and model credentials stay on the Node.js host, and knowledge writes (`sync`) are off by default until explicitly authorized.

<a id="core-advantages"></a><a id="core-security-boundary"></a>

## Key Capabilities

- **Zero-Trust Subprocess Isolation**: Upstream LLM keys, DB pools, and sessions stay inside the trusted host; the isolated DSH child disables built-in shell/FS tools by default ([Security model](SECURITY.md) · [Isolated deployment](docs/enterprise.md)).
- **Mid-Flight TOCTOU Re-Authorization**: Re-verifies caller identity, tenant grants, and reader scopes before every model call, tool invocation, and citation reload ([Tenant gateway](docs/tenant-gateway.md) · [Organization grants](docs/organization.md)).
- **PostgreSQL `FORCE RLS`**: Database-enforced row-level tenant isolation with purpose-split unprivileged logins (`read` / `ingest` / `workflow`), incremental sync, and batch recovery ([Postgres adapter](docs/postgres.md) · [Incremental sync](docs/sync.md)).
- **Receipt-Reconciled Durable Approvals**: Atomic CAS checkpoints resume across restarts and reconcile uncertain downstream writes against authoritative receipts — never blind retries ([Durable workflows](docs/durable.md#reconcile-an-uncertain-step) · [Audit journal](docs/audit.md)).
- **Ecosystem Reuse & Production Observability**: First-class [RAG](docs/rag.md) (Dify / RAGFlow), [MCP](docs/mcp.md), [Agent Skills](docs/skills.md), [DSH plugins](docs/community.md) ([`loadApprovedPlugins`](examples/approved-plugins.mjs)), plus `/healthz`, `/readyz`, `/metrics`, OpenTelemetry, and [production check suites](docs/production.md) ([Observability](docs/observability.md)).

<a id="optional-companion-apps"></a>

## Optional Companion Apps

The SDK requires zero frontend components. If your team also wants a visual admin console or an editable employee UI, two optional companion apps are included (or download the all-in-one [dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)):

| Companion App | Role & Best Fit | Launch & Docs |
| --- | --- | --- |
| **Enterprise App Studio (`apps/console`)** | Low-code canvas orchestration, app market, knowledge search, queues, schedules, webhooks, and OIDC/API key admin console | `npm run studio` · [Studio guide](docs/studio.md) · [Docker deployment](docs/studio-deploy.md) |
| **Enterprise Knowledge Workbench (`apps/enterprise-web`)** | Lightweight, customizable React 18 + DSH AppFrame employee search and Q&A starter template | `npx --no-install dsh-app init enterprise my-service` · [Workbench guide](examples/templates/enterprise.md) |

<a id="deep-dive-documentation"></a>

---

[Enterprise guide](docs/enterprise-guide.md) · [Architecture](docs/architecture.md) · [Native DSH client](docs/dsh.md#native-client) · [Build a plugin](docs/plugin-development.md) · [DSH ecosystem patterns](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/ecosystem/) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
