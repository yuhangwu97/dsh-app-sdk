# Architecture & Decision Records · 架构设计与关键决策 (ADRs)

[中文概览](#中文架构概览) · [Security Policy](../SECURITY.md) · [Contributing](../CONTRIBUTING.md) · [Layer Guard Script](../scripts/check-layers.mjs)

DSH App SDK organizes its entire TypeScript codebase into **five strict unidirectional layers** (`L0` through `L4`) plus **four root entrypoints**. Every internal dependency edge is verified automatically in CI by `npm run check:layers` (`scripts/check-layers.mjs`) with **zero runtime or type-only circular dependencies**.

---

## 1. Five-Layer Dependency Graph

Dependencies flow strictly downward (higher layers may depend on lower layers, never upward). The three `L2` domain pillars (`orchestration`, `knowledge`, `connectors`) are mutually isolated from one another, and within `L3`, `gateway` depends one-way on `governance` (`governance` never imports `gateway`).

![DSH App SDK — System Architecture Overview](assets/overview-architecture.svg)

![DSH App SDK — Zero-Trust Host Security Boundary & Multi-Language Gateway](assets/security-boundary.svg)

![DSH App SDK — 5-Layer Strict Unidirectional Architecture](assets/layers-architecture.svg)

```mermaid
flowchart TD
    subgraph Entrypoints["Root Entrypoints (src/*.ts — never imported internally)"]
        E_INDEX["src/index.ts (public SDK API)"]
        E_TEST["src/testing.ts (test helpers)"]
        E_NATIVE["src/native.ts (external native DSH re-export)"]
        E_CLI["src/cli.ts (dsh-app binary)"]
    end

    L4["L4: src/tooling/** (CLI, console, pilots, plugin manager, enterprise checks)"]

    subgraph L3["L3: Policy & External Boundary"]
        L3_GW["L3b: src/gateway/** (tenant gateway, HTTP API, OAuth introspection)"]
        L3_GOV["L3a: src/governance/** (audit, budget, cost, quota, memory, org)"]
    end

    subgraph L2["L2: Isolated Domain Pillars (no cross-pillar L2 imports)"]
        L2_ORCH["L2a: src/orchestration/** (workflow, DAG, team, checkpoint, durable)"]
        L2_KNOW["L2b: src/knowledge/** (retrieval, answer, chunking, sync, adapters)"]
        L2_CONN["L2c: src/connectors/** (OpenAPI, Feishu, Gitea, Postgres view)"]
    end

    L1["L1: src/runtime/** (agent, runner, bridge, tool, model, MCP, Skills, DSH plugins)"]
    L0["L0: src/contracts/** (errors, principal, tool, model, knowledge, storage, gateway, trace)"]

    E_CLI --> L4
    E_INDEX --> L4
    E_INDEX --> L3_GW
    E_INDEX --> L3_GOV
    E_INDEX --> L2_ORCH
    E_INDEX --> L2_KNOW
    E_INDEX --> L2_CONN
    E_INDEX --> L1
    E_INDEX --> L0
    E_TEST --> L1
    E_TEST --> L0

    L4 --> L3_GW
    L4 --> L3_GOV
    L4 --> L2_ORCH
    L4 --> L2_KNOW
    L4 --> L2_CONN
    L4 --> L1
    L4 --> L0

    L3_GW --> L3_GOV
    L3_GW --> L2_ORCH
    L3_GW --> L2_KNOW
    L3_GW --> L2_CONN
    L3_GW --> L1
    L3_GW --> L0

    L3_GOV --> L2_ORCH
    L3_GOV --> L2_KNOW
    L3_GOV --> L2_CONN
    L3_GOV --> L1
    L3_GOV --> L0

    L2_ORCH --> L1
    L2_ORCH --> L0
    L2_KNOW --> L1
    L2_KNOW --> L0
    L2_CONN --> L1
    L2_CONN --> L0

    L1 --> L0
```

### Enforced Intra-Layer Isolation Rules

In addition to inter-layer boundaries, [`scripts/check-layers.mjs`](../scripts/check-layers.mjs) enforces two intra-layer invariants:

1. **`runner-isolation`:** [`src/runtime/runner.ts`](../src/runtime/runner.ts) must not import `runtime/dsh-plugin.ts`, `runtime/agent.ts`, or `runtime/plugin-loader.ts`, keeping the low-level child-process bridge isolated from high-level agent/plugin resolution.
2. **`knowledge-sync-no-adapters`:** [`src/knowledge/sync.ts`](../src/knowledge/sync.ts), [`src/knowledge/ingestion.ts`](../src/knowledge/ingestion.ts), and [`src/knowledge/sync-batch.ts`](../src/knowledge/sync-batch.ts) must not import `knowledge/adapters/**`, keeping sync/batch semantics storage-agnostic.

---

## 2. Exact Source Directory Map (119 Modules)

Verified against `node scripts/check-layers.mjs --json` (`119` files, `580` internal edges, `0` cycles, `0` violations):

| Layer / Zone | Directory / Files | Count | Responsibilities |
| --- | --- | ---: | --- |
| **Root Entrypoints** | [`src/index.ts`](../src/index.ts), [`src/testing.ts`](../src/testing.ts), [`src/native.ts`](../src/native.ts), [`src/cli.ts`](../src/cli.ts) | 4 | Public package surface (`@yuhangwu97/dsh-app-sdk`, `/testing`, `/native`) and `dsh-app` CLI entry. Never imported by internal modules. |
| **L0: `contracts`** | [`src/contracts/`](../src/contracts/index.ts): `errors.ts`, `gateway.ts`, `index.ts`, `knowledge.ts`, `model.ts`, `plugin.ts`, `principal.ts`, `storage.ts`, `tool.ts`, `trace.ts` | 10 | Pure domain types, `AppError` taxonomy, principal identity freezing, storage/knowledge/model/gateway interfaces, and `./contracts` barrel. Imports only `contracts`. |
| **L1: `runtime`** | [`src/runtime/`](../src/runtime/index.ts): `agent.ts`, `bridge.js`, `community-module.ts`, `dsh-plugin.ts`, `index.ts`, `mcp.ts`, `model.ts`, `plugin-loader.ts`, `plugin-source.ts`, `probe.ts`, `response-json.ts`, `runner.ts`, `script-frames.ts`, `skills.ts`, `tool.ts`, `trace.ts`, `usage.ts` | 17 | DeepSeek Harness child-process execution, loopback credential bridge, strict Zod `tool()` wrapper, model transport, MCP/Skills/DSH plugin loading, traces, token usage, and `./runtime` barrel. |
| **L2a: `orchestration`** | [`src/orchestration/`](../src/orchestration/index.ts): `checkpoint.ts`, `dag.ts`, `durable.ts`, `index.ts`, `team.ts`, `workflow.ts` | 6 | Sequential workflows, bounded parallel DAGs, multi-agent team delegation, single-step approval checkpoints, durable receipt-reconciled workflows, and `./orchestration` barrel. |
| **L2b: `knowledge`** | [`src/knowledge/`](../src/knowledge/index.ts): `answer.ts`, `chunking.ts`, `document-office.ts`, `documents.ts`, `index.ts`, `ingestion.ts`, `retrieval.ts`, `sync-batch.ts`, `sync.ts`<br>Adapters (`src/knowledge/adapters/`): `memory.ts`, `postgres-schema.ts`, `postgres.ts`, `rag.ts` | 13 | Markdown/Office document parsing, chunking, retrieval, citation-checked Q&A (`askKnowledge`), idempotent sync & batch persistence, `./knowledge` & `./postgres` barrels, plus memory, PostgreSQL/pgvector, and Dify/RAGFlow adapters. |
| **L2c: `connectors`** | [`src/connectors/`](../src/connectors/index.ts): `base.ts`, `directory.ts`, `feishu.ts`, `gitea.ts`, `index.ts`, `openapi.ts`, `postgres-view.ts` | 7 | Read-only enterprise system connectors and connector directory with scoped access checks for OpenAPI specs, Feishu, Gitea, and PostgreSQL views. |
| **L3a: `governance`** | [`src/governance/`](../src/governance/index.ts): `audit.ts`, `budget.ts`, `cost.ts`, `governance.ts`, `index.ts`, `memory.ts`, `organization.ts`, `otel.ts`, `quota.ts`, `usage-monitor.ts` | 10 | Append-only audit journal, tenant quotas, cost estimation, spend budgets, usage threshold monitoring, organization grant policies, knowledge governance, versioned conversation memory, OpenTelemetry/Prometheus observability (`otel.ts`), and `./governance` barrel. |
| **L3b: `gateway`** | [`src/gateway/`](../src/gateway/index.ts): `http.ts`, `index.ts`, `introspection.ts`, `tenant.ts` | 4 | Multi-tenant runtime boundary (`createTenantGateway`), strict HTTP/SSE gateway (`createHttpHandler`) with `/healthz`, `/readyz`, `/metrics` serving Go/Python/HTTP clients, OAuth2 token introspection, and `./gateway` barrel. |
| **L4: `tooling`** | [`src/tooling/`](../src/tooling/index.ts): `cli.ts`, `index.ts`, `pilots.ts`, `templates.ts`<br>`console/` (23): `connectors.ts`, `console.ts`, `cost.ts`, `exchange.ts`, `expressions.ts`, `extensions.ts`, `http.ts`, `imports.ts`, `invocation.ts`, `keys.ts`, `library.ts`, `model-gateway.ts`, `onboarding.ts`, `operations.ts`, `published.ts`, `queue.ts`, `recovery.ts`, `runs.ts`, `schedules.ts`, `sso.ts`, `studio.ts`, `vectors.ts`, `webhooks.ts`<br>`enterprise/` (7): `production-access.ts`, `production-billing.ts`, `production-model.ts`, `production-reliability.ts`, `production.ts`, `report.ts`, `verify.ts`<br>`plugins/` (14): `batch.ts`, `call.ts`, `catalog.ts`, `cli.ts`, `community-install.ts`, `community-search.ts`, `directory.ts`, `github-search.ts`, `github-source.ts`, `install.ts`, `market-page.ts`, `market-view.ts`, `market.ts`, `scaffold.ts` | 48 | `dsh-app` CLI, loopback tenant admin console & Studio backend, 9 industry pilot runners, starter project scaffolding, enterprise & six-target production verifiers, DSH plugin marketplace/installer, and `./tooling` barrel. |

---

## 3. Architectural Decision Records (ADRs)

### ADR-001: Host-Child Loopback Bridge for Credential Isolation

- **Status:** Accepted
- **References:** [`src/runtime/runner.ts`](../src/runtime/runner.ts), [`src/runtime/bridge.js`](../src/runtime/bridge.js), [`src/runtime/tool.ts`](../src/runtime/tool.ts)

#### Context
Enterprise agent applications must execute DeepSeek Harness (DSH) agent loops and optional DSH plugins while protecting upstream LLM API keys, database connection pools, host session tokens, and privileged business logic. Passing those credentials directly into the DSH runtime environment would expose secrets to any loaded plugin, debug log, or prompt-influenced tool call.

#### Decision
Run each DSH invocation as an isolated child process backed by an ephemeral per-run `127.0.0.1` HTTP bridge owned by the host process (implemented identically in TypeScript [`src/runtime/runner.ts`](../src/runtime/runner.ts), pure-stdlib Go [`clients/go/dsh_bridge.go`](../clients/go/dsh_bridge.go) `StartDSHBridge` / `RunWithDSHBridge`, and pure-stdlib Python [`clients/python/dsh_app_sdk/dsh_bridge.py`](../clients/python/dsh_app_sdk/dsh_bridge.py) `DSHBridgeServer`):
1. The host spawns DSH with a minimal environment (`HOME`, `PATH`, `TMPDIR`, ephemeral `APP_BRIDGE`, and per-run random UUID bearer tokens `APP_TOKEN` and `APP_MODEL_TOKEN`). Real model API keys, database pools, and user sessions never enter the child environment.
2. A generated `0600` `service.patch.yml` disables built-in `persistent-bash`, `persistent-pwsh`, `tool-fs`, and `tool-working-directory`, and injects [`src/runtime/bridge.js`](../src/runtime/bridge.js) as the thin tool proxy inside the child.
3. The host proxies model streaming calls (injecting the real upstream API key only on the host side) and verifies the advertised tool inventory (`checkToolInventory`) on turn 0.
4. Business tool calls travel back over `POST /invoke` to the host, where [`src/runtime/tool.ts`](../src/runtime/tool.ts) enforces `.strict()` Zod input parsing, host `authorize(principal, args)`, mid-flight `checkAccess()`, and bounded `<= 64,000`-byte Zod output validation.

#### References across languages
The same zero-dependency security invariants (bounded tool schemas, mid-flight `CheckAccess` / `check_access`, TOCTOU citation reloads, CAS durable checkpoints with `reconcileOnError`, and optional loopback DSH bridging) are available both **in-process** in pure-stdlib Go (`clients/go/`) and Python (`clients/python/`) with zero Node.js required, and over the shared **HTTP/SSE gateway** (`src/gateway/http.ts`). See [Client Compatibility](client-compatibility.md).

#### Consequences & Trade-offs
- **Positive:** Model keys, DB credentials, and host authorization code stay strictly inside the trusted host process; aborting a run immediately terminates the loopback bridge and prevents further tool dispatch.
- **Trade-off:** Adds per-run loopback IPC overhead and temporary workspace cleanup. Does **not** replace OS/container sandboxing for untrusted third-party JS plugins (see [`SECURITY.md`](../SECURITY.md) and [`docs/isolation-check.md`](isolation-check.md)).

---

### ADR-002: Multi-Point TOCTOU Re-Authorization & Citation Reload

- **Status:** Accepted
- **References:** [`src/gateway/tenant.ts`](../src/gateway/tenant.ts), [`src/knowledge/answer.ts`](../src/knowledge/answer.ts), [`docs/answer-validation.md`](answer-validation.md), [`docs/enterprise-identity.md`](enterprise-identity.md)

#### Context
LLM inference, tool calls, and answer validation are asynchronous operations lasting seconds. In enterprise systems, an employee's OAuth token can be revoked, their department role removed, or a confidential policy document edited/restricted *while* a request is already in flight. Checking authorization only at HTTP ingress creates a classic Time-of-Check to Time-of-Use (TOCTOU) window.

#### Decision
Treat authorization and evidence validity as continuous invariants across the full request lifecycle:
1. `createTenantGateway` invokes `checkSession()` (re-running `authenticate` / `authenticateForOperation`, `authorizeOperation`, and team guards) at admission, before and after quota consumption, before and after every model call and tool invocation (via `checkAccess`), before and after memory writes, and even after audit journal commit before returning a response.
2. `askKnowledge` snapshots `{ id, revision, text }` for every retrieved passage and calls `knowledge.reload(ids, principal)` (or re-runs `search`) after model generation and again after `validateAnswer`. `assertSources` verifies **every passage the model saw** — including uncited passages — so a revoked or mutated passage cannot silently influence a returned answer.
3. Any lookup failure or revocation maps to `DENIED` or `INSUFFICIENT_EVIDENCE` without leaking backend exception details.

#### Consequences & Trade-offs
- **Positive:** Closes mid-flight revocation and stale-evidence races across chat, Q&A, teams, and sync workflows.
- **Trade-off:** Host `authenticate`, `authorizeOperation`, and `validateAnswer` callbacks are invoked multiple times per request and therefore **must be side-effect free and fast** (or backed by low-latency introspection/directory checks).

---

### ADR-003: PostgreSQL `FORCE ROW LEVEL SECURITY` with Purpose-Split Unprivileged Logins

- **Status:** Accepted
- **References:** [`src/knowledge/adapters/postgres-schema.ts`](../src/knowledge/adapters/postgres-schema.ts), [`src/knowledge/adapters/postgres.ts`](../src/knowledge/adapters/postgres.ts), [`docs/postgres.md`](postgres.md), [`docs/knowledge-scale.md`](knowledge-scale.md)

#### Context
Multi-tenant AI applications commonly rely on application-level `WHERE tenant = $1` filters over a single shared privileged database role. One missing predicate, SQL bug, or misrouted connection pool can silently expose another tenant's documents or approval records.

#### Decision
Push tenant and role isolation into PostgreSQL itself via `ENABLE` + `FORCE ROW LEVEL SECURITY`:
1. [`postgresSchema`](../src/knowledge/adapters/postgres-schema.ts) creates a fixed `dsh_app` schema (applied once by a DBA; the SDK never runs migrations at startup) with `dsh_app.bindings(login, tenant, purpose)` restricting `purpose` to `'read' | 'ingest' | 'workflow'`.
2. Every data table (`dsh_app.passages`, `dsh_app.checkpoints`, and optional `dsh_app.passage_terms`) enforces `FORCE ROW LEVEL SECURITY` policies keyed off `session_user` and `dsh_app.bindings`, and asserts `session_user = current_user`.
3. Applications supply separate unprivileged `pg.Pool` instances per tenant and purpose (`read`, `ingest`, `workflow`). Shared logins using `SET ROLE`, table owners, superusers, and `BYPASSRLS` roles are explicitly unsupported.
4. For `read` transactions, the host sets transaction-local `dsh_app.reader` so PostgreSQL evaluates per-document `readers` ACLs directly inside the query plan (including the optional `passage_terms` inverted index).

#### Consequences & Trade-offs
- **Positive:** Defense-in-depth at the database engine layer — a search service holding only the `read` pool cannot write passages, read workflow checkpoints, or query another tenant's rows even if application code has a bug.
- **Trade-off:** Requires distinct database logins/pools per `(tenant, purpose)` and transaction-preserving connection pooling (no cross-role multiplexing via `SET ROLE`).

---

### ADR-004: Receipt-Reconciled Durable Workflows vs Automatic Retry

- **Status:** Accepted
- **References:** [`src/orchestration/durable.ts`](../src/orchestration/durable.ts), [`src/orchestration/checkpoint.ts`](../src/orchestration/checkpoint.ts), [`docs/durable.md`](durable.md), [`docs/sync.md`](sync.md)

#### Context
Enterprise agent workflows trigger real-world side effects (refunds, shipping labels, payment charges, ERP writes) after human approval. Between sending a downstream write and persisting the workflow result, a process can crash, lose network connectivity, or time out. Automatic retries or automatic lease takeovers on ambiguous failures cause duplicate charges and irreversible double execution.

#### Decision
Make state transitions atomic and make recovery explicit rather than automatic:
1. Every transition in `durableWorkflow` and `approvalCheckpoint` uses atomic compare-and-swap (CAS) persistence; only one worker can claim execution of a step.
2. There is **no automatic takeover** of `running` steps and **no automatic retry** of failed steps. Only steps explicitly declared `{ idempotent: true }` may be retried via an explicit `retry(runId, owner, { step, attempt })` call targeting that exact failed attempt, reusing a stable `idempotencyKey`.
3. For steps where a downstream write may commit despite a timeout or malformed response, configuring `reconcileOnError: true` with a read-only `readReceipt(ctx)` callback keeps the step in `running` state on error. Even an idempotent step cannot be retried until an authorized operator confirms the worker has stopped and runs `reconcile(runId, owner, { step, attempt })` against an authoritative downstream receipt.
4. Owner and prior reviewer authorization predicates are re-verified across restarts and around reconciliation.

#### Consequences & Trade-offs
- **Positive:** Eliminates silent double-execution of non-idempotent financial/business mutations across crashes and worker restarts.
- **Trade-off:** Operators and host services must implement authoritative downstream receipt lookups and explicit reconciliation procedures for stranded `running` steps (as well as resumable sync batches in [`docs/sync.md`](sync.md)).

---

### ADR-005: Automated Zero-Cycle 5-Layer Architecture Gate (`scripts/check-layers.mjs`)

- **Status:** Accepted
- **References:** [`scripts/check-layers.mjs`](../scripts/check-layers.mjs), [`test/layers.test.mjs`](../test/layers.test.mjs), [`.github/workflows/sdk.yml`](../.github/workflows/sdk.yml)

#### Context
As an SDK grows to ~90 modules spanning runtime bridges, RAG pipelines, connectors, governance, HTTP gateways, and CLI tooling, undocumented conventions drift rapidly. Flat `src/` layouts accumulate hidden cross-pillar coupling and circular imports that break tree-shaking, complicate security audits, and prevent clean modular subpath exports.

#### Decision
Enforce the 5-layer dependency matrix mechanically with a zero-dependency static verifier (`scripts/check-layers.mjs`) run as a mandatory CI gate (`npm run check:layers`):
1. Uses a custom zero-dependency TypeScript/ESM lexer and import parser (no third-party AST dependencies) to extract static `import`, `export ... from`, dynamic `import()`, and `import('...').Type` edges.
2. Classifies every file under `src/` into one of the 8 layer directories or 4 allowed root entrypoints; rejects unclassified or loose root files and unresolved relative imports.
3. Fails with exit code `1` on any upward layer violation, cross-pillar `L2` import, `governance -> gateway` edge, forbidden intra-layer edge (`runner-isolation`, `knowledge-sync-no-adapters`), or circular dependency (both runtime cycles and `import type` cycles).
4. Verified itself by unit tests in [`test/layers.test.mjs`](../test/layers.test.mjs) and executed before `npm test` on every PR in [`.github/workflows/sdk.yml`](../.github/workflows/sdk.yml).

#### Consequences & Trade-offs
- **Positive:** Guarantees architectural integrity continuously with sub-second execution and zero added npm supply-chain risk; makes security boundary reviews predictable because lower layers can never pull in gateway or CLI code.
- **Trade-off:** New modules must be placed in the right layer and shared types must live in `L0: src/contracts/**` rather than taking shortcuts across sibling pillars.

---

## 中文架构概览

DSH App SDK 将全部 119 个源码模块划分为 **5 层严格单向依赖架构**（`L0`–`L4`）与 **4 个根入口文件**，并通过零依赖静态守卫 [`scripts/check-layers.mjs`](../scripts/check-layers.mjs)（`npm run check:layers`）在 CI 中强制保障 **580 条内部导入、0 跨层违规、0 运行时循环依赖、0 类型循环依赖**：

1. **五层分层契约：**
   - **L0 `src/contracts/**`（10 文件）：** 纯类型契约、`AppError` 固定错误码、主体身份与存储/网关接口，仅依赖自身。
   - **L1 `src/runtime/**`（17 文件）：** DSH 子进程运行器、本地回环凭据桥接、严格 Zod `tool()` 边界、模型适配、MCP/Skills/插件加载与 trace/usage 统计。
   - **L2 并行领域支柱（互不交叉导入）：** `orchestration`（6 文件：工作流/DAG/Team/审批/持久化流程）、`knowledge`（13 文件：文档解析、检索、引用校验问答、批次同步及 Memory/PostgreSQL/RAG 适配器）、`connectors`（7 文件：连接器目录与 OpenAPI/飞书/Gitea/PostgreSQL 视图只读连接器）。
   - **L3 治理与网关边界：** `governance`（10 文件：审计、配额、成本、预算、组织授权、会话记忆、OTel/Prometheus 可观测性；**严禁**导入 `gateway`）与 `gateway`（4 文件：多租户网关、HTTP/SSE 网关、OAuth 自省；单向依赖 `governance`）。
   - **L4 `src/tooling/**`（48 文件）：** `dsh-app` CLI、租户管理控制台与 Studio 后端、9 个行业试点、脚手架模板、企业与六项生产验收器以及插件市场管理。
   - **4 个根入口：** `src/index.ts`、`src/testing.ts`、`src/native.ts`、`src/cli.ts`（禁止被任何内部模块反向导入）。
2. **五大核心工程决策（ADR）：**
   - **ADR-001 宿主-子进程回环桥接与三语言进程内对等：** 真实模型 API Key、数据库连接池、会话与业务工具执行留在宿主进程；子进程仅持单次随机回环令牌，且自动禁用 DSH 内置 shell/文件系统工具并校验首轮工具清单。该安全模型与工具/知识/持久化审批契约现已在 TypeScript、纯标准库 Go（`clients/go/`，`StartDSHBridge`）与纯标准库 Python（`clients/python/`，`DSHBridgeServer`）三语言进程内模式下对等实现，同时完整保留统一 HTTP/SSE 网关模式。
   - **ADR-002 全链路多点 TOCTOU 重验与引用重载：** 在准入、配额、模型调用、工具执行、记忆落盘、审计提交及答案校验前后持续复核身份与操作权限；问答输出前通过 `reload` + `assertSources` 对模型见过的所有段落（含未引用段落）逐一校验版本与正文。
   - **ADR-003 PostgreSQL `FORCE ROW LEVEL SECURITY` 与按用途拆分非特权账号：** 每个租户拆分为 `read` / `ingest` / `workflow` 三个非特权登录账号并绑定 `dsh_app.bindings`，数据库引擎层强制执行行级安全，禁止共享账号 `SET ROLE` 与 `BYPASSRLS`。
   - **ADR-004 基于下游回执对账的持久化工作流：** 采用原子 CAS 状态转移，绝不自动接管 `running` 或自动重试非幂等步骤；启用 `reconcileOnError: true` 后，超时/模糊失败保留在 `running`，待操作员确认原进程停止后按权威回执显式 `reconcile`。
   - **ADR-005 零依赖自动化分层守卫：** 用纯 Node.js 静态词法与导入分析器在每次 PR 上校验 5 层矩阵、2 条层内隔离规则（`runner-isolation`、`knowledge-sync-no-adapters`）和零循环依赖。
