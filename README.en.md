<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source enterprise AI Agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.8.0"><img src="https://img.shields.io/badge/npm-v0.8.0-0ea5e9?style=flat-square" alt="npm v0.8.0"></a>
  <a href="#three-language-sdk"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/articles/"><img src="https://img.shields.io/badge/Articles-9%20Deep--Dives-f59e0b?style=flat-square" alt="9 Engineering Deep-Dives"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#what-is-dsh-app-sdk">Overview</a> ·
  <a href="#feature-list">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#three-language-sdk">3-Language SDK</a> ·
  <a href="#engineering-deep-dives">Articles</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<a id="what-is-dsh-app-sdk"></a>

## What Is DSH App SDK?

**DSH App SDK** is an open-source **enterprise AI Agent application SDK** built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It unifies model orchestration, knowledge retrieval, persistent conversations, six-domain business connectors, OpenAPI tool & UI generation, React / Vue components, multi-stage approvals, and production observability under one cohesive, strongly typed API.

### Why Choose DSH App SDK?

- **One composable API, multiple delivery paths**: Define `createApp()` once to combine knowledge, conversation history, domain `features` / `preset`s, MCP/Skills/plugins, and approvals—and get in-process calls, Zod-typed `generate()`, real-time `stream()`, an HTTP/SSE handler, and the `dsh-app dev` loopback debugger from the same instance.
- **Connect your existing enterprise stack with minimal glue**: Built-in **HR, Finance, Inventory, Procurement, Sales, and Support** domain templates plus `defineConnector` path/field mapping; generate tools and React / Vue UIs straight from OpenAPI 3.0/3.1; plug into Markdown, PostgreSQL `pgvector`, Dify, RAGFlow, MCP, Agent Skills, and DSH community plugins.
- **Ready-made frontend & interactive UX**: Ships with a zero-runtime-dependency standalone browser client (`@yuhangwu97/dsh-app-client`), React / Vue chat views (`DshChat`), proactive follow-ups & dynamic forms, business cards, reviewer/applicant approval inboxes, resumable tasks (`useDshTask`), and Vercel AI SDK `useChat` (`/vercel`).
- **True polyglot parity & offline testability**: **TypeScript, Go 1.22+, and Python 3.10+** all support both **in-process execution** and the **shared gateway** (pure stdlib, zero external deps in Go & Python). Deterministic `scripted()` models run full end-to-end tests in CI with zero API keys.
- **Production orchestration & engineering reliability**: Includes `workflow()`, `dag()`, multi-agent `createAgentTeam()`, opt-in durable task scheduling with lease recovery, multi-stage human approvals with idempotent receipt reconciliation, plus multi-tenant isolation, host-owned credentials, context/cost budgets, audit trails, and OpenTelemetry / Prometheus observability.

---

<a id="feature-list"></a><a id="core-advantages"></a><a id="core-security-boundary"></a>

## Feature List

| Capability Area | What You Get Out of the Box | Key Entrypoints & Docs |
| --- | --- | --- |
| **1. Composed Apps, Presets & Typed Output** | • **Define once, run anywhere**: Combine knowledge, conversation history, tools, domain `features`, and approvals in `createApp()` for in-process `run()`, `generate()`, `stream()`, and `POST /v1/app` HTTP/SSE<br>• **8 App Presets & Zod output**: Includes the `office` preset; `app.generate()` returns Zod-validated business objects `data` + verified citations<br>• **Loopback debugger & streaming**: `dsh-app dev` inspects every retrieval, tool call, citation, and usage step locally | [`@yuhangwu97/dsh-app-sdk/app`](docs/composed-app.en.md)<br>[Composed apps](docs/composed-app.en.md) · [App presets](docs/app-presets.en.md) · [Local debugger](docs/dev-tools.en.md) |
| **2. Six Enterprise Domains & Connector Mapping** | • **Ready-made business operations (8 reads + 7 approval writes)**: Covers **HR** (profile/leave), **Finance** (budget/expenses), **Inventory** (stock/reserve/transfer), **Procurement** (PO/requisition), **Sales** (orders/returns), and **Support** (tickets/assign)<br>• **Adapt existing HR/ERP/WMS**: `defineConnector` and `dsh-app add business` map real service paths and fields; directory-backed role & employee identity binding<br>• **OpenAPI automation**: `openapi()` and `dsh-app add openapi --ui` generate read-only GET tools, approval-gated POST tools, and typed React / Vue cards & forms | [`@yuhangwu97/dsh-app-sdk/connectors`](docs/connector-mapping.en.md)<br>[Office agent](docs/business.en.md) · [Connector mapping](docs/connector-mapping.en.md) · [Domain templates](docs/business-templates.en.md) · [OpenAPI tools](docs/openapi-tools.en.md) |
| **3. Multi-Stage Approvals, Inbox & Durable Tasks** | • **Tool-level & multi-stage approvals**: Supports single- and two-stage reviews (e.g. warehouse transfer + procurement/finance purchase approval), role verification, and React / Vue reviewer & applicant Inboxes<br>• **Lost-reply receipt reconciliation**: Atomic CAS checkpoints (memory / PostgreSQL) + deterministic `Idempotency-Key` reconcile uncertain writes via `readReceipt` instead of blind retries<br>• **Orchestration & task workers**: `workflow()`, `dag()`, `createAgentTeam()`, opt-in background task scheduling with lease renewal, and `useDshTask` reload recovery | [`@yuhangwu97/dsh-app-sdk/orchestration`](docs/tool-approval.en.md)<br>[Replenishment (2-stage)](docs/replenishment.en.md) · [Approval inbox](docs/inbox.en.md) · [Tool approval](docs/tool-approval.en.md) · [Task workers](docs/app-worker.en.md) |
| **4. Enterprise Knowledge & Persistent Conversations** | • **Multi-source retrieval & RLS**: Inline Markdown index, PostgreSQL `FORCE RLS` + `pgvector` RRF hybrid search (with Han bigrams), Dify / RAGFlow adapters, and resumable incremental sync<br>• **Persistent threads & interactive prompts**: `POST /v1/conversations` with thread listing, reload reattachment, and cancellation; `ctx.ask` proactive follow-ups, dynamic forms, and host-managed file references<br>• **Strict citation verification**: Re-verifies every passage shown to the model before answering; fails closed on revoked access | [`@yuhangwu97/dsh-app-sdk/knowledge`](docs/rag.md)<br>[Source registry](docs/app-presets.en.md) · [Publish a Dify or RAGFlow app](docs/studio-deploy.md#external-knowledge)<br>[Refund end-to-end flow](docs/refund.en.md) · [Postgres](docs/postgres.md) · [Incremental sync](docs/sync.md) |
| **5. Standalone Browser Client, React / Vue & Vercel AI SDK** | • **Zero-dep browser package**: `@yuhangwu97/dsh-app-client` (sharing `/client` & `/vercel` with the SDK) handles Fetch/SSE, `ClientError`, and bearer-token auth (no cookies, redirects, or model keys)<br>• **Drop-in UI components & hooks**: React / Vue chat views (`DshChat` / `useDshChat`), business cards, approval inboxes, `useDshTask`, and `createDshTransport` for Vercel AI SDK `useChat` | [`@yuhangwu97/dsh-app-client`](docs/light-client.en.md)<br>[Standalone client](docs/light-client.en.md) · [React / Vue UI](docs/chat-ui.en.md) · [Task client](docs/task-client.en.md) |
| **6. Polyglot SDKs, Extensions & Production Governance** | • **Pure-stdlib Go & Python**: Go 1.22+ and Python 3.10+ ship both **in-process runtimes** (tools, agents, knowledge, durable workflows, local DSH bridge) and **composed / gateway clients**<br>• **Unified extensions & observability**: `loadExtensions` loads MCP, Agent Skills, DSH plugins, and host tools together; built-in context budgets, evaluation comparisons, load sampling, OIDC, quotas, HMAC audit, and zero-dep OTel / Prometheus `/healthz` `/readyz` `/metrics` | [Go SDK](clients/go/README.md) · [Python SDK](clients/python/README.md)<br>[Extensions](docs/app-extensions.en.md) · [Production budgets & evals](docs/app-production.en.md) · [Observability](docs/observability.md) · [Security](SECURITY.md) |

---

<a id="architecture"></a>

## Architecture Overview

<p align="center"><a href="docs/architecture.md"><img src="docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK — System Architecture Overview across Client SDKs, Trusted Host Runtime, and Enterprise Assets"></a></p>

- **Client Layer (3-Language SDKs & Frontend Components)**: Run directly in-process in TypeScript, Go, or Python—or connect via `@yuhangwu97/dsh-app-client` (React / Vue / Vercel `useChat`), Go, Python, or OpenAPI 3.1 using business session tokens only (zero model keys in callers).
- **Core Layer (Trusted Host Runtime & Multi-Tenant Gateway)**: Owns OIDC/directory identity verification, quotas, budgets, HMAC audit, `createApp` / domain presets / conversations / multi-stage approvals / task workers, and isolates a zero-credential DSH subprocess over an ephemeral `127.0.0.1` proxy.
- **Asset Layer (Enterprise Ecosystem)**: Connects HR / ERP / WMS services (`defineConnector` / `openapi()`), PostgreSQL `FORCE RLS` + `pgvector`, Dify / RAGFlow, DeepSeek / OpenAI-compatible / vLLM / Ollama models, MCP, Agent Skills, and DSH plugins.

> Explore [Architecture & 5 ADRs](docs/architecture.md) for the [Security Boundary diagram](docs/assets/security-boundary.svg), [5-Layer Dependency Graph](docs/assets/layers-architecture.svg), and the CI-enforced `npm run check:layers` gate.

---

<a id="quickstart"></a><a id="10-second-code-showcase"></a>

## Quickstart

Requires **Node.js 24.9+** (checksum-verified archives in [distribution guide](docs/distribution.md); upgrade notes in [CHANGELOG.md](CHANGELOG.md)):

```sh
# 1) Server SDK + local loopback debugger (offline scripted model, zero keys)
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.8.0
npx --no-install dsh-app dev

# 2) Standalone browser client (zero runtime deps for existing gateways)
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0/yuhangwu97-dsh-app-client-0.8.0.tgz
```

### 1. Run a Complete Business Agent in 30 Seconds (Offline, Zero Keys)

```sh
# Intelligent inventory replenishment (warehouse transfer + 2-stage procurement/finance approval + inbox)
npx --package=@yuhangwu97/dsh-app-sdk@0.8.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts && npm start

# 6-domain Office Agent (HR, Finance, Inventory, Procurement, Sales, Support)
npx --package=@yuhangwu97/dsh-app-sdk@0.8.0 dsh-app init office ./travel-agent
cd travel-agent && npm install --ignore-scripts && npm start
```

> Or download ready-to-run ZIPs: [Replenishment ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)) · [Office Agent ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256)). More CLI commands: `dsh-app init web`, `dsh-app init returns`, `dsh-app add business`, `dsh-app add openapi --ui`.

### 2. Code Integration: One `createApp()` Across Server & HTTP (`/app`)

Define `createApp()` once for in-process `app.run()`, Zod-typed `app.generate()`, real-time `app.stream()`, and HTTP/SSE `app.handler` (see [Composed Apps Guide](docs/composed-app.en.md)):

```ts
import { createServer } from 'node:http'
import { createApp, createMemory, z } from '@yuhangwu97/dsh-app-sdk/app'

const app = createApp({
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
const structured = await app.generate({
  session,
  input: 'Can I still return order A41?',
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

> See [React / Vue Chat UI](docs/chat-ui.en.md) and [Approval Inbox](docs/inbox.en.md) for drop-in components, business cards, and reviewer queues.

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

const app = createApp({ tenant: 'shop', authenticate, model, tools, approvals: { name: 'refunds', version: '1', store } })
const proposal = await app.run(session, 'Request a refund for order A41')
if (proposal.status === 'pending_approval') {
  const state = await app.resume(reviewerSession, proposal.runId, { decision: 'approve' })
  if (state.status === 'running') {
    await app.resume(reviewerSession, proposal.runId, { decision: 'reconcile' }) // check receipt only; never replay write
  }
}
```

> See [OpenAPI Tools](docs/openapi-tools.en.md), [Connector Mapping](docs/connector-mapping.en.md), and [Tool Approval](docs/tool-approval.en.md).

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

> Full offline examples: [`clients/go/examples/inprocess/main.go`](clients/go/examples/inprocess/main.go) · [Go composed client](clients/go/examples/composed/main.go) · [Go SDK README](clients/go/README.md)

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

> Full offline examples: [`clients/python/examples/inprocess.py`](clients/python/examples/inprocess.py) · [Python composed client](clients/python/examples/composed.py) · [Python SDK README](clients/python/README.md)

</details>

---

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK & Browser Transports

**TypeScript, Go, and Python** all support both **in-process execution** and the **multi-tenant HTTP/SSE gateway**, alongside the standalone zero-dependency browser package and OpenAPI 3.1 contracts ([compatibility matrix](docs/client-compatibility.md)):

| Stack / Runtime | In-Process Mode (zero gateway / zero ext. deps) | HTTP Gateway / Transport Mode | Docs & Examples |
| --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | `createApp` (composed / presets / `features`) · `defineConnector` · `openapi` · `generate` · `stream` · `loadExtensions` · `dag()` · `durableWorkflow` | `POST /v1/app` · `/v1/conversations` · Multi-tenant `/v1/*` HTTP/SSE · `/healthz` `/readyz` `/metrics` · OTel | [Replenishment](docs/replenishment.en.md) · [Office agent](docs/business.en.md) · [Composed apps](docs/composed-app.en.md) |
| **Browser / React / Vue UI** | N/A (zero model keys in UI) | `@yuhangwu97/dsh-app-client` (`/client` · `/vercel`) · `DshChat` · Business cards · Approval Inbox · `useDshTask` | [Standalone client](docs/light-client.en.md) · [React / Vue UI](docs/chat-ui.en.md) · [Approval Inbox](docs/inbox.en.md) |
| **Go 1.22+** | `NewTool` · `NewAgent` · `AskKnowledge` · `NewDurableWorkflow` · `StartDSHBridge` | Stdlib `Client` · Composed JSON/SSE · `AskQuestion` · `Workflow` / `Parallel` · `AsSyncConflict` | [Go SDK](clients/go/README.md) · [In-process example](clients/go/examples/inprocess/main.go) · [Composed client](clients/go/examples/composed/main.go) |
| **Python 3.10+** | `tool` · `create_agent` · `ask_knowledge` · `durable_workflow` · `DSHBridgeServer` (sync & `asyncio`) | `Client` / `AsyncDshClient` · Composed JSON/SSE · `ask_question` · `AsyncWorkflow` · `SyncConflictError` | [Python SDK](clients/python/README.md) · [In-process example](clients/python/examples/inprocess.py) · [Composed client](clients/python/examples/composed.py) |
| **Other languages (HTTP)** | N/A (gateway wire spec) | [Gateway spec](docs/openapi.json) · [Composed spec](docs/composed.openapi.json) · [Conversations spec](docs/conversations.openapi.json) | [HTTP contract](docs/http.md) · [Client matrix](docs/client-compatibility.md) |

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
| **Polyglot & OTel** | [In-Process & Gateway Parity: TypeScript / Go / Python + OpenAPI 3.1 & Zero-Dep OTel](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/multi-language-observability/) | Pure-stdlib Go/Python in-process runtimes, gateway SSE/409 receipts, PII-free OTel/Prometheus |

---

<a id="optional-companion-apps"></a>

## Optional Companion Apps

The SDK requires zero frontend components. If your team also wants a visual admin console or an editable employee UI, two optional companion apps are included (or download the all-in-one [dsh-workspace.zip](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)):

| Companion App | Role & Best Fit | Launch & Docs |
| --- | --- | --- |
| **Enterprise App Studio (`apps/console`)** | Low-code canvas orchestration, app market, knowledge search, queues, schedules, webhooks, and OIDC/API key admin console | `npm run studio` · [Studio guide](docs/studio.md) · [Docker deployment](docs/studio-deploy.md) |
| **Enterprise Knowledge Workbench (`apps/enterprise-web`)** | Lightweight, customizable React 18 + DSH AppFrame employee search and Q&A starter template | `npx --no-install dsh-app init enterprise my-service` · [Workbench guide](examples/templates/enterprise.md) |

<a id="deep-dive-documentation"></a>

---

[Replenishment](docs/replenishment.en.md) · [Office agent](docs/business.en.md) · [Connector mapping](docs/connector-mapping.en.md) · [Domain templates](docs/business-templates.en.md) · [Approval inbox](docs/inbox.en.md) · [Composed apps](docs/composed-app.en.md) · [Standalone client](docs/light-client.en.md) · [Enterprise guide](docs/enterprise-guide.md) · [Architecture](docs/architecture.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
