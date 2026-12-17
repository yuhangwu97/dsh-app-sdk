<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK — Zero-Trust Enterprise AI Agent Runtime &amp; Multi-Language Gateway">
</p>

<h2 align="center">Connect AI Agents to Enterprise Systems Safely: Credential Isolation, Mid-Flight Revocation, Safe Writes — One Gateway for TS, Go, Python &amp; Java</h2>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml"><img src="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml/badge.svg" alt="CI SDK Tests"></a>
  <a href="docs/architecture.md"><img src="https://img.shields.io/badge/Architecture-5_Layers_%C2%B7_0_Cycles-10b981?style=flat-square" alt="5-Layer Architecture · 0 Cycles"></a>
  <a href=".github/workflows/sdk.yml"><img src="https://img.shields.io/badge/Tests-415_Passing-0ea5e9?style=flat-square" alt="415 Tests Passing"></a>
  <a href="docs/client-compatibility.md"><img src="https://img.shields.io/badge/SDKs-TS_%C2%B7_Go_%C2%B7_Python_%C2%B7_Java_17-0f766e?style=flat-square" alt="TypeScript · Go · Python · Java 17"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11"><img src="https://img.shields.io/badge/Preview-v0.1.0--dev.11-f59e0b?style=flat-square" alt="Preview v0.1.0-dev.11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.md"><strong>中文</strong></a> ·
  <a href="#10-second-code-showcase">10-Second Code</a> ·
  <a href="#four-language-parity">Four-Language SDKs</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/">Online Preview ↗</a>
</p>

---

An enterprise AI agent runtime and multi-tenant gateway built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Plug into your existing Dify, RAGFlow, PostgreSQL, MCP servers, Agent Skills, and business APIs without rewriting your stack.

## Core Advantages

- **Zero-Trust Isolation**: Model API keys and data permissions never leave the host process. The isolated child process disables shell and filesystem built-ins, and re-verifies access before every model call, tool invocation, and citation reload — aborting immediately on mid-flight revocation (TOCTOU).
- **Production Reliability**: Database-enforced PostgreSQL `FORCE RLS` tenant isolation, receipt-reconciled durable approval writes (never blindly retrying uncertain mutations), plus built-in OpenTelemetry, Prometheus, and `/healthz`, `/readyz`, `/metrics` probes.
- **First-Class Four-Language Parity**: Embed directly in TypeScript / Node.js, or call the same gateway from Go, Python (sync + `asyncio`), and Java 17 (Spring Boot Starter) — all with 6 gateway operations, SSE progress streaming, parallel workflows, HTTP 409 partial sync receipts, and operational probes.

## 10-Second Code Showcase

Define host-side authorized tools with strict Zod input/output stripping (private DB fields never reach the model runtime) and switch seamlessly between live DeepSeek / OpenAI-compatible models and offline scripted checks:

```ts
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookupOrder = tool({
  name: 'lookup_order',
  description: 'Look up days since delivery for the current customer order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ daysSinceDelivery: z.number().int().nonnegative() }),
  authorize: (p, { id }) => p.tenant === 'shop' && isOrderOwner(p.user, id),
  execute: ({ id }) => findOrder(id), // Zod strips undeclared private fields before DSH sees them
})

const agent = createAgent({
  tools: [lookupOrder],
  requiredTools: ['lookup_order'],
  model: process.env.DEEPSEEK_API_KEY
    ? { apiKey: process.env.DEEPSEEK_API_KEY } // or { protocol: 'openai', baseURL, name }
    : { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Order A41 has 4 days left.') },
})
const result = await agent.run('Can I still return order A41?', { tenant: 'shop', user: 'lin' })
```

## Four-Language Parity

Every language SDK shares the same multi-tenant gateway and host security boundary (see the full [Client Compatibility Matrix](docs/client-compatibility.md)):

| Language / Runtime | All 6 Gateway Ops | SSE Progress | Parallel Workflows | 409 Partial Sync Receipts | Health / Metrics / `X-Request-Id` | Docs & Examples |
| --- | --- | --- | --- | --- | --- | --- |
| **TypeScript** (Node 24.9+) | In-process + HTTP host | Native emitter | `dag()` + `durableWorkflow()` | `reportPartial` | `/healthz` `/readyz` `/metrics` + OTel | [Node.js SDK](docs/node-api.md) · [Templates](examples/templates/README.md) |
| **Go** (1.22+) | `Run/Chat/Team/Search/Ask/Sync` | Callback stream | `Workflow` + `Parallel` / `ParallelStep` | `ReportPartial` + `AsSyncConflict` | `Healthz/Readyz/Metrics` + `WithRequestID` | [Go SDK](clients/go/README.md) · [Example](clients/go/examples/workflow/main.go) |
| **Python** (3.10+) | Sync `Client` + `AsyncDshClient` | Sync/async callback | `Workflow` & `AsyncWorkflow` (`parallel`) | `report_partial` + `SyncConflictError` | `healthz/readyz/metrics` + `request_id` | [Python SDK](clients/python/README.md) · [Example](clients/python/examples/workflow.py) |
| **Java 17** (Spring Boot) | `DshClient` / `DshGateway` + Starter | `GatewayEvent` stream | `DshWorkflow` (`step/branch/parallel`) | `reportPartial` + `DshException.completed()` | `healthz/readyz/metrics` + `X-Request-Id` | [Java SDK](clients/java/README.md) · [Example](clients/java/examples/support) |
| **Any HTTP** | [OpenAPI 3.1](docs/openapi.json) | `text/event-stream` | Server durable approvals | `reportPartial: true` | `GET /healthz` `/readyz` `/metrics` | [HTTP Contract](docs/http.md) · [Observability](docs/observability.md) |

## Core Security Boundary

<p align="center">
  <img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK Zero-Trust Host Security Boundary, Isolated Child Runtime, and Multi-Language Gateway">
</p>

External TypeScript, Go, Python, and Java services forward only user sessions — never model keys. The Node.js host enforces identity verification, tenant grants, knowledge filters, budgets, and audit logs; DeepSeek Harness runs in an isolated child process reaching only host-allowlisted tools over per-run loopback proxies. See [5-Layer Architecture & ADRs](docs/architecture.md) · [Security Policy & Threat Model](SECURITY.md).

## Quickstart

Run the offline parallel support DAG and interactive enterprise console locally with zero API keys (**Node.js 24.9+**):

```sh
git clone --branch v0.1.0-dev.11 --depth 1 https://github.com/yuhangwu97/dsh-app-sdk.git && cd dsh-app-sdk
npm ci --ignore-scripts && npm run demo:support
node dist/cli.js console --demo
```

> Installing into an existing project? Grab the [GitHub preview v0.1.0-dev.11 tarball](docs/distribution.md) (npm publication pending), or try the [4-language workflow exporter](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/workflow/) and [private deployment pilot](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/deploy/) online.

## Deep-Dive Documentation

| Area | Links |
| --- | --- |
| **SDKs & Protocol** | [Client Compatibility](docs/client-compatibility.md) · [Node.js API](docs/node-api.md) · [HTTP Contract](docs/http.md) · [OpenAPI 3.1](docs/openapi.json) |
| **Architecture & Security** | [5-Layer Architecture & ADRs](docs/architecture.md) · [Security & Threat Model](SECURITY.md) · [PostgreSQL RLS](docs/postgres.md) |
| **Ops & Verification** | [Observability & Probes](docs/observability.md) · [Six Production Checks](docs/production.md) · [Enterprise Console](docs/console.md) |
| **Integrations & Plugins** | [Dify / RAGFlow](docs/rag.md) · [MCP Tools](docs/mcp.md) · [Agent Skills](docs/skills.md) · [Community Plugins (15,522 index)](docs/community.md) |
| **Templates & Guides** | [Quickstart](docs/quickstart.md) · [4 App Templates](examples/templates/README.md) · [Enterprise Guide](docs/enterprise-guide.md) |
| **Community & Releases** | [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Live Site & Previews ↗](https://yuhangwu97.github.io/dsh-app-sdk/en/) |

> **Honest verification boundaries**: Automated checks cover the 5-layer gate (97 modules, 0 cycles), 415 unit/integration tests, tarball smoke tests, PostgreSQL `FORCE RLS` isolation, mid-flight OAuth revocation, and two-container isolation. Real enterprise SSO, live Dify/RAGFlow servers, and the paid official DeepSeek API require opt-in validation in your target environment (see [Production Checks](docs/production-checks.md) · [Live Evaluation](docs/live-evaluation.md)).

---

<p align="center">
  <a href="LICENSE">MIT License</a> ·
  <a href="README.md">中文首页</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11">Preview v0.1.0-dev.11</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/issues">Report an Issue</a>
</p>
