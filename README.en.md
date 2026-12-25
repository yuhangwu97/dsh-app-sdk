<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Enterprise AI Agent Application & Write-Guardrail SDK"></a>
</p>

<h3 align="center">Enterprise AI Agent Application &amp; Write-Guardrail SDK (built on DeepSeek Harness): sits between LLMs and business systems so purchase orders, refunds, and inventory changes are authorized, human-approved, idempotent, reconcilable, and audited.</h3>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.14.0"><img src="https://img.shields.io/badge/npm-v0.14.0-0ea5e9?style=flat-square" alt="npm v0.14.0"></a>
  <a href="#three-language-sdk"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/"><img src="https://img.shields.io/badge/Playground-Live%20Demo-6366f1?style=flat-square" alt="Live Playground"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/status-pre--1.0-f59e0b?style=flat-square" alt="pre-1.0">
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md">中文速览</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文完整指南</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#feature-list">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#three-language-sdk">3-Language SDK</a> ·
  <a href="#engineering-deep-dives">Articles</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">Changelog</a>
</p>

---

Letting an LLM read data is easy. **Letting an agent place purchase orders, issue refunds, or adjust inventory is hard**: requests retry, approvals wait on humans, connections drop mid-flight, and afterward nobody knows whether the write actually happened.

DSH App SDK is a TypeScript SDK built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) that governs the **write path** between your model and your business systems:

| When the Agent… | The SDK… |
| --- | --- |
| Calls a write tool | Runs `authorize` first to verify **who** is acting; rejects before touching downstream systems |
| Exceeds a risk/amount threshold | **Suspends the run** for another person's approval; checkpoint state survives restarts |
| Retries the same write | Passes the same **idempotency key** so downstream services execute once |
| Succeeds, but the reply is lost | **Reconciles** via receipt lookup instead of blindly retrying the write |
| Finishes a run | Returns **receipts** for every completed write and records every decision in an audit trail |

> Independent open-source project; not affiliated with or endorsed by DeepSeek.

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/chat-approval-form.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/chat-approval-form.png" width="100%" alt="DSH Workspace chat-driven interactive purchase approval form rendered inline inside the conversation stream with editable fields, guardrail badges, and live Approval Inbox sync"></a>
</p>
<p align="center"><em>Unified DSH Workspace (DeepSeek Harness <code>AppFrame</code>, Studio + Workbench in one UI, zero-token local demo): ask in natural language to purchase, refund, or transfer stock — the agent triggers a write guardrail and renders an editable approval form inline, executing once with a verified receipt upon approval. Real UI running live DeepSeek.</em></p>

<a id="quickstart"></a><a id="10-second-code"></a><a id="1-run-a-complete-business-agent-in-30-seconds-offline-zero-keys"></a>

## 3-Minute Offline Demo

Replenishment scenario: East warehouse is short 8 units. The agent checks West stock, quotes, and budget, pauses for purchasing and finance approval, and creates purchase order `PO-001`. **Runs completely offline in host mode on Node.js 22+ — no DSH runtime, API keys, or database required:**

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.14.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase      # Purchasing + Finance two-stage approval -> PO-001
npm start -- lost-reply    # Transfer committed, reply dropped -> SDK reconciles receipt
```

`lost-reply` finishes with `writeCalls: 1` and `receiptQueries: 1` — verified via receipt lookup rather than a duplicate write. See the [Replenishment guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.en.md) or [Connect your ERP in 30 minutes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md) (`procurement-feishu`).

## Core Usage: One Write Tool

```js
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision',
  input: z.object({ id: z.string(), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),

  // 1. Who may initiate?
  authorize: (who, { id }) => who.tenant === 'shop' && ownsOrder(who.user, id),

  approval: {
    // 2. Small amounts execute directly; larger amounts wait for a human
    required: ({ amountCents }) => amountCents > 5000,
    summary: ({ id, amountCents }) => `Refund ${id}: $${(amountCents / 100).toFixed(2)}`,
    // 3. Separation of duties: the requester cannot approve their own write
    reviewer: (who, _input, review) => who.user !== review.owner.user && isManager(who),
    // 4. Reconcile lost replies by receipt instead of re-submitting
    reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    // 5. Business key for direct writes (hashed with tenant + scope + tool)
    idempotencyKey: ({ id, revision }) => `${id}:r${revision}`,
  },

  // 6. Downstream service writes once per idempotencyKey and persists the receipt atomically
  async execute(input, { checkAccess, idempotencyKey }) {
    await checkAccess()
    return refundService.apply(input, { idempotencyKey })
  },
})

const app = await createApp({
  tenant: 'shop',
  authenticate: (session) => sessions.get(session) ?? null, // -> { tenant, user } | null
  model: 'deepseek',                                         // server reads DEEPSEEK_API_KEY
  tools: [refund],
  approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() },
})

const run = await app.run(customerSession, 'Please refund order A41')
// -> { status: 'pending_approval', runId, approval: { tool: 'refund', message: 'Refund A41: $200.00' } }

await app.resume(managerSession, run.runId, { decision: 'approve' })
// -> { runId, status: 'completed' }
```

```text
Model requests write tool
  └─ authorize(who, input) ─── deny ──▶ not executed
       └─ approval.required(input)?
            ├─ no  ──▶ execute(input, { idempotencyKey }) ──▶ receipt
            └─ yes ──▶ suspend (atomic CAS checkpoint) ──▶ status: pending_approval
                         └─ resume(reviewer, decision)
                              ├─ reject  ──▶ closed, not executed
                              └─ approve ──▶ execute once ──▶ receipt
                                               └─ reply lost? ──▶ reconcile ──▶ receipt
```

Run all four paths (`auto`, `approve`, `reject`, `lost-reply`) offline via [`examples/tool-approval.mjs`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs). See [Tool approval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [Checkpoints](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/checkpoint.md) · [Durable workflows](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) · [Audit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit.md).

---

<a id="positioning"></a><a id="what-is-dsh-app-sdk"></a>

## Packages & Requirements

**Positioning:** Build agents, workflows, knowledge apps, and gateways like a normal SDK — and optionally consume [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugins, connectors, and presets under one enterprise policy, approval, quota, audit, and Studio control plane. The core stays lean (**18 root runtime exports**, host/no-DSH mode supported, DSH plugin code isolated in a child worker).

| Package | Role | `0.14.0` Availability |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` | Core SDK: `createAgent`, `createApp`, tools, approvals, knowledge, connectors, gateway, `/capabilities`, `/testing`, and `dsh-app` CLI (core-only budget ≤30 MiB; measured 29.4 MiB) | **npm**: `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.14.0` |
| `@yuhangwu97/dsh-app-guardrails` | Standalone framework-agnostic write-guardrail kernel, MCP approval proxy, HTTP sidecar/OpenAPI, Write-Safe conformance suite, and Vercel AI SDK / LangGraph / Mastra / Dify adapters (no DSH/core dependency) | First npm publish pending · [GitHub Release v0.14.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.14.0) · [Guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) |
| `@yuhangwu97/dsh-app-runtime-dsh` | Opt-in DSH runtime pinning 8 `@deepseek-ai/*@0.3.0-rc.4` packages for DSH mode, DSH plugins, and the capability worker (DSH mode budget ≤750 MiB; measured 748.5 MiB) | First npm publish pending · [GitHub Release v0.14.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.14.0) |
| `@yuhangwu97/dsh-app-studio` | Admin console, tenant/publishing services, connector designer, model ledger, queues/webhooks, enterprise/production verifiers, Capabilities panel, and unified DSH Workspace | First npm publish pending · [GitHub Release v0.14.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.14.0) · [Guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) |
| `@yuhangwu97/dsh-app-plugin-kit` | `dsh-plugin` CLI (`test`, `report`, `badge`, `matrix`) for plugin authors and CI | First npm publish pending · [GitHub Release v0.14.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.14.0) · [Guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) |
| `@yuhangwu97/dsh-app-client` | Zero-dependency Fetch/SSE browser client with React, Vue, and Vercel AI SDK adapters (also re-exported from `/client` and `/vercel`) | First npm publish pending · [GitHub Release v0.14.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.14.0) · [Guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md) |

See [Distribution & offline install](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md) for checksum-verified Release archive instructions and [Install size budget](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/size-budget.md) for footprint measurements.

### Node.js Requirements

| Mode | Node.js | Details |
| --- | --- | --- |
| **Host / core mode** (no DSH subprocess) | `>=22` | Works for `createAgent`, `createApp`, tools, approvals, gateway, cassettes, and `@yuhangwu97/dsh-app-guardrails` |
| **DSH runtime mode** (`scripted` / DeepSeek / OpenAI models, DSH plugins, `dsh-plugin test`) | `^24.22.3 \|\| >=26.13.1` | Requires `@yuhangwu97/dsh-app-runtime-dsh` (pins `@deepseek-ai/*@0.3.0-rc.4`; Node 25 is unsupported; previous `0.12.0` bundled optional DSH deps in core) |

Run `npx dsh-app doctor` to inspect what your current environment supports.

---

<a id="feature-list"></a><a id="core-advantages"></a><a id="core-security-boundary"></a>

## Feature List

| Capability Area | What You Get Out of the Box | Key Entrypoints & Docs |
| --- | --- | --- |
| **1. Write Approvals, Inbox & Durable Workflows** | Conditional tool approvals (`approval.required`), business idempotency keys (`approval.idempotencyKey`), atomic CAS checkpoints, lost-reply `reconcile`, multi-stage reviews, `workflow({ durable })`, and background task workers | [`/orchestration`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [Replenishment](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/replenishment.en.md) · [Inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md) · [Durable](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) |
| **2. Composed Apps & Typed Output** | Define `createApp()` once for in-process `run()`, Zod-validated `generate()`, `stream()`, HTTP/SSE `app.handler`, 8 domain presets, and the `dsh-app dev` loopback debugger with entry-module hot reload | [`/app`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Presets](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-presets.en.md) · [Local debugger](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dev-tools.en.md) |
| **3. Business Connectors & OpenAPI** | Six domain packs (HR, Finance, Inventory, Procurement, Sales, Support), `defineConnector` mapping, OpenAPI 3.0/3.1 tool & React/Vue UI generation, and Feishu notifications | [`/connectors`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-mapping.en.md) · [OpenAPI tools](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openapi-tools.en.md) · [ERP in 30 min](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md) |
| **4. Enterprise Knowledge & Conversations** | Citation-checked `askKnowledge`, PostgreSQL `FORCE RLS` + `pgvector` hybrid retrieval, Dify / RAGFlow adapters, incremental sync, and persistent `/v1/conversations` threads | [`/knowledge`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md) · [Postgres](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/postgres.md) · [Sync](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/sync.md) |
| **5. DSH Capability Layer (`/capabilities`)** | Native read-only `web`, HMAC/Feishu `notify`, warm-worker DSH plugin adoption with deterministic aliases, policy allow/deny/approval, shared Postgres quotas, audit events, and Studio Capabilities panel | [`/capabilities`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) · [Design](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-capability-design.md) |
| **6. Clients, Testing & Governance** | Standalone browser client (React/Vue/Vercel `useChat`), pure-stdlib Go & Python SDKs, `DshError` (26 stable codes), `cassetteModel` record/replay, `expectToolCall`, OIDC/SSO, quotas, HMAC audit, and OTel/Prometheus | [`/testing`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) · [Errors](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md) · [Observability](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/observability.md) · [Security](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md) |

---

<a id="architecture"></a>

## Architecture Overview

<p align="center"><a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK — System Architecture Overview across Client SDKs, Trusted Host Runtime, and Enterprise Assets"></a></p>

- **Client Layer**: TypeScript (`@yuhangwu97/dsh-app-client`, React/Vue/Vercel `useChat`), Go 1.22+, Python 3.10+, or OpenAPI 3.1 using business session tokens only (zero model keys in callers).
- **Trusted Host Runtime & Multi-Tenant Gateway**: Owns identity verification (OIDC/directory), quotas, budgets, HMAC audit, `createApp`, durable approvals, and isolates any zero-credential DSH subprocess behind an ephemeral `127.0.0.1` loopback proxy.
- **Enterprise Asset Layer**: Connects HR/ERP/WMS APIs (`defineConnector`/`openapi()`), PostgreSQL `FORCE RLS` + `pgvector`, Dify/RAGFlow, DeepSeek/OpenAI-compatible/vLLM/Ollama models, MCP, Agent Skills, and DSH plugins (under `/capabilities` policy).

> See [Architecture & 5 ADRs](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) for the [Security Boundary diagram](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/security-boundary.svg), [5-Layer Dependency Graph](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/layers-architecture.svg), and the CI-enforced `npm run check:layers` gate.

---

## Integration Examples

### Composed App Across Server & HTTP (`/app`)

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

const reply = await app.run(session, 'Can I still return order A41?', { thread: 'returns-41' })
const structured = await app.generate(session, 'Can I still return order A41?', {
  thread: 'returns-41',
  output: z.strictObject({ eligible: z.boolean(), daysLeft: z.int().nonnegative() }),
})
createServer(app.handler).listen(8787, '127.0.0.1')
```

<details>
<summary><strong>More examples: Browser SSE / Vercel AI SDK, OpenAPI write tools, Go &amp; Python in-process, Extensions, Offline cassettes</strong></summary>

#### Browser Streaming (`/client`) & Vercel AI SDK (`/vercel`)

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
for await (const event of client.stream(question, { thread, signal })) {
  if (event.type === 'text.delta') appendText(event.text)
  if (event.type === 'approval.required') showReview(event.result)
  if (event.type === 'run.finish') showVerifiedAnswer(event.result)
}
```

#### Approval-Gated Write Tools from OpenAPI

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
```

#### Go 1.22+ & Python 3.10+ (pure stdlib, zero Node.js required)

- **Go**: [`clients/go/examples/inprocess/main.go`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/examples/inprocess/main.go) · [Go SDK README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md)
- **Python**: [`clients/python/examples/inprocess.py`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/inprocess.py) · [Python SDK README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md)

#### Extensions (`dsh.extensions.json`) & Offline Cassette Replay (`/testing`)

```sh
npx --no-install dsh-app add skill ./skills/returns
npx --no-install dsh-app add mcp https://mcp.example.com/mcp --tools lookup_order --id orders
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run
```

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

const agent = createAgent({ tools: [lookup], model: cassetteModel('./orders.cassette.json') })
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(result)
```

</details>

---

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK & Browser Transports

| Capability | TypeScript SDK / Browser Client | Go 1.22+ / Python 3.10+ |
| --- | --- | --- |
| Local agents & composed apps | In-process Node.js agents (DSH / `host`) and `/v1/app` over JSON / SSE | In-process agents and `/v1/app` clients over JSON / SSE |
| [Task HTTP API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/task-client.en.md) | `start`, `status`, `cancel`, `result`, plus client `watch` | Supported in Go and Python |
| [Approval Inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md) | `/v1/inbox` server and TS client | List, fetch request, approve/reconcile, reassign, withdraw |
| [Conversations](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/conversations.openapi.json) | `/v1/conversations` client | `list`, `read`, `send`, `answer`, `cancel`, `review`, forms & opt-in cards |
| [React / Vue](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md) components | Provided by `@yuhangwu97/dsh-app-client` | — |

See the [client compatibility matrix](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md), [Go SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md), and [Python SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md).

---

<a id="optional-companion-apps"></a>

## Optional Companion Apps: Unified DSH Workspace (Studio)

The core SDK ships zero frontend assets. For the unified DeepSeek Harness `AppFrame` interface combining **chat-driven approval forms, visual Approval Inbox, enterprise knowledge retrieval, app budgets, capability policies, and audit logs**, install `@yuhangwu97/dsh-app-studio` alongside the same core version (see [Studio package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md)). Local loopback demos auto-unlock with zero manual token entry; production deployments with an explicit `DSH_SESSION_TOKEN` stay fail-closed.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.14.0/yuhangwu97-dsh-app-studio-0.14.0.tgz
npx --no-install dsh-app console --studio
```

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/studio-approvals.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/studio-approvals.png" width="100%" alt="DSH Workspace Approval Inbox and Write-Guardrail Inspector showing authorization, separation of duties, idempotency key, approval pipeline, and CAS checkpoint payload"></a>
</p>
<p align="center"><em>DSH Workspace Approval Inbox &amp; Write-Guardrail Inspector (<code>@yuhangwu97/dsh-app-studio</code>): authorization checks, SoD verification, idempotency key, 3-step approval pipeline, and CAS receipt audit (<a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/enterprise-workbench.png">knowledge retrieval screenshot</a>). Real UI with local demo data.</em></p>

---

<a id="engineering-deep-dives"></a>

## Engineering Deep-Dives

**9 code-backed bilingual engineering articles** are live on the docs site ([browse all 9 →](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)):

| Area | Featured Article | Key Topics |
| --- | --- | --- |
| **Runtime Security** | [Zero-Trust Agent Runtime](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/zero-trust-runtime/) | Isolated temp dirs, dual-UUID loopback bridge, `checkToolInventory`, bounded schemas |
| **Access Control** | [Defending Against Mid-Flight Revocation (TOCTOU)](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/toctou-revocation/) | Uncached RFC 7662 introspection, multi-point `checkSession`/`checkAccess`, citation reload |
| **Storage & Isolation** | [PostgreSQL FORCE RLS & Hybrid Retrieval](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/postgres-rls/) | `FORCE RLS` split roles, Han bigrams, `pgvector` RRF hybrid search |
| **Durability** | [Never Blindly Retry Side Effects](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/durable-receipts/) | SHA-256 plan digests, CAS claims, deterministic idempotency keys, `reconcileOnError` |
| **Architecture** | [5-Layer Architecture & Zero-Dep CI Gate](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/five-layer-architecture/) | Breaking runtime cycles, `check:layers` 0 violations |
| **Polyglot & OTel** | [TypeScript, Go & Python + Observability](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/multi-language-observability/) | Pure-stdlib Go/Python runtimes, gateway SSE/409 receipts, PII-free OTel/Prometheus |

---

## Status, Known Boundaries & Roadmap

This project is **pre-1.0**. Before adopting it, keep these boundaries in mind:

- **Package distribution**: Core `@yuhangwu97/dsh-app-sdk@0.14.0` is published on npm; five companion packages (`guardrails`, `runtime-dsh`, `studio`, `plugin-kit`, `client`) are pending first npm publication and currently install from [GitHub Release v0.14.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.14.0).
- **Verification scope**: Core write approvals, checkpoints, and offline tests are verified end-to-end; newer structural extensions (11 vendor write-recipe skeletons, SIEM/OPA/SCIM/Edge adapters, and `0.14.0` UI/tool-execution/plugin-skill/trace-observability/edge modules) are offline/structural and not verified against live vendor APIs. Full matrix and boundaries live in [0.14.0 Feature Notes & Unreleased Roadmap](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md).
- **Upstream DSH prerelease**: DSH mode pins `@deepseek-ai/*@0.3.0-rc.4` and requires Node.js `^24.22.3 || >=26.13.1`; host-only mode works on Node.js `>=22` without installing DSH.
- **Security & compliance docs**: [Threat model](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/threat-model.md), [Compliance mapping](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/compliance.md), and [Security review plan](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/security-review.md) are self-assessments / proposals — not third-party certifications.
- **Design partners**: Currently 0 confirmed external partners; see [Design partner program](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md) or [open an issue](https://github.com/yuhangwu97/dsh-app-sdk/issues).

<a id="deep-dive-documentation"></a>

---

[Documentation index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md) · [0.14.0 & Unreleased notes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md) · [Migrating 0.12 → 0.13](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-0.13.md) · [Template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) · [Enterprise guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-guide.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [MIT License](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)
