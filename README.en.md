<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source enterprise AI Agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.7.0"><img src="https://img.shields.io/badge/npm-v0.7.0-0ea5e9?style=flat-square" alt="npm v0.7.0"></a>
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
  <a href="#engineering-deep-dives">Articles</a>
</p>

<a id="what-is-dsh-app-sdk"></a>

## What Is DSH App SDK?

**DSH App SDK** is an open-source **enterprise AI Agent application SDK** built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It brings model execution, knowledge retrieval, conversation memory, business API tools, workflow orchestration, browser streaming, and production observability together under one cohesive, strongly typed API.

### v0.8.0 development preview · Inventory replenishment

Available from [main](https://github.com/yuhangwu97/dsh-app-sdk/tree/main). The stable release is still v0.7.0. Run these commands from the repository root with Node.js 24.9+. The `restock-agent` directory must not exist yet.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start
npm start -- purchase
npm start -- chat
```

[Download the runnable ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)

`npm start` demonstrates a transfer approved by a warehouse reviewer. With `npm start -- purchase`, other warehouses cannot cover the shortage. The agent checks the quote and budget, then requests approval from procurement and finance before submitting the purchase request. Both demos use synthetic data and reviewers and never call live enterprise services.

[Replenishment and recovery](docs/replenishment.en.md) · [Map connectors](docs/connector-mapping.en.md) · [Generate six domain agents](docs/business-templates.en.md) · [Bind identity and permissions](docs/office-identity.en.md) · [Approval inbox](docs/inbox.en.md)

### [v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0) · One agent across six business domains

“Check my leave balance, budget and stock for a trip, then reserve two adapters.” The agent queries three systems and requests a warehouse review. Approval reduces stock from 12 to 10 and returns receipt `RES-001`. Rejection leaves all 12 available.

Generate a new project with Node.js 24.9+. The local gateway and scripted model need no API key.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.7.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
```

You can also [download the office agent ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) ([SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256)), open the extracted `dsh-office` directory and run the last two commands. The ZIP tracks the website. Use the commands above to pin v0.7.0.

| Domain | Queries | Actions requiring a separate reviewer |
| --- | --- | --- |
| HR | Employee details, leave balance | Request leave |
| Finance | Available budget, expense report | Submit expenses |
| Inventory | Available stock | Reserve or transfer stock |
| Procurement | Purchase order | Request a purchase |
| Sales | Sales order | Request a return |
| Support | Ticket status | Assign a ticket |

**Agent toolkit** · v0.7.0 adds the `office` preset and `business` configuration. Select from 8 queries and 7 writes in one `createApp` call. Your host supplies identity, access and review policies for a shared gateway or individual HR, ERP and warehouse services. Reuse existing [knowledge and memory](docs/app-presets.en.md), [extensions and MCP](docs/app-extensions.en.md), [background tasks](docs/app-worker.en.md), [React / Vue chat](docs/chat-ui.en.md) and the [local debugger](docs/dev-tools.en.md) as needed.

[Office agent guide](docs/business.en.md) · [App entry](examples/templates/office.mjs) · [Department approvals](examples/business/office.mjs) · [After-sales desk](examples/business/fulfillment.mjs)

### [v0.6.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.6.0) · Complete an order refund in chat

The assistant asks for an order, displays a generated card and collects a reason. A manager reviews the request. The customer can reload and see the receipt in the original turn, even after reconciling a lost response.

[Walkthrough](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/refund/) · [Server](examples/refund/server.mjs) · [React UI](examples/refund/page.mjs) · [HTTP contract](docs/conversations.openapi.json)

From the [v0.7.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) on Node.js 24.9+, run `npm ci --ignore-scripts`, `npm run build:core` and `node examples/refund/server.mjs`. Open the [local example](http://127.0.0.1:4321/). The scripted model and simulated orders need no API key.

| Addition | Entry points |
| --- | --- |
| One preset for extensions, storage, tasks and conversations | [createApp](docs/refund.en.md#createapp), `app.handler`, `app.close()` |
| Interactive questions, forms and attachment references | `ctx.ask`, `conversations.prepare`, [uploadFile](docs/chat-ui.en.md) |
| Recent threads and recovery after reload | [client.conversations](docs/refund.en.md#clientconversations), `DshChat` with `persist` |
| Manager review and original receipts | [review](docs/tool-approval.en.md), [tasks.readResult](docs/task-client.en.md) |
| React and Vue cards, tables and confirmation forms | [dsh-app add openapi --ui](docs/openapi-tools.en.md) |

Restart with `node examples/refund/server.mjs --lost-reply` to simulate a response lost after the refund is recorded. For A41, select 核对原单 as manager. The original customer message now shows receipt `RET-A41-1`.

### Install v0.7.0

Install the [full SDK](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.7.0) on the server. Frontends that connect to an existing gateway only need the [standalone client](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0). Existing `@yuhangwu97/dsh-app-sdk/client` imports still work.

```sh
# Node.js 24.9+ server
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.7.0
```

```sh
# Separate frontend project
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.7.0/yuhangwu97-dsh-app-client-0.7.0.tgz
```

| Goal | Starting point |
| --- | --- |
| Connect a frontend to a gateway | [Standalone client](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/light-client/) with zero runtime dependencies and shared `/client` and `/vercel` entry points |
| Answer from a policy directory | [Eight presets](docs/app-presets.en.md) with Markdown, selected Skills and optional memory |
| Connect an order API | [OpenAPI wizard](docs/openapi-tools.en.md) for read-only tools, field projections and type declarations. Add `--ui` to generate components |
| Restore a task after reload | [Task client](docs/task-client.en.md) with `useDshTask` for React and Vue |
| Render a tool result | [Business cards](docs/chat-ui.en.md#business-cards) with host-authorized fields and local components |

Run these offline examples from the root of the [v0.7.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) with Node.js 24.9+.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/presets/orders.mjs
node dist/cli.js add openapi examples/openapi-wizard/orders.json --list
node examples/task-ui/server.mjs
```

### Upgrading from v0.6.0

The `office` preset and `business` option are opt-in. Existing synchronous `createApp` calls and HTTP v1 requests still work. Use `await` only when supplying a `preset`. The [v0.5.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.5.0) task and business card APIs remain available. [Go stays at v0.4.0 and Python installs from v0.7.0 source](docs/distribution.md#other-clients).

To restore a conversation after reload, configure `conversations` on the preset and pass a stable `thread` with `persist` enabled to `DshChat`. Supply `conversations.authorize` to recheck access to protected resources. The example uses memory. Recovery across process restarts requires shared persistent storage.

Reuse Skills, installed plugins and MCP tools with [`loadExtensions`](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/app-extensions/). Add [React or Vue chat](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/chat-ui/) and inspect a turn in the [local debugger](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/dev-tools/). Set [context limits and compare evaluations](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/app-production/) before enabling [background scheduling](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/app-worker/).

The scheduler is opt-in. For a first run without model keys, follow the [quickstart](#quickstart).

### Why Choose DSH App SDK?

- **One composable API, multiple delivery paths**: Define `createApp()` once to combine knowledge, memory, tools, Skills, and plugins—and get in-process calls, Zod-typed `app.generate()` structured output, real-time `app.stream()` events, and a ready-to-mount HTTP/SSE handler from the same instance.
- **Connect your existing stack with minimal glue**: Generate business tools directly from OpenAPI 3.0/3.1 specs; query inline Markdown, PostgreSQL `pgvector` hybrid search, or existing Dify / RAGFlow bases; reuse **MCP**, **Agent Skills**, **DSH plugins**, and any DeepSeek / OpenAI-compatible / vLLM / Ollama model; plug into browsers with zero-dep `/client` or Vercel AI SDK `useChat` (`/vercel`).
- **Multiple languages and offline development**: **TypeScript, Go 1.22+, and Python 3.10+** all support both **in-process execution** and the **shared HTTP/SSE gateway** (pure stdlib, zero external deps in Go & Python). A deterministic `scripted()` engine lets you run full end-to-end tests in CI with zero API keys.
- **Production orchestration & engineering reliability**: Ships with `workflow()`, parallel/branching `dag()`, multi-agent `createAgentTeam()`, resumable human approvals with receipt reconciliation, plus multi-tenant isolation, host-owned credentials, quotas, cost tracking, audit trails, and OpenTelemetry / Prometheus observability.
- **SDK-first, zero UI lock-in**: Zero frontend dependencies to embed in any backend service; the bundled App Studio and Knowledge Workbench are purely optional companions.

---

<a id="feature-list"></a><a id="core-advantages"></a><a id="core-security-boundary"></a>

## Feature List

| Capability Area | What You Get Out of the Box | Key Entrypoints & Docs |
| --- | --- | --- |
| **1. Composed Apps & Typed Structured Output** | • **Define once, call in-process or over HTTP/SSE**: Combine knowledge, conversation memory, business tools, Skills/plugins, and approvals in one `createApp()` instance (`app.run()` directly or `createServer(app.handler)` on `POST /v1/app`)<br>• **Zod-validated structured output**: `app.generate()` returns strongly typed `data` plus verified citations; rejects invalid output cleanly without replaying tools<br>• **Typed event streaming**: `app.stream()` / `streamText` emit `knowledge.search`, `tool.start`, `tool.result`, `text.delta`, `citation`, `approval.required`, and `run.finish`; holds text until checks pass by default (opt-in `publicText: true` for public generation)<br>• **Single-operation modes**: Explicit `mode: 'run' \| 'lookup' \| 'ask' \| 'chat'` remains supported, returning `404` on all other paths | [`@yuhangwu97/dsh-app-sdk/app`](docs/composed-app.en.md)<br>[Composed apps](docs/composed-app.en.md) · [Scoped modes](docs/app.md) · [Streaming](docs/runtime-events.en.md) |
| **2. Business Tools & OpenAPI Generator** | • **Host-authorized tools**: `tool()` enforces bounded Zod input/output schemas, host `authorize()`, and 64 KB output caps<br>• **OpenAPI 3.0/3.1 tool generation**: `openapi()` turns local OpenAPI specs into read-only `GET` tools and approval-gated `POST` write tools with field allowlists, host-injected short-lived headers, and redirect blocking | [`@yuhangwu97/dsh-app-sdk/connectors`](docs/openapi-tools.en.md)<br>[OpenAPI tools](docs/openapi-tools.en.md) · [Connectors](docs/connectors.md) |
| **3. Tool-Level Approvals & Receipt Reconciliation** | • **Human-in-the-loop tool gates**: Tools with `approval` + `readReceipt` (or `openapi({ writes })`) interrupt generation and return a `runId`; another authorized user in the same tenant calls `app.resume()` with `approve`, `reject`, or `reconcile`<br>• **Durable crash-safe recovery**: Atomic CAS checkpoints (in-memory or PostgreSQL) + deterministic `Idempotency-Key` reconcile lost replies against `readReceipt` instead of blind retries<br>• **Orchestration primitives**: `workflow()`, parallel/branching `dag()`, multi-agent `createAgentTeam()`, and `durableWorkflow()` | [`@yuhangwu97/dsh-app-sdk/orchestration`](docs/tool-approval.en.md)<br>[Tool approval](docs/tool-approval.en.md) · [Durable workflows](docs/durable.md) |
| **4. Enterprise Knowledge & Multi-Tenant Isolation** | • **Database-enforced isolation**: PostgreSQL `FORCE RLS` with purpose-split `read` / `ingest` / `workflow` logins, Han bigram + `pgvector` RRF hybrid search, and resumable incremental sync<br>• **Drop-in or external RAG**: Inline Markdown memory index plus native Dify and RAGFlow adapters<br>• **Strict citation verification**: Re-validates every passage shown to the model (even uncited ones) before returning; fails closed with `INSUFFICIENT_EVIDENCE` when access is revoked | [`@yuhangwu97/dsh-app-sdk/knowledge`](docs/rag.md)<br>[Postgres adapter](docs/postgres.md) · [Incremental sync](docs/sync.md) |
| **5. Zero-Trust Security, Governance & Observability** | • **Host-child isolation**: Real LLM keys and DB pools never cross the ephemeral `127.0.0.1` loopback proxy into the DSH subprocess<br>• **Enterprise governance**: Uncached RFC 7662 OIDC introspection, tenant quotas & concurrency caps, department/app/user budgets, and HMAC-chained audit journals<br>• **Zero-dep observability**: Built-in `/healthz`, `/readyz`, `/metrics`, OpenTelemetry trace export, Prometheus collector, and 6-point production acceptance checks | [`@yuhangwu97/dsh-app-sdk/governance`](docs/observability.md)<br>[Security model](SECURITY.md) · [Observability](docs/observability.md) · [Audit journal](docs/audit.md) |
| **6. Polyglot SDKs, Browser Transport & Ecosystem** | • **Browser & Vercel AI SDK**: Zero-dependency `/client` (`createClient` Fetch/SSE + `ClientError`) and `/vercel` (`createDshTransport` compatible with `ai@7` `useChat`, zero React/`ai` deps)<br>• **Pure-stdlib Go & Python**: Both Go 1.22+ and Python 3.10+ ship **in-process execution** (with completion-reason guardrails & local DSH loopback bridge) AND **gateway clients** with zero external deps<br>• **Ecosystem reuse**: First-class MCP, Agent Skills, DSH plugins (isolated `--trust` installs + batch compatibility verification), and DeepSeek / OpenAI-compatible / vLLM / Ollama models | [`/client` · `/vercel`](docs/app.md#browser-and-ui-transport) · [Go](clients/go/README.md) · [Python](clients/python/README.md)<br>[MCP](docs/mcp.md) · [Skills](docs/skills.md) · [DSH plugins](docs/community.md) |

---

<a id="architecture"></a>

## Architecture Overview

<p align="center"><a href="docs/architecture.md"><img src="docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK — System Architecture Overview across Client SDKs, Trusted Host Runtime, and Enterprise Assets"></a></p>

- **Client Layer (3-Language SDKs & Browser Transports)**: Run directly in-process in TypeScript, Go, or Python—or call `/v1/*` HTTP/SSE from `/client`, `/vercel`, Go, Python, or OpenAPI 3.1 with business session tokens only (zero model keys in callers).
- **Core Layer (Trusted Host Runtime & Multi-Tenant Gateway)**: Owns OIDC/TOCTOU enforcement, quotas, budgets, HMAC audit, `createApp` / tool approvals / DAG orchestration, and isolates a zero-credential DSH subprocess over an ephemeral `127.0.0.1` proxy.
- **Asset Layer (Enterprise Ecosystem)**: Connects PostgreSQL `FORCE RLS` + `pgvector`, Dify / RAGFlow, DeepSeek / OpenAI-compatible / vLLM / Ollama models, OpenAPI services, MCP, Agent Skills, and DSH plugins.

> Explore [Architecture & 5 ADRs](docs/architecture.md) for the [Security Boundary diagram](docs/assets/security-boundary.svg), [5-Layer Dependency Graph](docs/assets/layers-architecture.svg), and the CI-enforced `npm run check:layers` gate.

---

<a id="quickstart"></a><a id="10-second-code-showcase"></a>

## Quickstart

Requires **Node.js 24.9+** (offline tarballs & SHA-256 in [distribution guide](docs/distribution.md), modular subpaths in [architecture](docs/architecture.md)):

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.7.0
npx --no-install dsh-app dev
```

Open the printed loopback URL, run the built-in order demo and inspect the retrieval, tool call and citations. The demo uses a scripted model. Press Ctrl+C to stop. The integration sketch below assumes your own authentication, session, model and order tool.

### 1. Composed App: Knowledge + Memory + Tools + Typed Output (`/app`)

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
console.log(structured.data.daysLeft, structured.citations)

// 3) Mount the exact same instance over HTTP/SSE (POST /v1/app only)
createServer(app.handler).listen(8787, '127.0.0.1')
```

<details>
<summary><strong>Example A: Browser Event Streaming (<code>/client</code>) &amp; Vercel AI SDK <code>useChat</code> (<code>/vercel</code>)</strong></summary>

```ts
// Zero-dependency Fetch/SSE browser client (business bearer token only; no cookies or redirects)
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
  if (event.type === 'run.error') discardPreviewAndReport(event.code)
}
```

```tsx
// Vercel AI SDK useChat transport (scoped modes; structurally compatible with ai@7.1.14 ChatTransport<UIMessage>)
import { useChat } from '@ai-sdk/react'
import { createDshTransport } from '@yuhangwu97/dsh-app-sdk/vercel'

const transport = createDshTransport({ mode: 'ask', baseURL: '/ai', token: getSessionToken })
export const useHandbook = () => useChat({ transport })
```

> See [Runtime Events](docs/runtime-events.en.md) and [Browser & UI Transport](docs/app.md#browser-and-ui-transport)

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

> See [OpenAPI Tools](docs/openapi-tools.en.md) and [Tool Approval](docs/tool-approval.en.md)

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

> Full offline example (`MarkdownKnowledge`, `AskKnowledge`, `NewDurableWorkflow`): [`clients/go/examples/inprocess/main.go`](clients/go/examples/inprocess/main.go) · [Go SDK README](clients/go/README.md)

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

> Full offline example (`markdown_knowledge`, `ask_knowledge`, `durable_workflow`): [`clients/python/examples/inprocess.py`](clients/python/examples/inprocess.py) · [Python SDK README](clients/python/README.md)

</details>

### 2. CLI Starters & Runnable Offline Demos

All starters run offline with zero API keys (review [package source & dependencies](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) before running `--trust`; more in [quickstart guide](docs/quickstart.md)):

```sh
# Scaffold standalone projects
npx --no-install dsh-app init web my-web                                          # Cited browser Q&A (/app + /client)
npx --no-install dsh-app init returns my-returns                                  # Human approval + lost-reply receipt reconciliation
npx --no-install dsh-app init support service-desk                                # Scoped order lookup starter

# Install and call an audited DSH community plugin
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

> Offline repository demos: `node examples/composed.mjs --structured`, `node examples/composed.mjs --browser`, `node examples/openapi-approval.mjs lost-reply`, `node examples/tool-approval.mjs lost-reply`, `node examples/stream.mjs`.

### 3. Integrate and inspect an application

Use the npm package to [debug your own app](docs/dev-tools.en.md) with `npx --no-install dsh-app dev ./debug.mjs`. Export `{ app, session }` as the default from a trusted local module. For the repository examples, check out [v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) and run `npm ci --ignore-scripts` followed by `npm run build`.

| Goal | Entry point | Example |
| --- | --- | --- |
| Reuse DSH extensions | Spread [loadExtensions](docs/app-extensions.en.md) into `createApp` | [Returns Skill, MCP and plugin](examples/app-extensions.mjs) |
| Embed chat | [React and Vue](docs/chat-ui.en.md) with `DshChat` or `useDshChat` | [Two pages, one server](examples/chat-ui/server.mjs) |
| Control history, delegate tasks and compare versions | [context, createAppTasks and evaluateApp](docs/app-production.en.md) | [Offline walkthrough](examples/app-production.mjs) |
| Connect other services | [TypeScript, Go and Python over HTTP v1](docs/client-compatibility.md) | [Shared example server](examples/app-server.mjs) |
| Run durable work | [createAppTasks + scheduler](docs/app-worker.en.md) with leases and receipt recovery | [Worker example](examples/app-worker.mjs) |
| Measure a deployment | [Load sampling](docs/app-load.en.md) and [live model validation](docs/app-live.en.md) | [Latency](docs/app-load-results.json) · [Model outcomes](docs/app-live-results.json) |

For restart recovery, use a shared persistent store and deduplicate deliveries by `deliveryId`. If a write outcome is unknown, look up the original receipt. Automatic execution retries require an explicitly read-only workload. The linked reports cover local load runs and a local Qwen model. Measure your own deployment before setting capacity limits.

---

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK & Browser Transports

**TypeScript, Go, and Python** all support both **in-process execution** and the **multi-tenant HTTP/SSE gateway**, alongside zero-dependency browser transports and OpenAPI 3.1 contracts ([compatibility matrix](docs/client-compatibility.md)):

| Stack / Runtime | In-Process Mode | HTTP Gateway / Transport Mode | Docs & Examples |
| --- | --- | --- | --- |
| **TypeScript / Node.js 24.9+** | `createApp` (composed & scoped) · `generate` · `stream` · `openapi` · `tool({ approval })` · `askKnowledge` · `dag()` · `durableWorkflow` | `POST /v1/app` · Multi-tenant `/v1/*` HTTP/SSE host · `/healthz` `/readyz` `/metrics` · OTel | [Composed apps](docs/composed-app.en.md) · [OpenAPI tools](docs/openapi-tools.en.md) · [Node.js guide](docs/node-api.md) |
| **Browser / React / Vue** | N/A (zero model keys in UI) | `/client` (`createClient` Fetch/SSE + `ClientError`) · [`createReactChat` / `createVueChat`](docs/chat-ui.en.md) · `/vercel` (`createDshTransport` for `useChat`) | [Browser & Vercel docs](docs/app.md#browser-and-ui-transport) · [Offline web demo](examples/templates/web.html) |
| **Go 1.22+** | `NewTool` · `NewAgent` · `AskKnowledge` · `NewDurableWorkflow` · `StartDSHBridge` | Stdlib `Client` · `RunApp` · `AskQuestion` · 6 ops · `Workflow` / `Parallel` · SSE · `AsSyncConflict` | [Go SDK](clients/go/README.md) · [In-process example](clients/go/examples/inprocess/main.go) · [Single-question ask](clients/go/examples/ask/main.go) |
| **Python 3.10+** | `tool` · `create_agent` · `ask_knowledge` · `durable_workflow` · `DSHBridgeServer` (sync & `asyncio`) | `Client` / `AsyncDshClient` · `run_app` · `ask_question` · 6 ops · `AsyncWorkflow` · `SyncConflictError` | [Python SDK](clients/python/README.md) · [In-process example](clients/python/examples/inprocess.py) · [Single-question ask](clients/python/examples/ask.py) |
| **Other languages (HTTP)** | N/A (gateway wire spec) | [OpenAPI 3.1](docs/openapi.json) · [Composed app contract](docs/composed.openapi.json) · `reportPartial` | [HTTP contract](docs/http.md) · [Client matrix](docs/client-compatibility.md) |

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

[Composed apps](docs/composed-app.en.md) · [App guide (/app)](docs/app.md) · [OpenAPI tools](docs/openapi-tools.en.md) · [Tool approval](docs/tool-approval.en.md) · [Streaming](docs/runtime-events.en.md) · [Enterprise guide](docs/enterprise-guide.md) · [Architecture](docs/architecture.md) · [Native DSH client](docs/dsh.md#native-client) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
