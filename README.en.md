<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK — Zero-Trust Enterprise AI Agent Runtime &amp; Multi-Language Gateway on DeepSeek Harness">
</p>

<h2 align="center">Zero-Trust Enterprise AI Agent Runtime &amp; Multi-Language Gateway</h2>

<p align="center">
  <em>Built on <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> for TypeScript, Go, Python, and Java 17</em>
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml"><img src="https://github.com/yuhangwu97/dsh-app-sdk/actions/workflows/sdk.yml/badge.svg" alt="CI SDK Tests"></a>
  <a href="docs/architecture.md"><img src="https://img.shields.io/badge/Architecture-5_Layers_%C2%B7_0_Cycles-10b981?style=flat-square" alt="5-Layer Architecture · 0 Cycles"></a>
  <a href=".github/workflows/sdk.yml"><img src="https://img.shields.io/badge/Tests-398_Passing-0ea5e9?style=flat-square" alt="398 Tests Passing"></a>
  <a href="#multi-language-sdks-and-gateway"><img src="https://img.shields.io/badge/SDKs-TS_%C2%B7_Go_%C2%B7_Python_%C2%B7_Java_17-0f766e?style=flat-square" alt="TypeScript · Go · Python · Java 17"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11"><img src="https://img.shields.io/badge/Preview-v0.1.0--dev.11-f59e0b?style=flat-square" alt="Preview v0.1.0-dev.11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.md"><strong>中文</strong></a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/">Live Site</a> ·
  <a href="#30-second-code-showcase">Quickstart</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/enterprise-guide/">Enterprise Guide</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/">Online Preview ↗</a>
</p>

---

**DSH App SDK** embeds [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) inside your existing enterprise stack. Agents retrieve tenant-scoped knowledge, invoke authorized business APIs, and pause for human approval — while **model credentials, visibility rules, and write confirmation stay strictly in your host application**.

- **Zero-Exposure Credential Boundary**: The child process runs a stripped `sdk-minimal` harness with shell and filesystem built-ins disabled, reaching models and business tools only through per-run loopback proxies. It never sees real API keys or DB secrets.
- **Keep Your Existing Assets**: Connect Dify, RAGFlow, PostgreSQL, MCP servers, host-selected Agent Skills, and a 15,522-record community DSH plugin index without rewriting your stack.
- **One Gateway, Four Languages**: Embed directly in TypeScript / Node.js, or call the same multi-tenant gateway from Go, Python, Java 17 (Spring Boot Starter), and any OpenAPI 3.1 service.

> **Try online**　[Plugin starters](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/) · [Workflow builder](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/workflow/) · [App templates](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/templates/) · [Batch checks](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/) · [Enterprise checks](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/acceptance/) · [Private deployment](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/deploy/)

## 30-Second Code Showcase

In 15 lines of TypeScript, `tool()` enforces host-side authorization and strict Zod input/output stripping (private DB fields never cross into DSH), while `createAgent()` switches cleanly between live DeepSeek / OpenAI-compatible models and deterministic offline verification:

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

## Why DSH App SDK

| Enterprise Challenge | Typical Agent Frameworks | DSH App SDK |
| --- | --- | --- |
| **Credential Isolation** | LLM API keys, DB secrets, and tools share one process and environment | **Hard host-child boundary**: child runs with `persistent-bash` / `tool-fs` disabled and reaches LLM + `/invoke` via per-run UUID loopback proxies |
| **Mid-Flight Revocation (TOCTOU)** | Auth checked once at request entry; revoked tokens keep running mid-turn | **Multi-point re-checks**: `checkAccess()` and OAuth introspection re-verify before every model call, tool call, and citation reload |
| **Multi-Tenant DB Isolation** | Hand-written `WHERE tenant_id = ?` filters prone to cross-tenant leaks | **PostgreSQL `FORCE ROW LEVEL SECURITY`** with unprivileged, purpose-split database logins |
| **Non-Idempotent Approval Writes** | Blind retries after timeout risk duplicate charges or double writes | **Receipt-reconciled durable checkpoints**: verifies downstream receipts or server batch progress before resuming unfinished steps |
| **Layered Architecture** | Tangled cross-imports and circular dependencies erode maintainability | **Strict 5-layer unidirectional graph** (`L0 contracts` → `L4 tooling`), 97 modules, `0` cycles gated in CI via `npm run check:layers` |

## Zero-Trust Security Boundary & Multi-Language Gateway

<p align="center">
  <img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK Zero-Trust Host Security Boundary, Isolated Child Runtime, and Multi-Language Gateway">
</p>

Business services in TypeScript, Go, Python, and Java 17 pass only their existing user sessions — never model keys. The Node.js host owns session verification, tenant and operation grants, knowledge access filters, quotas, and audit logging. DeepSeek Harness runs in an isolated child process limited to host-declared `business-tools` and inventory-checked plugins. See [Security Policy & Threat Model](SECURITY.md) · [Observability & Health Probes](docs/observability.md).

## 5-Layer Clean Architecture

<p align="center">
  <img src="docs/assets/layers-architecture.svg" width="100%" alt="DSH App SDK 5-Layer Strict Unidirectional Architecture: 97 modules, 441 internal imports, 0 cycles">
</p>

Only 4 root entrypoints (`index.ts`, `testing.ts`, `native.ts`, `cli.ts`) and 8 layer directories exist under `src/`. All imports flow strictly downward: the three `L2` domain pillars (`orchestration`, `knowledge`, `connectors`) have zero cross-pillar edges, and `L3` allows only one-way `gateway → governance`. Every PR is guarded automatically by `npm run check:layers`. See [Architecture & ADRs](docs/architecture.md).

## Run Locally in 60 Seconds (No API Key Required)

> A customer asks: *"Can I still return order A41?"* The workflow retrieves the return policy in parallel with an order lookup and calculator plugin, then merges both into a cited draft with revision tracking.

<a href="examples/service-team.mjs">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/returns-en-mobile.svg">
    <img width="100%" alt="Support workflow with parallel policy retrieval and order lookup, a calculation and the cited response" src="docs/assets/returns-en.svg">
  </picture>
</a>

**[GitHub preview v0.1.0-dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)** · [Node.js archive](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) · [SHA-256](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) · npm publication pending.

Run the pinned support example locally with **Node.js 24.9+** (synthetic order + scripted model, zero external keys):

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts
npm run demo:support
```

Look for **4 days left**, a citation to `returns#p1` revision `1`, and per-node timing, attempt counts, and statuses. Express orchestration directly in your own TypeScript ([read the full source](examples/service-team.mjs)):

```ts
const flow = dag({ concurrency: 2 })
  .node('policy', [], ({ signal }) =>
    gateway.ask(session, 'returns', 'How long is the return window?', signal))
  .node('delivery', [], ({ signal }) =>
    gateway.chat(session, thread, 'How long do I have left?', signal))
  .node('draft', ['policy', 'delivery'], ({ deps }) => ({
    text: deps.policy.answer + ' ' + deps.delivery.text,
    citations: deps.policy.citations,
  }))
```

### Install in an Existing Project & Launch the Enterprise Console

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

Open the printed loopback URL to manage members, budgets, approvals, audit logs, and report imports with synthetic data (`Ctrl+C` to stop). Run the built-in verification and industry pilot commands:

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app verify --production --output production-01   # exits 1 with 6 pending targets until configured
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

[Installation details](docs/distribution.md) · [Enterprise console](docs/console.md) · [Six production checks](docs/production.md) · [Strict checks](docs/verification.md) · [Organization policy](docs/organization.md) · [Budgets](docs/budget.md) · [Audit](docs/audit.md) · [Knowledge governance](docs/governance.md)

## Multi-Language SDKs and Gateway

| Language / Integration | Capabilities | Entry Points & Examples |
| --- | --- | --- |
| **TypeScript / Node.js** | In-process agents, authorized tools, retrieval, DAGs, and durable approval flows | [Node.js SDK](docs/node-api.md) · [App templates](examples/templates/README.md) |
| **Go** | Typed workflow steps, conditional branches, document writes, `context` cancellation, SSE | [Go SDK](clients/go/README.md) · [Workflow example](clients/go/examples/workflow/main.go) |
| **Python** | Knowledge sync, tenant-scoped retrieval, conditional workflows, SSE streaming | [Python SDK](clients/python/README.md) · [Workflow example](clients/python/examples/workflow.py) |
| **Java 17 / Spring Boot** | Spring Boot Starter injection with per-request session binding | [Java SDK](clients/java/README.md) · [Spring example](clients/java/examples/support) |
| **HTTP / OpenAPI 3.1** | Call the [HTTP gateway](docs/http.md) from any language while keeping model keys server-side | [OpenAPI 3.1 spec](docs/openapi.json) · [Observability](docs/observability.md) |

## Existing Asset Integrations & Starter Templates

### 1. Enterprise Asset Integrations

| Existing Asset | Integration Capability | Documentation |
| --- | --- | --- |
| **Dify / RAGFlow / Local Docs** | Per-user retrieval preserving document IDs, passage provenance, revisions, and batch sync | [RAG](docs/rag.md) · [Documents](docs/documents.md) · [Incremental sync](docs/sync.md) |
| **Business APIs / MCP Servers** | Explicit tool allowlists, per-call authorization, and strict Zod output stripping | [Node.js API](docs/node-api.md) · [MCP tools](docs/mcp.md) · [Connectors](docs/connectors.md) |
| **Team Playbooks (Agent Skills)** | Progressive discovery by name/summary; injects host-selected skill instructions with zero extra grants | [Agent Skills](docs/skills.md) · [Returns Skill example](examples/skills/returns/SKILL.md) |
| **Community & Private DSH Plugins** | Search npm & GitHub, pin exact versions/commits in `plugins.json`, isolate plugin dependency trees | [Community plugins](docs/community.md) · [Native DSH client](docs/dsh.md) |
| **Answer Validation & Write Recovery** | Enforce business rules on model claims (e.g., cap 400 vs 350 receipt); reconcile receipts before resuming | [Answer validation](docs/answer-validation.md) · [Human review](docs/checkpoint.md) · [Durable workflows](docs/durable.md) |

### 2. Four Standalone App Templates

Scaffold with `npx --no-install dsh-app init <template> <dir>` (or `node dist/cli.js init` from a built checkout). All templates run offline out of the box:

| Template | Use Case | What It Connects | Source |
| --- | --- | --- | --- |
| **`knowledge`** | Knowledge assistant | Markdown / Dify / RAGFlow retrieval with per-user visibility and revision citations | [knowledge.mjs](examples/templates/knowledge.mjs) |
| **`support`** | Customer support | Order API tool, MCP integration, and returns Skill with host-owned eligibility logic | [support.mjs](examples/templates/support.mjs) |
| **`approval`** | Approval assistant | Human checkpoint review and receipt-reconciled durable writes | [approval.mjs](examples/templates/approval.mjs) |
| **`general`** | Custom agent | Bring your own model, Skills, and pinned DSH plugins behind your app entrypoint | [general.mjs](examples/templates/general.mjs) |

### 3. Discover & Call DSH Community Plugins

Download the calculator starter for [Go](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=go#dsh-calc-tool%400.1.0) · [Python](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=python#dsh-calc-tool%400.1.0) · [Java](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=java#dsh-calc-tool%400.1.0) · [Node.js](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=node#dsh-calc-tool%400.1.0), or search, review, and invoke directly (`--trust` executes third-party code):

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
# Review https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0 source & dependencies before trusting:
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'   # => 96
```

<details>
<summary><strong>Offline plugin market &amp; test coverage</strong> · 15,522 searchable community records</summary>

<br>

![Offline market with source, category and compatibility filters](docs/assets/plugins-en.png)

The [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) snapshot contains 15,322 records with install commands and 200 for browsing only. **A listing does not imply compatibility or security certification.**

- [Offline directory](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html) · [GitHub and private indexes](docs/community.md) · [Node.js API](docs/community.md#embed-in-a-nodejs-application)
- [Community results from 2026-12-13](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json): 3 npm packages + 1 GitHub repository cleared, restored, 7 tools discovered, 4 real calls verified.
- [Bundled catalog results](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json): 6 pinned packages tested individually and combined; see [native DSH client](docs/dsh.md) for plugins requiring custom services or desktop hooks.

</details>

## Honest Verification Boundaries

We explicitly separate what is **verified automatically today** from what **still requires validation in your target environment**:

- **Verified automatically**: `npm run check:layers` (97 modules, 441 internal imports, 0 cycles, 0 layer violations); `npm test` (415 tests passing); `npm run test:pack` (tarball install, CLI, 5 templates, 20 examples); 28 PostgreSQL `FORCE RLS` isolation tests on disposable clusters; mid-flight retrieval revocation against a loopback OAuth server & simulated directory (commit `26422d4`, [recorded results](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json)); 360-second dual-gateway low-load check with role tokens (5,368 authorized reads, 270 cross-tenant reads rejected); two-container Docker Compose same-ID isolation & token rotation (offline + scripted model).
- **Pending / opt-in in your environment**: npm registry publication is pending (install via GitHub preview `v0.1.0-dev.11` TGZ + SHA-256); real enterprise SSO/IdPs, live Dify and RAGFlow servers (run `npm run test:rag:live` once configured), and the paid official DeepSeek API (opt-in `npm run test:official` with server-side key; incurs usage cost) require target-environment validation. Untrusted third-party JS plugins still require container/OS isolation, egress policy, and recovery drills before handling customer data.

| Pre-Rollout Check | How to Run |
| --- | --- |
| [Export a workflow](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/workflow/) | Run the graph and export Node.js, Go, Python, or Java projects; extract and run `npm run quickstart` |
| [Check multiple plugins](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/) | Download the batch check kit, run `npm ci --ignore-scripts && npm start`, and review every pin before trusting ([CI workflow](.github/workflows/plugin-batch.yml)) |
| [Deploy privately](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/deploy/) | Launch the two-tenant Docker Compose pilot to verify same-ID isolation, cross-tenant denials, and read-only grants ([Runbook](docs/enterprise.md)) |

## Community, Governance & References

| Document | Purpose |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 5-layer architecture contract, module map, and engineering ADRs |
| [SECURITY.md](SECURITY.md) | Security policy, threat model boundaries, and private vulnerability disclosure |
| [docs/observability.md](docs/observability.md) | Operational HTTP probes (`/healthz`, `/readyz`, `/metrics`), OpenTelemetry, and Prometheus |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Developer setup, layer gate, security invariants, and PR checklist |
| [CHANGELOG.md](CHANGELOG.md) | Release history and preview changelog |
| [docs/live-evaluation.md](docs/live-evaluation.md) · [docs/production-checks.md](docs/production-checks.md) | Live model evaluation, load, and recovery verification records |

---

<p align="center">
  <strong>Independent Open-Source Project</strong> · <a href="LICENSE">MIT License</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/#downloads">Download Preview</a> ·
  <a href="README.md">中文首页</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/issues">Report an Issue</a>
</p>
