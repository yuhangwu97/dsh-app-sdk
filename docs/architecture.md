# Architecture & Decision Records · 架构设计与关键决策 (ADRs)

[中文概览](#中文架构概览) · [Security Policy](../SECURITY.md) · [Contributing](../CONTRIBUTING.md) · [Layer Guard Script](../scripts/check-layers.mjs)

DSH App SDK organizes its entire TypeScript codebase into **five strict unidirectional layers** (`L0` through `L4`) plus **four root entrypoints**. Every internal dependency edge is verified automatically in CI by `npm run check:layers` (`scripts/check-layers.mjs`) with **zero runtime or type-only circular dependencies**.

Two boundaries keep the package surface and the upstream dependency contained: the root entrypoint `src/index.ts` exports the curated 1.0 surface (18 runtime values; everything else lives on a subpath barrel) and may not import `tooling/**` or `knowledge/adapters/postgres*`, and `@deepseek-ai/*` bare imports are allowed only from [`src/runtime/dsh-adapter/**`](../src/runtime/dsh-adapter/index.ts) and the root [`src/native.ts`](../src/native.ts) entrypoint.

From `0.12.0`, Studio (the admin console, connector design, model gateway/ledgers, queues/schedules/webhooks and enterprise/production verifiers) is a **sibling package**, [`@yuhangwu97/dsh-app-studio`](studio-package.md), built from `studio/`. `studio/src/**` is outside the `src/` layer guard; it consumes core layers through the sibling-only `@yuhangwu97/dsh-app-sdk/internal/<path>.js` bridge — an explicit whitelist of 44 `package.json` `exports` entries (no `./internal/*` wildcard) — and core `src/` never statically imports Studio.

---

## 1. Five-Layer Dependency Graph

Dependencies flow strictly downward (higher layers may depend on lower layers, never upward). The three `L2` domain pillars (`orchestration`, `knowledge`, `connectors`) are mutually isolated from one another, and within `L3`, `gateway` depends one-way on `governance` (`governance` never imports `gateway`). The capability layer (`capabilities`, `L3c`) uses only `contracts`, `runtime`, `connectors` and itself; it never imports `gateway` or `tooling`.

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

    L4["L4: src/tooling/** (CLI, plugin manager, migration, templates, pilots, debugger, plugin verification/report)"]
    STUDIO["studio/** (sibling package @yuhangwu97/dsh-app-studio: console, enterprise checks, workbench)"]
    PLUGINKIT["plugin-kit/** (sibling package @yuhangwu97/dsh-app-plugin-kit: dsh-plugin CLI, badge, matrix)"]

    subgraph L3["L3: Policy & External Boundary"]
        L3_GW["L3b: src/gateway/** (tenant gateway, HTTP API, OAuth introspection)"]
        L3_GOV["L3a: src/governance/** (audit, budget, cost, quota, memory, org)"]
        L3_CAP["L3c: src/capabilities/** (native web/notify packs, DSH plugin adoption)"]
    end

    subgraph L2["L2: Isolated Domain Pillars (no cross-pillar L2 imports)"]
        L2_ORCH["L2a: src/orchestration/** (workflow, DAG, team, checkpoint, durable)"]
        L2_KNOW["L2b: src/knowledge/** (retrieval, answer, chunking, sync, adapters)"]
        L2_CONN["L2c: src/connectors/** (OpenAPI, Feishu, Gitea, Postgres view)"]
    end

    L1["L1: src/runtime/** (agent, runner, dsh-adapter, tool, model, MCP, Skills, DSH plugins)"]
    L0["L0: src/contracts/** (errors, principal, tool, model, knowledge, storage, gateway, trace)"]

    E_CLI --> L4
    E_CLI -. dynamic import .-> STUDIO
    PLUGINKIT --> L4
    STUDIO --> L3_GW
    STUDIO --> L3_GOV
    STUDIO --> L2_ORCH
    STUDIO --> L2_KNOW
    STUDIO --> L2_CONN
    STUDIO --> L3_CAP
    STUDIO --> L1
    STUDIO --> L0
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
    L4 --> L3_CAP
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

    L3_CAP --> L2_CONN
    L3_CAP --> L1
    L3_CAP --> L0

    L2_ORCH --> L1
    L2_ORCH --> L0
    L2_KNOW --> L1
    L2_KNOW --> L0
    L2_CONN --> L1
    L2_CONN --> L0

    L1 --> L0
```

### Enforced Additional Rules

In addition to inter-layer boundaries, [`scripts/check-layers.mjs`](../scripts/check-layers.mjs) enforces these invariants:

1. **`runner-isolation`:** [`src/runtime/runner.ts`](../src/runtime/runner.ts) must not import `runtime/dsh-plugin.ts`, `runtime/agent.ts`, or `runtime/plugin-loader.ts`, keeping the low-level child-process bridge isolated from high-level agent/plugin resolution.
2. **`knowledge-sync-no-adapters`:** [`src/knowledge/sync.ts`](../src/knowledge/sync.ts), [`src/knowledge/ingestion.ts`](../src/knowledge/ingestion.ts), and [`src/knowledge/sync-batch.ts`](../src/knowledge/sync-batch.ts) must not import `knowledge/adapters/**`, keeping sync/batch semantics storage-agnostic.
3. **`root-entry-no-tooling-or-postgres`:** [`src/index.ts`](../src/index.ts) must not import `tooling/**` or `knowledge/adapters/postgres*`. CLI, console, plugin-market and PostgreSQL helpers are exported from the `./tooling` and `./postgres` subpaths instead.
4. **`deepseek-ai-import-boundary`:** `@deepseek-ai/*` bare imports are allowed only from `src/runtime/dsh-adapter/**` and the root `src/native.ts` entrypoint. All runtime, boot, plugin-market, tools, web and credentials resolution is wrapped by the adapter modules under [`src/runtime/dsh-adapter/`](../src/runtime/dsh-adapter/index.ts), so upstream DSH changes stay in one directory.

These rules are enforced over `src/**`. The sibling `studio/` package is not scanned by `check-layers`; it reaches core through the 44 whitelisted `@yuhangwu97/dsh-app-sdk/internal/<path>.js` export entries (no wildcard), and core `src/` must not import `studio/**`. The sibling `plugin-kit/` package is also outside the guard: it uses only core public exports (root and `/tooling` plugin verification/report helpers), and core `src/` must not import `plugin-kit/**`. See [Studio package boundary](#studio-package-boundary) and [Plugin-kit package boundary](#plugin-kit-package-boundary).

---

## 2. Source Directory Map (231 Modules)

Verified against `node scripts/check-layers.mjs --json` (`231` files, `1062` internal edges, `0` cycles, `0` violations). Counts below cover core `src/` only and are measured on `main`; rerun the command for the current tree. Sibling packages live in `studio/src/`, `plugin-kit/src/`, `guardrails/src/`, and `dsh-runtime/`, all outside the core `src/` layer guard.

| Layer / Zone | Directory / Files | Count | Responsibilities |
| --- | --- | ---: | --- |
| **Root Entrypoints** | [`src/index.ts`](../src/index.ts), [`src/testing.ts`](../src/testing.ts), [`src/native.ts`](../src/native.ts), [`src/cli.ts`](../src/cli.ts) | 4 | Public package surface (`@yuhangwu97/dsh-app-sdk` with 18 runtime values, `/testing`, `/native`, `/capabilities`, `./package.json`, and the sibling-only whitelist of 44 `./internal/<path>.js` entries; 61 `exports` entries total) and `dsh-app` CLI entry. Never imported by internal modules. |
| **L0: `contracts`** | [`src/contracts/`](../src/contracts/index.ts): `app.ts`, `client-events.ts`, `errors.ts`, `gateway.ts`, `inbox.ts`, `index.ts`, `knowledge.ts`, `model.ts`, `plugin.ts`, `principal.ts`, `questions.ts`, `resources.ts`, `storage.ts`, `tool.ts`, `trace.ts` | 15 | Pure domain types, `DshError` (`AppError` alias) taxonomy with hints/docs/retry/status defaults, principal identity freezing, storage/knowledge/model/plugin/gateway/inbox interfaces, and `./contracts` barrel. Imports only `contracts`. |
| **L1: `runtime`** | [`src/runtime/`](../src/runtime/index.ts): 29 top-level modules (`agent.ts`, `runner.ts`, `tool.ts`, `model.ts`, `mcp.ts`, `skills.ts`, `extensions.ts`, `cassette.ts`, `dsh-plugin.ts`, `plugin-loader.ts`, `plugin-source.ts`, `plugin-worker.ts`, `plugin-worker-core.ts`, `probe.ts`, `structured.ts`, `trace.ts`, `usage.ts`, ...)<br>Adapter ([`src/runtime/dsh-adapter/`](../src/runtime/dsh-adapter/index.ts), 11): `boot.ts`, `bridge.js`, `credentials.ts`, `dependencies.ts`, `index.ts`, `market.ts`, `packages.ts`, `runtime.ts`, `tools.ts`, `versions.ts`, `web.ts` | 40 | DeepSeek Harness child-process execution, loopback credential bridge, strict Zod `tool()` wrapper, model transport, MCP/Skills/DSH plugin loading, extensions, structured output, cassette record/replay, traces, token usage, and `./runtime` barrel. `dsh-adapter/` is the only production directory (plus `src/native.ts`) allowed to import `@deepseek-ai/*`. |
| **L2a: `orchestration`** | [`src/orchestration/`](../src/orchestration/index.ts): `checkpoint.ts`, `dag.ts`, `durable.ts`, `index.ts`, `team.ts`, `tool-approval.ts`, `workflow.ts` | 7 | Fluent workflows (`workflow()` in-process and `workflow({ durable })` durable mode), bounded parallel DAGs (advanced), multi-agent team delegation, single-step approval checkpoints, durable receipt-reconciled workflows, tool-approval policy, and `./orchestration` barrel. |
| **L2b: `knowledge`** | [`src/knowledge/`](../src/knowledge/index.ts): `answer.ts`, `chunking.ts`, `document-office.ts`, `documents.ts`, `evidence.ts`, `index.ts`, `ingestion.ts`, `retrieval.ts`, `sync-batch.ts`, `sync.ts`<br>Adapters (`src/knowledge/adapters/`, 6): `memory.ts`, `postgres-ha.ts`, `postgres-patroni.ts`, `postgres-schema.ts`, `postgres.ts`, `rag.ts` | 16 | Markdown/Office document parsing, chunking, retrieval, citation-checked Q&A (`askKnowledge`), evidence checks, idempotent sync & batch persistence, `./knowledge` & `./postgres` barrels, plus memory, PostgreSQL/pgvector, and Dify/RAGFlow adapters. |
| **L2c: `connectors`** | [`src/connectors/`](../src/connectors/index.ts): `base.ts`, `business.ts`, `business-catalog.ts`, `business-http.ts`, `define-connector.ts`, `directory.ts`, `expense.ts`, `features.ts`, `feishu.ts`, `gitea.ts`, `http-plan.ts`, `index.ts`, `mapped.ts`, `notify.ts`, `openapi.ts`, `order.ts`, `postgres-view.ts`, `receipt-connector.ts`, `web.ts` | 19 | Read-only enterprise-system connectors, business operation catalog and receipt connector, OpenAPI/Feishu/Gitea/PostgreSQL-view adapters, and connector directory with scoped access checks. |
| **L3c: `capabilities`** | [`src/capabilities/`](../src/capabilities/index.ts): `approval.ts`, `audit.ts`, `cli.ts`, `dsh-plugin.ts`, `index.ts`, `memory-store.ts`, `memory.ts`, `policy-store.ts`, `policy.ts`, `postgres.ts`, `quota-postgres.ts`, `quota.ts`, `registry.ts`, `schema.ts`, `types.ts`, `version.ts`, `web-provider.ts` | 17 | Thin capability layer: contracts/policy (`dsh.capabilities.json`), runtime/router (`createCapabilityRuntime`), native read-only `web` provider, warm DSH plugin adoption provider (`dshPluginProvider`/`createPluginWorker`), `dsh-app capabilities` CLI (`list|tools|call|enable|disable`). Imports `contracts`/`runtime`/`connectors`/`capabilities` only; never `gateway`/`tooling`. |
| **L3a: `governance`** | [`src/governance/`](../src/governance/index.ts): `audit.ts`, `budget.ts`, `cost.ts`, `governance.ts`, `index.ts`, `memory.ts`, `model-observation-journal.ts`, `office-identity.ts`, `organization.ts`, `otel.ts`, `postgres-bill-schema.ts`, `postgres-model-cost.ts`, `postgres-model-schema.ts`, `postgres-settlement.ts`, `quota.ts`, `resources.ts`, `usage-monitor.ts` | 17 | Append-only audit journal, tenant quotas, cost estimation, spend budgets, usage threshold monitoring, organization grant policies, knowledge governance, model cost ledgers and settlement, versioned conversation memory, office identity, OpenTelemetry/Prometheus observability, and `./governance` barrel. |
| **L3b: `gateway`** | [`src/gateway/`](../src/gateway/index.ts): app factory (`app.ts`, `app-core.ts`, `app-events.ts`, `composed.ts`, `presets.ts`), HTTP/SSE (`http.ts`, `stream.ts`), tenant gateway and introspection, conversations/inbox/tasks (`conversations.ts`, `office-inbox.ts`, `production-tasks.ts`), browser adapters (`client.ts`, `react.ts`, `vue.ts`, `vercel.ts`), production helpers, `index.ts`, `app-entry.ts` | 36 | Unified async app factory (`createApp` → `DshApp`), multi-tenant runtime boundary (`createTenantGateway`), strict HTTP/SSE gateway (`createHttpHandler`) with `/healthz`, `/readyz`, `/metrics`, OAuth2 token introspection, conversation/inbox/task services, browser client adapters, and `./gateway` / `./app` barrels. |
| **L4: `tooling`** | [`src/tooling/`](../src/tooling/index.ts): 15 top-level modules (`cli.ts`, `index.ts`, `migrate.ts`, `migrate-map.ts`, `ecosystem.ts`, `extensions-file.ts`, `mcp-add.ts`, `pilots.ts`, `templates.ts`, `debug.ts`, `debug-ui.ts`, `openapi.ts`, `openapi-ui.ts`, `business-openapi.ts`, `test.ts`)<br>`plugins/` (15): catalog, search, install, call, batch, market, scaffold, verification/report engine (`verify.ts`) | 30 | `dsh-app` CLI (including `capabilities`, implemented in `src/capabilities/cli.ts`), migration codemod, ecosystem commands (`add plugin`, `add skill`, `add mcp`), test-runner discovery (`dsh-app test`), starter templates, DSH plugin marketplace/installer, plugin verification/report helpers (`verifyPluginManifest`, `pluginReport`, `pluginReportMarkdown`, ... shared with `dsh-plugin`), pilots, local debugger, and `./tooling` barrel. Console and enterprise verification moved to the sibling Studio package in `0.12.0`. |

### Studio package boundary

Studio is a sibling package under `studio/`, not an L4 module:

| Item | Detail |
| --- | --- |
| Package | `@yuhangwu97/dsh-app-studio` `0.14.0`, root exports from `studio/src/index.ts` plus `./package.json`; ships `dist`, `console`, `enterprise-web`, `README.md`, `LICENSE` |
| Sources | `studio/src/{console,enterprise}` (70 TypeScript files); console web assets in `studio/console/` and `studio/enterprise-web/`. The enterprise workbench vendors locally adapted MIT DSH client UI pieces (attribution in `studio/enterprise-web/THIRD_PARTY_NOTICES.md`, React notice in `NOTICE.txt`) and imports no `@deepseek-ai/*` packages at build time; the workbench build needs only esbuild, React and React DOM |
| Dependencies | Depends on `@yuhangwu97/dsh-app-sdk@0.14.0`; imports core modules only through the sibling-only whitelist of 44 `@yuhangwu97/dsh-app-sdk/internal/<path>.js` entries (no wildcard; not public API) |
| Direction | One-way Studio → core. Core `src/` never statically imports `studio/**`; the core CLI dynamically loads Studio for `console`, `verify --enterprise`, `verify --production`, `diagnose knowledge|knowledge-access` and `init enterprise`, failing with `NOT_CONFIGURED` and an install hint when Studio is absent |
| Build | `npm run build:studio` (`tsc -p studio/tsconfig.json`); `npm run build` builds core, Studio, plugin-kit and the workbench |

### Plugin-kit package boundary

The plugin-author/CI package is a second sibling package under `plugin-kit/`, not an L4 module:

| Item | Detail |
| --- | --- |
| Package | `@yuhangwu97/dsh-app-plugin-kit` `0.14.0`; root exports from `plugin-kit/src/index.ts` plus `./package.json`; `bin.dsh-plugin` → `dist/cli.js`; ships `dist`, `README.md`, `LICENSE` |
| Sources | `plugin-kit/src/{badge.ts, cli.ts, index.ts, matrix.ts}` (4 TypeScript files) |
| Dependencies | Depends on `@yuhangwu97/dsh-app-sdk@0.14.0` and uses only core public exports: root (`AppError`, `DshError`) and `/tooling` plugin verification/report helpers |
| Direction | One-way plugin-kit → core. Core `src/` never imports `plugin-kit/**`; the core `dsh-app plugins verify|report` commands call the shared `src/tooling/plugins/verify.ts` helpers directly and do not require plugin-kit |
| Build / tests | `npm run build:plugin-kit` (`tsc -p plugin-kit/tsconfig.json`); root devDependency `file:./plugin-kit`; `test/plugin-kit.test.mjs`; demos and generated reports/badges/matrix in `examples/plugin-kit/` |

`test/layers.test.mjs` / `scripts/check-layers.mjs` cover `src/**` only; the sibling package boundaries are documented in [Studio package](studio-package.md), [Plugin kit](plugin-kit.md), [Migration 0.12 → 1.0](migration-0.12-to-1.0.md#studio-package-migration) and [Migration 0.12 → 1.0 — Plugin kit package](migration-0.12-to-1.0.md#plugin-kit-package).

---

## 3. Architectural Decision Records (ADRs)

### ADR-001: Host-Child Loopback Bridge for Credential Isolation

- **Status:** Accepted
- **References:** [`src/runtime/runner.ts`](../src/runtime/runner.ts), [`src/runtime/dsh-adapter/bridge.js`](../src/runtime/dsh-adapter/bridge.js), [`src/runtime/tool.ts`](../src/runtime/tool.ts)

#### Context
Enterprise agent applications must execute DeepSeek Harness (DSH) agent loops and optional DSH plugins while protecting upstream LLM API keys, database connection pools, host session tokens, and privileged business logic. Passing those credentials directly into the DSH runtime environment would expose secrets to any loaded plugin, debug log, or prompt-influenced tool call.

#### Decision
Run each DSH invocation as an isolated child process backed by an ephemeral per-run `127.0.0.1` HTTP bridge owned by the host process (implemented identically in TypeScript [`src/runtime/runner.ts`](../src/runtime/runner.ts), pure-stdlib Go [`clients/go/dsh_bridge.go`](../clients/go/dsh_bridge.go) `StartDSHBridge` / `RunWithDSHBridge`, and pure-stdlib Python [`clients/python/dsh_app_sdk/dsh_bridge.py`](../clients/python/dsh_app_sdk/dsh_bridge.py) `DSHBridgeServer`):
1. The host spawns DSH with a minimal environment (`HOME`, `PATH`, `TMPDIR`, ephemeral `APP_BRIDGE`, and per-run random UUID bearer tokens `APP_TOKEN` and `APP_MODEL_TOKEN`). Real model API keys, database pools, and user sessions never enter the child environment.
2. A generated `0600` `service.patch.yml` disables built-in `persistent-bash`, `persistent-pwsh`, `tool-fs`, and `tool-working-directory`, and injects [`src/runtime/dsh-adapter/bridge.js`](../src/runtime/dsh-adapter/bridge.js) as the thin tool proxy inside the child. All `@deepseek-ai/*` resolution lives in [`src/runtime/dsh-adapter/`](../src/runtime/dsh-adapter/index.ts) (plus `src/native.ts`), gate-enforced by `deepseek-ai-import-boundary`.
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
As an SDK grows to ~203 core modules spanning runtime bridges, RAG pipelines, connectors, governance, capabilities, HTTP gateways, and CLI tooling—with Studio split into the sibling `studio/` package—undocumented conventions drift rapidly. Flat `src/` layouts accumulate hidden cross-pillar coupling and circular imports that break tree-shaking, complicate security audits, and prevent clean modular subpath exports.

#### Decision
Enforce the 5-layer dependency matrix mechanically with a zero-dependency static verifier (`scripts/check-layers.mjs`) run as a mandatory CI gate (`npm run check:layers`):
1. Uses a custom zero-dependency TypeScript/ESM lexer and import parser (no third-party AST dependencies) to extract static `import`, `export ... from`, dynamic `import()`, `import('...').Type`, and CommonJS `require()` / `createRequire(...)()` / `import = require()` edges, including template/computed, string-concatenation, conditional and const-resolved specifiers. Unresolved dynamic specifiers fail with reason `dynamic` unless the file is in the allowlist (`runtime/dsh-adapter/**`, `tooling/debug.ts`).
2. Classifies every file under `src/` into one of the 9 layer directories or 4 allowed root entrypoints; rejects unclassified or loose root files and unresolved relative imports.
3. Fails with exit code `1` on any upward layer violation, cross-pillar `L2` import, `governance -> gateway` edge, intra-layer/forbidden edge (`runner-isolation`, `knowledge-sync-no-adapters`, `root-entry-no-tooling-or-postgres`), prohibited `@deepseek-ai/*` bare import (`deepseek-ai-import-boundary`), unresolved dynamic specifier outside the allowlist, or circular dependency (both runtime cycles and `import type` cycles).
4. Verified itself by unit tests in [`test/layers.test.mjs`](../test/layers.test.mjs) and executed before `npm test` on every PR in [`.github/workflows/sdk.yml`](../.github/workflows/sdk.yml).

#### Consequences & Trade-offs
- **Positive:** Guarantees architectural integrity continuously with sub-second execution and zero added npm supply-chain risk; makes security boundary reviews predictable because lower layers can never pull in gateway or CLI code.
- **Trade-off:** New modules must be placed in the right layer and shared types must live in `L0: src/contracts/**` rather than taking shortcuts across sibling pillars.

---

## 中文架构概览

DSH App SDK 将核心 `src/` 中的全部 231 个源码模块划分为 **5 层严格单向依赖架构**（`L0`–`L4`，其中 L3 含 `capabilities` 子层 L3c）与 **4 个根入口文件**，并通过零依赖静态守卫 [`scripts/check-layers.mjs`](../scripts/check-layers.mjs)（`npm run check:layers`）在 CI 中强制保障 **1062 条内部导入、0 跨层违规、0 运行时循环依赖、0 类型循环依赖**；守卫同时分析 CommonJS `require()`、`createRequire(...)()`、`import = require()` 与模板/计算、字符串拼接、条件及 `const` 解析出的动态说明符，无法解析的动态说明符除 `runtime/dsh-adapter/**` 与 `tooling/debug.ts` 白名单外以 `dynamic` 原因失败。自 0.12.0 起 Studio 位于同仓库的兄弟包 `studio/`（`@yuhangwu97/dsh-app-studio`），插件作者/CI 包位于 `plugin-kit/`（`@yuhangwu97/dsh-app-plugin-kit`），同时 `0.13.0–0.14.0` 新增可选 DSH 运行时包 `dsh-runtime/`（`@yuhangwu97/dsh-app-runtime-dsh`）与零依赖写护栏内核 `guardrails/`（`@yuhangwu97/dsh-app-guardrails`），均不在核心 `src/` 守卫范围内：

1. **五层分层契约：**
   - **L0 `src/contracts/**`（15 文件）：** 纯类型契约、`DshError`（`AppError` 为别名）统一错误码与默认提示/文档/重试/状态、主体身份与存储/网关接口，仅依赖自身。
   - **L1 `src/runtime/**`（40 文件，含 `dsh-adapter/` 11 文件、`plugin-worker.ts`/`plugin-worker-core.ts` 与 `cassette.ts`）：** DSH 子进程运行器、本地回环凭据桥接、严格 Zod `tool()` 边界、模型适配、MCP/Skills/插件加载、温热 DSH 插件 worker（`createPluginWorker`）、离线 cassette 录制/回放与 trace/usage 统计。`src/runtime/dsh-adapter/`（以及 `src/native.ts`）是唯一允许导入 `@deepseek-ai/*` 的目录。
   - **L2 并行领域支柱（互不交叉导入）：** `orchestration`（7 文件：`workflow()` 流式构建器与 `workflow({ durable })` 持久化模式、DAG、Team、审批、持久化流程）、`knowledge`（16 文件：文档解析、检索、引用校验问答、批次同步及 Memory/PostgreSQL/RAG 适配器）、`connectors`（19 文件：连接器目录与 OpenAPI/飞书/Gitea/PostgreSQL 视图只读连接器、原生 `web`/`notify` 能力包）。
   - **L3 治理与网关边界：** `governance`（17 文件：审计、配额、成本、预算、组织授权、会话记忆、模型成本账本、OTel/Prometheus 可观测性；**严禁**导入 `gateway`）、`gateway`（36 文件：统一异步 `createApp`、多租户网关、HTTP/SSE 网关、会话/待办/任务服务、OAuth 自省与浏览器适配；单向依赖 `governance`）与能力层 `capabilities`（17 文件，L3c：`dsh.capabilities.json` 策略、`createCapabilityRuntime`、原生只读 `web` provider、温热 DSH 插件接入 provider、`dsh-app capabilities` CLI；仅依赖 `contracts`/`runtime`/`connectors`/自身，不导入 `gateway`/`tooling`）。
   - **L4 `src/tooling/**`（32 文件）：** `dsh-app` CLI、迁移 codemod、生态命令（`add plugin|skill|mcp`）、`dsh-app test` 发现逻辑、脚手架模板、插件市场、插件校验/报告辅助函数（`plugins/verify.ts`，与 `dsh-plugin` 共用）、试点与本地调试器。控制台（`console/**`）与企业验收（`enterprise/**`）已于 0.12.0 迁至兄弟包 `studio/`（`@yuhangwu97/dsh-app-studio`）。
   - **4 个根入口：** `src/index.ts`、`src/testing.ts`、`src/native.ts`、`src/cli.ts`（禁止被任何内部模块反向导入）。
   - **包入口：** `package.json` 共 61 个 `exports` 条目 = 根入口 + 15 个核心子路径（含 `/capabilities`）+ `./package.json` + 44 个显式的 `./internal/<path>.js` 白名单（仅 Studio 编译产物使用，非公开 API；不再暴露 `./internal/*` 通配符）。
2. **五大核心工程决策（ADR）：**
   - **ADR-001 宿主-子进程回环桥接与三语言进程内对等：** 真实模型 API Key、数据库连接池、会话与业务工具执行留在宿主进程；子进程仅持单次随机回环令牌，且自动禁用 DSH 内置 shell/文件系统工具并校验首轮工具清单。该安全模型与工具/知识/持久化审批契约现已在 TypeScript、纯标准库 Go（`clients/go/`，`StartDSHBridge`）与纯标准库 Python（`clients/python/`，`DSHBridgeServer`）三语言进程内模式下对等实现，同时完整保留统一 HTTP/SSE 网关模式。
   - **ADR-002 全链路多点 TOCTOU 重验与引用重载：** 在准入、配额、模型调用、工具执行、记忆落盘、审计提交及答案校验前后持续复核身份与操作权限；问答输出前通过 `reload` + `assertSources` 对模型见过的所有段落（含未引用段落）逐一校验版本与正文。
   - **ADR-003 PostgreSQL `FORCE ROW LEVEL SECURITY` 与按用途拆分非特权账号：** 每个租户拆分为 `read` / `ingest` / `workflow` 三个非特权登录账号并绑定 `dsh_app.bindings`，数据库引擎层强制执行行级安全，禁止共享账号 `SET ROLE` 与 `BYPASSRLS`。
   - **ADR-004 基于下游回执对账的持久化工作流：** 采用原子 CAS 状态转移，绝不自动接管 `running` 或自动重试非幂等步骤；启用 `reconcileOnError: true` 后，超时/模糊失败保留在 `running`，待操作员确认原进程停止后按权威回执显式 `reconcile`。
   - **ADR-005 零依赖自动化分层守卫：** 用纯 Node.js 静态词法与导入分析器在每次 PR 上校验核心 `src/` 的 5 层矩阵、层内隔离规则（`runner-isolation`、`knowledge-sync-no-adapters`）、根入口边界（`root-entry-no-tooling-or-postgres`）、`@deepseek-ai/*` 适配层边界（`deepseek-ai-import-boundary`）和零循环依赖；兄弟包 `studio/` 不在扫描范围内，核心不得静态导入 Studio。
