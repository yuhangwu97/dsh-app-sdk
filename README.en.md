<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source enterprise AI Agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#four-language-parity">4-Language SDK</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/reference/">API reference</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/plugins/">Plugin directory</a> ·
  <a href="docs/enterprise-guide.md">Enterprise guide</a> ·
  <a href="LICENSE">MIT</a>
</p>

**DSH App SDK** is an open-source enterprise AI Agent SDK on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — embed directly in **TypeScript / Node.js**, or call one [zero-trust multi-tenant gateway](#four-language-parity) from **Go, Python, and Java 17**. Your application keeps control of identity, data access, and final approvals; the bundled [App Studio and Knowledge Workbench](#optional-companion-apps-not-required-for-sdk) are optional companion frontends, never required to use the SDK.

<a id="quickstart"></a>
<a id="10-second-code-showcase"></a>

## 30-Second Code Showcase

Declare a host-authorized business tool with Zod schemas via `tool()`, then run it in `createAgent()` — offline with `scripted()` by default, or live with `DEEPSEEK_API_KEY` (and any OpenAI-compatible model):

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
    ? { apiKey: process.env.DEEPSEEK_API_KEY } // OpenAI-compatible models supported via protocol: 'openai'
    : { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Order A41 has 4 return days left.') },
})

const res = await agent.run('Can I still return order A41?', { tenant: 'shop', user: 'lin' })
console.log(res.text, res.receipts) // Order A41 has 4 return days left. ['lookup_order']
```

### Install the SDK (Node.js 24.9+)

```sh
npm install @yuhangwu97/dsh-app-sdk
```

- **Verified tarball fallback**: For offline or checksum-pinned installs, download the [0.1.0 archive](https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz) ([SHA256SUMS](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS)) or [GitHub Releases](https://github.com/yuhangwu97/dsh-app-sdk/releases) (see [distribution & verification guide](docs/distribution.md)).
- **Modular subpath exports**: Import everything from `@yuhangwu97/dsh-app-sdk`, or import strict layer subpaths `/runtime`, `/gateway`, `/postgres`, `/orchestration`, `/governance`, `/knowledge`, `/connectors`, `/contracts`, `/tooling`, `/testing`, and `/native` ([architecture & layers](docs/architecture.md)).

<a id="four-language-parity"></a>
<a id="choose-your-client"></a>

## First-Class 4-Language SDK (TS / Go / Python / Java 17)

The Node.js host holds model keys and enforces tenant grants. **TypeScript, Go, Python, and Java 17** share full parity across all 6 gateway operations (`run`, `chat`, `team`, `search`, `ask`, `sync`), SSE progress streaming, concurrent workflows, 409 partial sync receipts, and operational probes:

| Stack / Runtime | Client & Async API | SSE Streaming | Concurrent Workflows | 409 Partial Receipts | Probes / Metrics / Tracing | Docs & Examples |
| --- | --- | --- | --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | In-process SDK + multi-tenant HTTP host | Native SSE emitter | `dag()` + `durableWorkflow()` | `reportPartial` | `/healthz` `/readyz` `/metrics` + OTel | [Node.js guide](docs/node-api.md) · [Support starter](examples/templates/support.mjs) |
| **Go 1.22+** | Stdlib `Run/Chat/Team/Search/Ask/Sync` | Callback streaming | `Workflow` + `Parallel` / `ParallelStep` | `ReportPartial` + `AsSyncConflict` | `Healthz/Readyz/Metrics` + `WithRequestID` | [Go SDK](clients/go/README.md) · [Workflow example](clients/go/examples/workflow/main.go) |
| **Python 3.10+** | Sync `Client` + `asyncio` `AsyncDshClient` | Sync/async callbacks | `Workflow` & `AsyncWorkflow` | `report_partial` + `SyncConflictError` | `healthz/readyz/metrics` + `request_id` | [Python SDK](clients/python/README.md) · [Workflow example](clients/python/examples/workflow.py) |
| **Java 17 / Spring Boot** | `DshClient` / `DshGateway` + Spring Boot Starter | `GatewayEvent` SSE listener | `DshWorkflow` (`step/branch/parallel`) | `reportPartial` + `DshException.completed()` | `healthz/readyz/metrics` + `X-Request-Id` | [Java SDK](clients/java/README.md) · [Spring Boot example](clients/java/examples/support) |
| **Other languages (HTTP)** | Full [OpenAPI 3.1](docs/openapi.json) contract | `Accept: text/event-stream` | Host-side durable approval API | `reportPartial: true` | `GET /healthz` `/readyz` `/metrics` | [HTTP contract](docs/http.md) · [Client matrix](docs/client-compatibility.md) |

> Go, Python, and Java workflows run inside the caller process; restart-safe human approvals live on the Node.js host via [durable workflows](docs/durable.md). Knowledge writes (`sync`) are off by default and explicitly gated.

<a id="architecture"></a>

## Architecture

**Zero-Trust Host Security Boundary & 4-Language Gateway** — model keys, DB credentials, and mid-flight TOCTOU authorization stay strictly inside the trusted host while the isolated DSH child disables built-in shell/FS tools by default:

<p align="center">
  <a href="docs/architecture.md"><img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK — Zero-Trust Host Security Boundary, Isolated Child Runtime, and Multi-Language Gateway"></a>
</p>

**Strict 5-Layer Unidirectional Architecture (`119` modules · `580` internal imports · `0` cycles)** — enforced mechanically in CI and exposed as clean subpath exports:

<p align="center">
  <a href="docs/architecture.md"><img src="docs/assets/layers-architecture.svg" width="100%" alt="DSH App SDK — Strict 5-Layer Unidirectional Architecture (119 modules, 580 internal imports, 0 cycles)"></a>
</p>

> See [Architecture & ADRs](docs/architecture.md) for the complete source map and ADR-001 through ADR-005, or verify locally with `npm run check:layers`.

<a id="core-advantages"></a>
<a id="core-security-boundary"></a>

## Core Developer Capabilities

| Capability | What It Solves | Docs & References |
| --- | --- | --- |
| **Host-child credential isolation** | Model keys and business credentials stay on the host; DSH child disables built-in shell/FS tools by default | [Security model](SECURITY.md) · [Architecture](docs/architecture.md) · [Isolated deployment](docs/enterprise.md) |
| **Mid-flight revocation (TOCTOU)** | Re-verifies caller identity, tenant scope, and reader grants before every tool call and retrieval | [Authorized tools](docs/node-api.md) · [Tenant gateway](docs/tenant-gateway.md) · [Organization grants](docs/organization.md) |
| **PostgreSQL `FORCE RLS`** | Enforces row-level tenant isolation in Postgres with incremental sync and batch recovery | [Postgres adapter](docs/postgres.md) · [Incremental sync](docs/sync.md) |
| **Receipt-reconciled durable approvals** | Resumes human approvals across restarts and reconciles uncertain writes after downstream timeouts | [Durable workflows & receipts](docs/durable.md#reconcile-an-uncertain-step) · [Audit journal](docs/audit.md) |
| **Dify / RAGFlow / MCP / Skills / DSH plugins** | Reuse existing RAG backends, MCP servers, Agent Skills, and audited DSH plugins in one agent | [RAG](docs/rag.md) · [MCP](docs/mcp.md) · [Skills](docs/skills.md) · [Plugins](docs/community.md) · [`loadApprovedPlugins`](examples/approved-plugins.mjs) · [Answer validation](docs/answer-validation.md) |
| **OTel / Prometheus / health probes** | Built-in `/healthz`, `/readyz`, `/metrics`, OpenTelemetry, Prometheus, and production check suites | [Observability](docs/observability.md) · [Recorded checks](docs/production-checks.md) · [Production checklist](docs/production.md) |

### Reuse Community DSH Plugins (3-Line CLI)

Review [package source and dependencies](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) first, then run `--trust` in an isolated environment (third-party plugins execute code in-process):

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

### Quick CLI Starters

```sh
npx --no-install dsh-app init support service-desk     # Order tool + host auth (offline: npm start -- A41)
npx --no-install dsh-app init enterprise my-service    # Node.js gateway + editable React workbench
```

Additional templates (`knowledge`, `general`, `approval`) are listed in [starter templates](examples/templates/README.md) · [installation guide](docs/quickstart.md).

## Optional Companion Apps (Not Required for SDK)

The core product is the **developer SDK**. If your team also wants a ready-made visual admin console or an editable employee UI, two optional companion apps are included (independent of embedding the SDK):

| Companion App | Role & Best Fit | Launch & Docs |
| --- | --- | --- |
| **Enterprise App Studio (`apps/console`)** | Admin low-code canvas orchestration, app marketplace, knowledge/vector search, task queues, schedules, webhooks, connectors, and OIDC/API key console | `npm run studio` in workspace (or `npx --no-install dsh-app console --studio`) · [Studio guide](docs/studio.md) · [Docker deployment](docs/studio-deploy.md) |
| **Enterprise Knowledge Workbench (`apps/enterprise-web`)** | Lightweight, customizable React 18 + DSH AppFrame employee search/Q&A starter template (local handbook search by default; opt-in live model & ticket tools) | `npx --no-install dsh-app init enterprise my-service` · [Workbench guide](examples/templates/enterprise.md) |

> **All-in-one workspace download**: [Download `dsh-workspace.zip`](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)) with the editable React frontend, Node.js gateway, and bundled SDK tarball. Run `npm install --ignore-scripts && npm run studio` for the offline Studio demo, or follow the [deployment guide](docs/studio-deploy.md) (`npm run setup && npm run deploy`) for persistent Docker hosting.

<a id="deep-dive-documentation"></a>

[Enterprise guide](docs/enterprise-guide.md) · [Architecture](docs/architecture.md) · [Native DSH client](docs/dsh.md#native-client) · [Build a plugin](docs/plugin-development.md) · [DSH ecosystem patterns](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/ecosystem/) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
