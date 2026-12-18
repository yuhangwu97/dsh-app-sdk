<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source enterprise AI Agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk"><img src="https://img.shields.io/badge/npm-v0.2.0-0ea5e9?style=flat-square" alt="npm v0.2.0"></a>
  <a href="#three-language-sdk"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/articles/"><img src="https://img.shields.io/badge/Articles-9%20Deep--Dives-f59e0b?style=flat-square" alt="9 Engineering Deep-Dives"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/app.md">Single-operation apps</a> ·
  <a href="docs/reference.md#typescript-application-methods">Application methods</a> ·
  <a href="#three-language-sdk">3-Language SDK</a> ·
  <a href="#engineering-deep-dives">Articles</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/reference/">API Reference</a>
</p>

**DSH App SDK** is an open-source enterprise AI Agent SDK built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): run **in-process** or through one zero-trust multi-tenant HTTP/SSE gateway across **TypeScript / Node.js, Go, and Python**, with a single-entrypoint `/app` facade for business servers plus zero-dependency `/client` and `/vercel` (`useChat`) browser transports. Your application retains full control of identity, data access, model keys, and human approvals; the bundled [App Studio and Knowledge Workbench](#optional-companion-apps) are optional frontends and never required to use the SDK.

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

### 1. Business Services: One Scoped Entrypoint (`/app`)

Pass your existing session authenticator, server model, and permission-aware knowledge source to `createApp()` across four scoped modes (`run`, `lookup`, `ask`, `chat`). Define once to call in-process or mount `app.handler` on its sole `/v1/*` route (all other routes return `404`; see [App Guide](docs/app.md)):

```ts
import { createServer } from 'node:http'
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = createApp({ mode: 'ask', tenant, authenticate, model, knowledge })

// Call directly in-process
const { text, citations } = await app.run(session, 'When does the return window close?')

// Or expose POST /v1/ask over HTTP/SSE (sharing concurrency, quota, and audit)
createServer(app.handler).listen(8787, '127.0.0.1')
```

<details>
<summary><strong>Browser Fetch/SSE (<code>/client</code>) &amp; Vercel AI SDK <code>useChat</code> (<code>/vercel</code>)</strong></summary>

Zero React or `ai` runtime dependencies; sends only a business bearer token (no cookies, no redirects) and streams verified progress `status` plus the final checked `result`:

```ts
// Native Fetch/SSE client (4 MiB limit · 90s read timeout · typed ClientError)
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const handbook = createClient({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
for await (const event of handbook.stream(question, { signal })) {
  if (event.type === 'status') showProgress()
  else showAnswer(event.result.text, event.result.citations)
}
```

```tsx
// Vercel AI SDK useChat transport (structurally compatible with ai@7.1.14 ChatTransport<UIMessage>)
import { useChat } from '@ai-sdk/react'
import { createDshTransport } from '@yuhangwu97/dsh-app-sdk/vercel'

const transport = createDshTransport({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
export const useHandbook = () => useChat({ transport })
```

> Try the offline browser demo immediately: `node examples/templates/web.mjs` · [Browser &amp; UI transport docs](docs/app.md#browser-and-ui-transport)

</details>

<details>
<summary><strong>Lower-Level Custom Tools: <code>tool()</code> + <code>createAgent()</code> (TypeScript offline)</strong></summary>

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

</details>

<details>
<summary><strong>Go 1.22+ In-Process (pure stdlib, zero external deps / zero Node.js)</strong></summary>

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

> Full offline example (`MarkdownKnowledge`, `AskKnowledge`, `NewDurableWorkflow`): [`clients/go/examples/inprocess/main.go`](clients/go/examples/inprocess/main.go) · [Go SDK README](clients/go/README.md)

</details>

<details>
<summary><strong>Python 3.10+ In-Process (pure stdlib, zero external deps, sync & <code>asyncio</code>)</strong></summary>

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

> Full offline example (`markdown_knowledge`, `ask_knowledge`, `durable_workflow`): [`clients/python/examples/inprocess.py`](clients/python/examples/inprocess.py) · [Python SDK README](clients/python/README.md)

</details>

### Compose an application on main

Omit `mode` to combine retrieval, conversation memory and tools. Existing explicit modes keep their original routes and responses.

```ts
import { createApp, z } from '@yuhangwu97/dsh-app-sdk/app'

const assistant = createApp({ tenant, authenticate, model, knowledge, memory, tools })
const { data, citations } = await assistant.generate({
  session, thread, input: 'Can I return order A41?',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})
```

Follow the [composition guide](docs/composed-app.en.md) or run [the offline example](examples/composed.mjs) after building from source. Use `--structured` for typed output or `--browser` for the [HTTP/SSE contract](docs/composed.openapi.json). Create a browser client with `mode: 'app'`. [OpenAPI tools](docs/openapi-tools.en.md) require an allowlist and field projection. Writes additionally require [approval and receipt recovery](docs/tool-approval.en.md). [Live text previews](docs/runtime-events.en.md) are opt-in for public plain text only.

### 2. CLI Starters & Community Plugins

Every starter runs offline without API keys (review [package source & dependencies](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) before running `--trust` in an isolated environment; more starters in [quickstart guide](docs/quickstart.md)):

```sh
npx --no-install dsh-app init web my-web                                          # Cited browser Q&A (/app + /client)
npx --no-install dsh-app init returns my-returns                                  # Human approval + lost-reply receipt reconciliation
npx --no-install dsh-app init support service-desk                                # Scoped order lookup starter
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust              # Install an audited DSH plugin
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK (In-Process & Gateway)

**TypeScript, Go, and Python** all support two first-class operating modes alongside zero-dependency `/client` and `/vercel` browser transports ([compatibility matrix](docs/client-compatibility.md)):

- **In-Process Mode (zero Node.js, pure stdlib in Go & Python):** Run host-authorized business tools, native tool-calling agents (with completion-reason guardrails), tenant/ACL knowledge with TOCTOU citation reloads, durable approval workflows with receipt reconciliation, and an optional ephemeral loopback DSH subprocess bridge (`StartDSHBridge` in Go; `DSHBridgeServer` in Python) directly inside your service.
- **HTTP Gateway Mode:** Centralize model keys, DB pools, and tenant grants inside one Node.js host (`createApp` or multi-tenant `createHttpHandler`) across all 6 gateway operations (`run`, `chat`, `team`, `search`, `ask`, `sync`), SSE progress streaming, concurrent workflows, 409 partial sync receipts, and health/metrics probes.

| Stack / Runtime | In-Process Mode (zero gateway / zero ext. deps) | HTTP Gateway / Transport Mode | Docs & Examples |
| --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | `createApp` (`/app`) · `tool` · `createAgent` · `askKnowledge` · `dag()` · `durableWorkflow` · loopback DSH bridge | Scoped `app.handler` · Multi-tenant HTTP/SSE host · 6 ops · `/healthz` `/readyz` `/metrics` · OTel | [App guide](docs/app.md) · [Node.js guide](docs/node-api.md) · [Approval reconciliation](examples/templates/returns.mjs) |
| **Browser / React UI** | N/A (zero model keys in UI) | `/client` (`createClient` Fetch/SSE) · `/vercel` (`createDshTransport` for `useChat`) | [Browser & Vercel docs](docs/app.md#browser-and-ui-transport) · [Offline web demo](examples/templates/web.html) |
| **Go 1.22+** | `NewTool` · `NewAgent` · `AskKnowledge` · `NewDurableWorkflow` · `StartDSHBridge` | Stdlib `Client` · `AskQuestion` · 6 ops · `Workflow` / `Parallel` · SSE · `AsSyncConflict` | [Go SDK](clients/go/README.md) · [In-process example](clients/go/examples/inprocess/main.go) · [Single-question ask](clients/go/examples/ask/main.go) |
| **Python 3.10+** | `tool` · `create_agent` · `ask_knowledge` · `durable_workflow` · `DSHBridgeServer` (sync & `asyncio`) | `Client` / `AsyncDshClient` · `ask_question` · 6 ops · `AsyncWorkflow` · `SyncConflictError` | [Python SDK](clients/python/README.md) · [In-process example](clients/python/examples/inprocess.py) · [Single-question ask](clients/python/examples/ask.py) |
| **Other languages (HTTP)** | N/A (gateway wire spec) | [OpenAPI 3.1](docs/openapi.json) REST / SSE · `reportPartial` · `/healthz` `/readyz` `/metrics` | [HTTP contract](docs/http.md) · [Client matrix](docs/client-compatibility.md) |

> In-process mode gives all three languages native CAS durable approval workflows with `reconcileOnError` receipt reconciliation; in shared gateway mode, cross-service PostgreSQL checkpoints and model credentials stay on the Node.js host, and knowledge writes (`sync`) are off by default until explicitly authorized.

<a id="core-advantages"></a><a id="core-security-boundary"></a>

## Key Capabilities

- **Zero-Trust Subprocess Isolation**: Upstream LLM keys, DB pools, and sessions stay inside the trusted host; the isolated DSH child disables built-in shell/FS tools by default ([Security model](SECURITY.md) · [Isolated deployment](docs/enterprise.md)).
- **Mid-Flight TOCTOU Re-Authorization**: Re-verifies caller identity, tenant grants, and reader scopes before every model call, tool invocation, and citation reload ([Tenant gateway](docs/tenant-gateway.md) · [Organization grants](docs/organization.md)).
- **PostgreSQL `FORCE RLS`**: Database-enforced row-level tenant isolation with purpose-split unprivileged logins (`read` / `ingest` / `workflow`), incremental sync, and batch recovery ([Postgres adapter](docs/postgres.md) · [Incremental sync](docs/sync.md)).
- **Receipt-Reconciled Durable Approvals**: Atomic CAS checkpoints resume across restarts and reconcile uncertain downstream writes against authoritative receipts — never blind retries ([Durable workflows](docs/durable.md#reconcile-an-uncertain-step) · [Audit journal](docs/audit.md)).
- **Ecosystem Reuse & Production Observability**: First-class [RAG](docs/rag.md) (Dify / RAGFlow), [MCP](docs/mcp.md), [Agent Skills](docs/skills.md), [DSH plugins](docs/community.md) ([`loadApprovedPlugins`](examples/approved-plugins.mjs)), plus `/healthz`, `/readyz`, `/metrics`, OpenTelemetry, and [production check suites](docs/production.md) ([Observability](docs/observability.md)).

<a id="engineering-deep-dives"></a>

## Engineering Deep-Dives

**9 code-backed bilingual engineering articles** are live on the docs site ([browse all 9 articles →](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)):

| Area | Featured Article | Key Topics |
| --- | --- | --- |
| **Runtime Security** | [Zero-Trust Agent Runtime: Host-Child Loopback Bridge & Tool Inventory Enforcement](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/zero-trust-runtime/) | Isolated temp dirs, dual-UUID loopback bridge, `checkToolInventory`, bounded schemas |
| **Access Control** | [Defending Against Mid-Flight Revocation (TOCTOU): From OAuth Introspection to Citation Reload](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/toctou-revocation/) | Uncached RFC 7662 introspection, multi-point `checkSession`/`checkAccess`, citation reload |
| **Storage & Isolation** | [PostgreSQL FORCE RLS & Hybrid Retrieval: Database-Enforced Multi-Tenant Isolation](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/postgres-rls/) | `FORCE RLS` split roles, Han bigrams, `pgvector` RRF hybrid search & scaling limits |
| **Durability** | [Never Blindly Retry Side Effects: Durable Approvals & Downstream Receipt Reconciliation](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/durable-receipts/) | SHA-256 plan digests, CAS claims, deterministic idempotency keys, `reconcileOnError` |
| **Architecture** | [Taming a 100+ File TypeScript SDK: 5-Layer Architecture & Zero-Dep CI Gate](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/five-layer-architecture/) | Five patterns that broke a 9-file runtime cycle, `check:layers` 119 files / 0 violations |
| **Polyglot & OTel** | [In-Process & Gateway Parity: TypeScript / Go / Python + OpenAPI 3.1 & Zero-Dep OTel](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/multi-language-observability/) | Pure-stdlib Go/Python in-process runtimes, gateway SSE/409 receipts, PII-free OTel/Prometheus |

<a id="optional-companion-apps"></a>

## Optional Companion Apps

The SDK requires zero frontend components. If your team also wants a visual admin console or an editable employee UI, two optional companion apps are included (or download the all-in-one [dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)):

| Companion App | Role & Best Fit | Launch & Docs |
| --- | --- | --- |
| **Enterprise App Studio (`apps/console`)** | Low-code canvas orchestration, app market, knowledge search, queues, schedules, webhooks, and OIDC/API key admin console | `npm run studio` · [Studio guide](docs/studio.md) · [Docker deployment](docs/studio-deploy.md) |
| **Enterprise Knowledge Workbench (`apps/enterprise-web`)** | Lightweight, customizable React 18 + DSH AppFrame employee search and Q&A starter template | `npx --no-install dsh-app init enterprise my-service` · [Workbench guide](examples/templates/enterprise.md) |

<a id="deep-dive-documentation"></a>

---

[App guide](docs/app.md) · [Enterprise guide](docs/enterprise-guide.md) · [Architecture](docs/architecture.md) · [Native DSH client](docs/dsh.md#native-client) · [Build a plugin](docs/plugin-development.md) · [DSH ecosystem patterns](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/ecosystem/) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
