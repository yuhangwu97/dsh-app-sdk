<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Enterprise AI Agent Application & Write-Guardrail SDK"></a>
</p>

<h3 align="center">Enterprise AI Agent Application &amp; Write-Guardrail SDK (built on DeepSeek Harness)</h3>
<p align="center">Keep reads fast and make purchase orders, refunds, and inventory writes <strong>authorized, human-approved, idempotent, reconcilable, and audited</strong>.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.16.0"><img src="https://img.shields.io/badge/npm-v0.16.0-0ea5e9?style=flat-square" alt="npm v0.16.0"></a>
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://img.shields.io/badge/Docs-GitHub%20Pages-6366f1?style=flat-square" alt="GitHub Pages"></a>
  <a href="#three-language-sdk"><img src="https://img.shields.io/badge/SDK-TS%20%C2%B7%20Go%20%C2%B7%20Python-10b981?style=flat-square" alt="TS · Go · Python"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website &amp; Playground</strong></a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/#promo"><strong>Product Video (03:36)</strong></a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md">中文速览</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文完整指南</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#packages">6 Packages</a> ·
  <a href="#feature-list">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/#promo"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/promo-poster.png" width="100%" alt="Watch the product overview video (1080p, 03:36)"></a>
</p>
<p align="center"><em><a href="https://yuhangwu97.github.io/dsh-app-sdk/en/#promo">Click the poster to watch the 1080p product overview video on GitHub Pages (03:36)</a>: 3-layer host bridge isolation, write guardrails, receipt reconciliation, and all 6 npm packages.</em></p>

---

## Why Write Guardrails?

Letting an LLM read data is easy. **Letting an agent place purchase orders, issue refunds, or adjust inventory is hard**: requests retry, approvals wait on humans, connections drop mid-flight, and afterward nobody knows whether the write actually happened.

DSH App SDK sits between your models and your business systems to govern the write path (and also ships a standalone framework-agnostic package, `@yuhangwu97/dsh-app-guardrails`, with zero DSH dependency):

| When the Agent… | The SDK… |
| --- | --- |
| Calls a write tool | Runs `authorize(who, input)` first; rejects before touching downstream systems |
| Exceeds a risk/amount threshold | **Suspends the run** with an atomic CAS checkpoint for another person's approval (SoD) |
| Retries the same write | Derives a tenant/tool-scoped **idempotency key** from your business key so writes happen once |
| Succeeds, but the reply drops | **Reconciles** via read-only receipt lookup instead of blindly retrying |
| Finishes a run | Returns verified **receipts** and records a secret-free **audit trail** |

> Independent open-source project; not affiliated with or endorsed by DeepSeek.

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/chat-approval-form.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/chat-approval-form.png" width="100%" alt="DSH Workspace chat-driven interactive purchase approval form"></a>
</p>
<p align="center"><em>Unified DSH Workspace (Studio + Workbench in one React 18 UI): natural-language purchase, refund, or transfer requests trigger a write guardrail and render an editable approval form inline, executing once with a verified receipt upon approval.</em></p>

---

<a id="quickstart"></a>

## 3-Minute Offline Demo

Replenishment scenario: East warehouse is short 8 units. The agent checks West stock, quotes, and budget, pauses for purchasing and finance approval, and creates `PO-001`. **Runs completely offline in host mode on Node.js 22+ — no DSH runtime, API keys, or database required:**

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.16.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase      # Purchasing + Finance two-stage approval -> PO-001
npm start -- lost-reply    # Transfer committed, reply dropped -> SDK reconciles receipt (1 write)
```

> Want an ERP approval + Feishu notification starter? Run `npx --package=@yuhangwu97/dsh-app-sdk@0.16.0 dsh-app init procurement-feishu ./erp-agent` and follow [Connect your ERP in 30 minutes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md).

---

## Core Usage

### 1. Guard a Write Tool in `createApp` (`/app`)

```ts
import { createServer } from 'node:http'
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

const refund = tool({
  name: 'refund',
  description: 'Issue a refund for a specific order revision',
  input: z.object({ id: z.string(), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),

  authorize: (who, { id }) => who.tenant === 'shop' && ownsOrder(who.user, id),

  approval: {
    required: ({ amountCents }) => amountCents > 5000, // Small amounts auto-execute; large wait for review
    summary: ({ id, amountCents }) => `Refund ${id}: $${(amountCents / 100).toFixed(2)}`,
    reviewer: (who, _input, review) => who.user !== review.owner.user && isManager(who),
    reconcile: ({ idempotencyKey }) => receipts.get(idempotencyKey) ?? null,
    idempotencyKey: ({ id, revision }) => `${id}:r${revision}`,
  },

  async execute(input, { checkAccess, idempotencyKey }) {
    await checkAccess() // Recheck permissions mid-flight (TOCTOU defense)
    return refundService.apply(input, { idempotencyKey })
  },
})

const app = await createApp({
  tenant: 'shop',
  authenticate: (session) => sessions.get(session) ?? null,
  model: 'deepseek',
  tools: [refund],
  approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() },
})

const run = await app.run(customerSession, 'Refund order A41')
// -> { status: 'pending_approval', runId, approval: { tool: 'refund', message: 'Refund A41: $200.00' } }

await app.resume(managerSession, run.runId, { decision: 'approve' })
// -> { runId, status: 'completed' }

// Same instance serves HTTP/SSE on POST /v1/app
createServer(app.handler).listen(8787, '127.0.0.1')
```

See [`examples/tool-approval.mjs`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs) to run all four paths (`auto`, `approve`, `reject`, `lost-reply`) offline.

### 2. Standalone Write Guardrails (Framework-Agnostic, Zero DSH)

Already using Vercel AI SDK, LangGraph, Mastra, Dify, or MCP? Use `@yuhangwu97/dsh-app-guardrails` directly — includes the authorize/approve/execute/reconcile kernel, MCP approval proxy, HTTP sidecar/OpenAPI, and Write-Safe conformance self-check:

```sh
npm install --save-exact @yuhangwu97/dsh-app-guardrails@0.16.0
```

See the [Guardrails package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) and [Write-Safe conformance spec](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/write-safe-conformance.md).

<details>
<summary><strong>More examples: Browser SSE, OpenAPI write tools, Go &amp; Python in-process, Offline cassettes</strong></summary>

#### Browser Streaming (`/client`) &amp; Vercel AI SDK (`/vercel`)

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

#### Go 1.22+ &amp; Python 3.10+ (pure stdlib, zero Node.js required)

- **Go**: [`clients/go/examples/inprocess/main.go`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/examples/inprocess/main.go) · [Go SDK README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md)
- **Python**: [`clients/python/examples/inprocess.py`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/inprocess.py) · [Python SDK README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md)

#### Offline Cassette Record &amp; Keyless Replay (`/testing`)

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

const agent = createAgent({ tools: [lookup], model: cassetteModel('./orders.cassette.json') })
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(result)
```

</details>

---

<a id="packages"></a><a id="positioning"></a><a id="what-is-dsh-app-sdk"></a>

## Packages (`0.16.0`) &amp; Node.js Requirements

All six `0.16.0` packages are published on npm (with matching tarballs and `SHA256SUMS` archived on [GitHub Release v0.16.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.16.0)). The core keeps **18 root runtime exports** and a ≤30 MiB footprint.

| Package | Role | Install (`0.16.0`) |
| --- | --- | --- |
| **`@yuhangwu97/dsh-app-sdk`** | Core SDK: `createAgent`, `createApp`, tools, approvals, knowledge, connectors, gateway, `/capabilities`, `/testing`, and `dsh-app` CLI (core-only ≤30 MiB; measured 29.4 MiB) | `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.16.0` |
| **`@yuhangwu97/dsh-app-guardrails`** | Standalone write-guardrail kernel, MCP approval proxy, HTTP sidecar/OpenAPI, Write-Safe conformance, and framework adapters (zero DSH/core dependency) | `npm install --save-exact @yuhangwu97/dsh-app-guardrails@0.16.0` |
| **`@yuhangwu97/dsh-app-studio`** | Unified DSH Workspace (Admin Console + chat-driven approval workbench), verifiers, and Capabilities panel | `npm install --save-exact @yuhangwu97/dsh-app-studio@0.16.0` |
| **`@yuhangwu97/dsh-app-runtime-dsh`** | Opt-in DSH runtime pinning 8 `@deepseek-ai/*@0.3.0-rc.4` packages for DSH mode, DSH plugins, and the capability worker (DSH mode ≤750 MiB; measured 748.5 MiB) | `npm install --save-exact @yuhangwu97/dsh-app-runtime-dsh@0.16.0` |
| **`@yuhangwu97/dsh-app-plugin-kit`** | `dsh-plugin` CLI (`test`, `report`, `badge`, `matrix`) for plugin authors and CI | `npm install --save-dev --save-exact @yuhangwu97/dsh-app-plugin-kit@0.16.0` |
| **`@yuhangwu97/dsh-app-client`** | Zero-dependency Fetch/SSE browser client with React, Vue, and Vercel AI SDK adapters (also re-exported from `/client` and `/vercel`) | `npm install --save-exact @yuhangwu97/dsh-app-client@0.16.0` |

| Mode | Node.js | Details |
| --- | --- | --- |
| **Host / core mode** (recommended default) | `>=22` | No DSH subprocess; works for `createAgent`, `createApp`, tools, approvals, gateway, cassettes, and `@yuhangwu97/dsh-app-guardrails` |
| **DSH runtime mode** | `^24.22.3 \|\| >=26.13.1` | Requires `@yuhangwu97/dsh-app-runtime-dsh` (pins `@deepseek-ai/*@0.3.0-rc.4`; Node 25 unsupported; historical `0.12.0` bundled optional DSH deps in core) |

Run `npx dsh-app doctor` to inspect what your current environment supports. See [Distribution &amp; offline install](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md) and [Install size budget](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/size-budget.md).

---

<a id="feature-list"></a><a id="core-advantages"></a><a id="core-security-boundary"></a>

## Feature List

| Capability Area | What You Get Out of the Box | Key Entrypoints &amp; Docs |
| --- | --- | --- |
| **1. Write Approvals, Inbox &amp; Durable Workflows** | Conditional approvals (`approval.required`), business `idempotencyKey`, atomic CAS checkpoints, lost-reply `reconcile`, `workflow({ durable })`, `createSaga`, and background task workers | [`/orchestration`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [Guardrails](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/guardrails-package.md) · [Saga](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/saga.md) |
| **2. Composed Apps, Middleware &amp; Protocols** | `createApp()`, Zod `generate()`, `wrapTool`/`wrapModel`, prompt/agent definitions &amp; canary registry, OpenAI-compatible endpoints, A2A &amp; MCP servers, and Edge/Serverless handlers | [`/app`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Middleware](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/middleware.md) · [Edge](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/edge-serverless.md) |
| **3. Business Connectors &amp; DSH Capabilities** | Six domain packs, `defineConnector`, GraphQL/webhooks/OAuth, OpenAPI tool &amp; React/Vue UI generation, Feishu notifications, and `/capabilities` policy/quota/audit governance | [`/connectors`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-mapping.en.md) · [`/capabilities`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) · [ERP in 30 min](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.md) |
| **4. Enterprise Knowledge &amp; Context** | Citation-checked `askKnowledge`, PostgreSQL `FORCE RLS` + `pgvector` hybrid retrieval, Dify/RAGFlow adapters, context engineering pipeline, and persistent `/v1/conversations` | [`/knowledge`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md) · [Postgres](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/postgres.md) · [Context](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/context-engineering.md) |
| **5. Testing, Eval &amp; Observability** | `scripted`, `cassetteModel` record/replay, `defineEval`/`dsh-app eval`, trace timeline/time-travel (`traceAt`), host-priced cost attribution, OTel/Prometheus, and `DshError` (26 codes) | [`/testing`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) · [Eval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/eval.md) · [Trace](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/trace-observability.md) |
| **6. Clients &amp; Unified DSH Workspace** | Standalone browser client (React/Vue/Vercel `useChat`), UI kit cards/streaming, pure-stdlib Go &amp; Python SDKs, and unified Studio + Workbench (`AppFrame`) | [UI SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/ui-sdk.md) · [Studio](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Clients](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md) |

---

<a id="architecture"></a>

## Architecture Overview

<p align="center"><a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/overview-architecture-en.svg" width="100%" alt="DSH App SDK — System Architecture Overview"></a></p>

- **Client Layer**: TypeScript (`@yuhangwu97/dsh-app-client`, React/Vue/Vercel `useChat`), Go 1.22+, Python 3.10+, or OpenAPI 3.1 using business session tokens only (zero model keys in callers).
- **Trusted Host Runtime &amp; Multi-Tenant Gateway**: Owns identity verification (OIDC/directory), quotas, budgets, HMAC audit, `createApp`, durable approvals, and isolates any zero-credential DSH subprocess behind an ephemeral `127.0.0.1` loopback proxy.
- **Enterprise Asset Layer**: Connects HR/ERP/WMS APIs, PostgreSQL `FORCE RLS` + `pgvector`, Dify/RAGFlow, DeepSeek/OpenAI-compatible models, MCP, Agent Skills, and DSH plugins (under `/capabilities` policy).

> See [Architecture &amp; 5 ADRs](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) for the [Security Boundary diagram](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/security-boundary.svg), [5-Layer Dependency Graph](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/layers-architecture.svg), and the CI-enforced `npm run check:layers` gate (231 files, 1062 internal imports, 0 violations).

---

<a id="three-language-sdk"></a><a id="choose-your-client"></a>

## 3-Language SDK &amp; Unified DSH Workspace

| Capability | TypeScript SDK / Browser Client | Go 1.22+ / Python 3.10+ |
| --- | --- | --- |
| Local agents &amp; composed apps | In-process Node.js agents (DSH / `host`) and `/v1/app` over JSON / SSE | In-process agents and `/v1/app` clients over JSON / SSE |
| [Task HTTP API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/task-client.en.md) | `start`, `status`, `cancel`, `result`, plus client `watch` | Supported in Go and Python |
| [Approval Inbox](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/inbox.en.md) | `/v1/inbox` server and TS client | List, fetch request, approve/reconcile, reassign, withdraw |
| [Conversations](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/conversations.openapi.json) | `/v1/conversations` client | `list`, `read`, `send`, `answer`, `cancel`, `review`, forms &amp; opt-in cards |
| [React / Vue](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md) components | Provided by `@yuhangwu97/dsh-app-client` | — |

<a id="optional-companion-apps"></a>

To run the unified DeepSeek Harness `AppFrame` UI (**chat-driven approval forms, visual Approval Inbox, knowledge retrieval, app budgets, capability policies, and audit logs**), install `@yuhangwu97/dsh-app-studio` alongside the core SDK:

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.16.0 @yuhangwu97/dsh-app-studio@0.16.0
npx --no-install dsh-app console --studio
```

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/studio-approvals.png"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/docs/assets/studio-approvals.png" width="100%" alt="DSH Workspace Approval Inbox and Write-Guardrail Inspector"></a>
</p>
<p align="center"><em>DSH Workspace Approval Inbox &amp; Write-Guardrail Inspector (<code>@yuhangwu97/dsh-app-studio</code>): authorization checks, SoD verification, idempotency key, 3-step approval pipeline, and CAS receipt audit (<a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/assets/enterprise-workbench.png">knowledge retrieval screenshot</a>).</em></p>

---

<a id="engineering-deep-dives"></a>

## Engineering Deep-Dives &amp; Status

**9 code-backed bilingual engineering articles** are live on the docs site ([browse all 9 →](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)), covering zero-trust runtime isolation, TOCTOU defense, PostgreSQL `FORCE RLS`, durable receipts, 5-layer CI gating, and pure-stdlib Go/Python parity.

**Pre-1.0 boundaries:**

- **Verification scope**: Core write approvals, checkpoints, and offline tests are verified end-to-end (`1010+` passing tests); newer structural extensions (11 vendor write-recipe skeletons, SIEM/OPA/SCIM/Edge adapters, and UI/plugin/trace modules) are offline/structural and not verified against live vendor APIs. Full matrix: [0.14.0 Feature Notes &amp; Roadmap](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md).
- **Security &amp; compliance**: [Threat model](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/threat-model.md), [Compliance mapping](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/compliance.md), and [Security review plan](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/security-review.md) are self-assessments / proposals — not third-party certifications.
- **Design partners**: Currently 0 confirmed external partners; see [Design partner program](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md) or [open an issue](https://github.com/yuhangwu97/dsh-app-sdk/issues).

<a id="deep-dive-documentation"></a>

---

[Documentation index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/README.md) · [0.14.0 feature notes](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/unreleased.md) · [Migrating 0.12 → 0.13](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-0.13.md) · [Template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md) · [Enterprise guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/enterprise-guide.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [MIT License](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)
