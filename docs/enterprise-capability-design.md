# Enterprise capability platform design: built-in packs + installable DSH plugins

Status: **design proposal for review — not implemented.** Snapshot date: 2026-12-23.
Companion: [capability packs research and phasing](capability-packs-plan.md).

## 1. Positioning

`dsh-app-sdk` is an **enterprise-grade general agent platform SDK**, not a DSH UI clone and not a plugin marketplace. It has three capability sources behind one contract:

1. **Built-in native packs** — first-party host-owned tools for the mainstream capabilities users need on day one (`web`, `planning`, `memory`, `notify`). No DSH runtime dependency; works with host models and in host/no-DSH mode.
2. **Installed DSH plugins** — install any reviewed DSH plugin/bundle (npm, GitHub, local) with the existing `dsh-app plugins install`, and adopt its tools as first-class SDK capabilities through an isolated DSH plugin worker. The plugin's capability is taken over without reimplementing it, and without putting DSH plugin code in the host process.
3. **External capabilities** — MCP servers/resources and HTTP/OpenAPI connectors (existing `mcpTool`, `mcp extensions`, `openApiGetTool`, `feishuDocumentTool`, `giteaIssueTool`, `postgresLookupTool`, business connectors).

Everything is accessed through one **Capability Registry + Capability Router** with the same enterprise controls: tenant/app policy, host authorization, approvals, audit, quota, health, observability, version pinning and rollback.

## 2. Goals and non-goals

Goals:
- One model for capability discovery, install, authorize, invoke, observe and remove.
- Loose coupling: core stays lean (18 root runtime exports); packs live behind a stable `CapabilityProvider` SPI; DSH plugin code never enters the host; DSH optional runtime stays on the worker side; native packs and DSH plugin capabilities can be used from the same `createAgent`/`createApp`/gateway.
- Enterprise control: multi-tenant enablement and allowlists, RBAC/SSO roles, approvals for writes, audit, quotas/rate limits, secrets kept in the host, supply-chain pinning and provenance, license compliance.
- High availability: stateless API/gateway nodes, shared Postgres stores (existing `postgresHaPool`/Patroni path), independently restartable worker pools with health, circuit breakers, backpressure, graceful drain, rolling upgrades and rollback; clear degraded mode when DSH is absent.
- Direct install: taking a DSH plugin's capability is `dsh-app plugins install <selector> --trust` plus enabling it for a tenant/app; no SDK rebuild, no custom code.

Non-goals:
- Rebuilding the DSH UI shell, themes, skins, pets or fun plugins.
- Bundling shell/filesystem/PowerShell/terminal/cordis/worktree tools into app-runtime agents (the DSH child deliberately disables OS tools; host-owned tools and explicit DSH presets remain the supported path).
- Vendoring third-party plugin code into the SDK tarball or the core package.
- A general community plugin marketplace/skill store (DSH and DSH Works already provide that; the SDK keeps a curated, verified catalog and plugin-kit verification).
- Native desktop/computer-use, vision, image generation, TUI or mobile apps — these stay as reviewed MCP/plugin presets and integrations.

## 3. Design principles

1. **Host owns policy, credentials and audit.** Every tool call passes host `authorize`/`checkAccess`; approvals, quotas, tenancy and audit are host decisions. Plugin code never receives host secrets, pools or tenant stores except explicitly configured child env.
2. **Core is thin; capabilities are optional.** Core exposes the agent/app/gateway contract and the capability SPI. Native packs and DSH plugin runtime live in `@yuhangwu97/dsh-app-capabilities` (sibling package). Installing capabilities never requires rebuilding core.
3. **Fail closed, degrade visibly.** Missing DSH runtime, an unhealthy worker or a disabled capability yields a fixed typed error or is omitted with health status; there is no silent fallback that bypasses authorization. Native packs remain available without DSH.
4. **Pinned supply chain.** Installed DSH plugins are pinned by exact version (npm integrity or GitHub SHA), verified by `dsh-plugin test` and the DSH matrix before adoption; install scripts are off by default; provenance/license recorded in the registry.
5. **Bounded and isolated.** All inputs/outputs are bounded, worker processes are per-tenant by default, calls have deadlines/abort, output is validated, and no private text/prompts/secrets leak into errors, logs or traces.
6. **Versioned contracts.** Capability descriptors and tools carry pack/provider versions; the registry records the contract version; compatible upgrades happen behind pinned versions with rollback.

## 4. Reference architecture

```mermaid
flowchart LR
  subgraph Client
    A[Host Model / OpenAI-compatible / DeepSeek] --> APP[createApp / DshApp / HTTP gateway]
    B[DSH runtime agents] --> APP
    C[Go / Python / browser clients] --> APP
  end
  subgraph ControlPlane[Enterprise control plane]
    REG[Capability Registry: Postgres or local JSON]
    POL[Policy: tenant, app allowlist, approval, quota]
    AUD[Audit + OTel / Prometheus]
  end
  APP --> ROUTER[Capability Router]
  ROUTER --> PACK[Native packs: web, planning, memory, notify]
  ROUTER --> DSP[DshPluginProvider: tenant worker pool]
  ROUTER --> MCP[MCP provider: mcpTool / mcp extensions]
  ROUTER --> HTTP[HTTP / OpenAPI / business connectors]
  DSP --> W1[DSH plugin worker: tenant A]
  DSP --> W2[DSH plugin worker: tenant B]
  W1 --> PLG[Installed DSH plugins: pinned, in child process]
  REG --> ROUTER
  POL --> ROUTER
  ROUTER --> AUD
  STORE[(Shared Postgres: checkpoints, registry, ledger, memory)] --> REG
```

Data plane:
- `CapabilityRouter` resolves a capability/tool name to a provider + instance for the current tenant/app, applying policy before invocation.
- Native packs run in-process as `BusinessTool`s (low latency, host authorization/approval/audit).
- `DshPluginProvider` runs installed DSH plugin code inside a tenant-scoped worker process (DSH runtime child) and invokes tools over a private loopback/JSON-RPC protocol.
- MCP and HTTP connectors keep their existing adapters (`mcpTool`, `openApiGetTool`, etc.) and wrap them with the same capability metadata/policy/health/audit.

Control plane:
- Registry, policy, audit, observability and quotas are shared; the registry is Postgres-backed in enterprise deployments and a local JSON file for development.

## 5. Core contracts (proposed types)

Add a new `@yuhangwu97/dsh-app-sdk/capabilities` contract subpath (or export from the capabilities package; see section 10). Contracts are plain data + functions; no DSH imports.

```ts
export type CapabilitySource = 'native' | 'dsh-plugin' | 'mcp' | 'http' | 'custom'

export interface CapabilityDescriptor {
  /** Stable capability id, e.g. "web", "planning", "acme.crm". */
  id: string
  source: CapabilitySource
  providerId: string
  /** Exact pinned version/range for provenance; plugins are exact pins. */
  version: string
  /** Optional package/integrity/source metadata for supply-chain audit. */
  package?: { name: string; version: string; integrity?: string; source?: string }
  tools: readonly CapabilityToolDescriptor[]
  /** Default scope for model-facing tools; hosts may narrow it per tenant/app. */
  visibility: 'tenant' | 'app' | 'member'
  /** Whether tools are read-only by host declaration; writes require approval. */
  writeTools: readonly string[]
}

export interface CapabilityToolDescriptor {
  /** Canonical model-facing name; unique across all installed capabilities. */
  name: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
}

export interface CapabilityContext {
  tenant: string
  user: string
  app?: string
  runId: string
  session?: string
  signal: AbortSignal
}

export interface CapabilityProvider {
  readonly id: string
  readonly source: CapabilitySource
  describe(): Promise<readonly CapabilityDescriptor[]>
  /** Invoke one declared tool under host policy; must be bounded and abortable. */
  invoke(
    tool: string,
    args: Record<string, unknown>,
    context: CapabilityContext,
  ): Promise<{ output: unknown; usage?: unknown; citations?: string[] }>
  health(): Promise<CapabilityHealth>
  install?(): Promise<void>
  remove?(): Promise<void>
  close?(): Promise<void>
}

export interface CapabilityHealth {
  state: 'ready' | 'degraded' | 'unavailable'
  code?: string
  since?: string
  detail?: string
}
```

Router behavior:
1. Resolve the capability/tool for the tenant + app; reject if not registered, disabled, not allowlisted for the tenant/app, or unhealthy.
2. Check host authorization (`authorize`, `checkAccess`) before any provider call; approval gate for a write tool (static or conditional) before execution; re-check access after the call and before returning.
3. Enforce deadline, argument size cap, output size cap and schema validation; bound provider output and project only the declared output fields.
4. Emit audit/metrics with tenant/app/capability/provider/tool/version/duration/outcome; never include args, prompts, credentials, PII or raw provider bodies.
5. Map failures to fixed codes: `DENIED`, `NOT_CONFIGURED`, `INVALID_INPUT`/`INVALID_OUTPUT`, `ABORTED`, `TOOL_FAILED`, `TENANT_BUSY` (quota/rate/backpressure), and a new `CAPABILITY_UNAVAILABLE` for disabled/unhealthy/missing (proposed 27th `DshError` code; open decision).

## 6. Capability sources

### 6.1 Built-in native packs (first-party, no DSH dependency)

| Pack | Tools | Implementation | Security/enterprise |
| --- | --- | --- | --- |
| `web` | `web_search`, `web_fetch` | New `webSearch`/`webFetch` host tools + `webTools()` helper; search providers (DuckDuckGo keyless, Brave/Tavily/Exa/Serper/custom), fetch with URL allow/deny, SSRF private-range block, `redirect: 'error'`, 30 s timeout, 4 MiB cap, HTML-to-text, citations | Host-owned keys; read-only; audit/metrics; optional per-tenant provider allowlist |
| `planning` | `update_plan`, `read_plan`, `set_goal`, `get_goal`, `complete_goal` | New `planningTools()` on existing `CheckpointStore` + CAS + approval gates; plan artifact persisted per member; Studio plan review panel | Writes/goal changes require approval; tenant/app scoped; audit; no auto-approval |
| `memory` | `remember`, `recall`, `search_memory`, `forget` | New `memoryTools()` on knowledge/memory stores; namespace + readers/ACL + source ref; search/evidence checks; optional export/import | Writes/forget require approval; ACL/tenant isolation; citation/revision checks; audit |
| `notify` | (no model tools) | Outbound notification adapter for gateway/Studio events; generic signed webhook + Feishu bot first; Studio notification center + inbox link; retry/dedupe | Host-owned webhook secrets; bounded payload; no PII in logs; audit |

Native packs are `BusinessTool` factories plus Studio panels (no new root exports; new `./capabilities` subpath or capabilities package exports).

### 6.2 Installable DSH plugins (direct adoption)

Reuse the existing install path unchanged: `dsh-app plugins install <package[@version]|github:owner/repo[/dir][#sha]|id>` plus `--dry-run`, `--trust`, `--options`, `--config` and exact pins in `plugins.json` + `.dsh-plugins` store. The capability layer then adopts installed plugins automatically (no second install):

```
dsh-app plugins install dsh-planning-with-files@1.0.4 --dry-run
dsh-app plugins install dsh-planning-with-files@1.0.4 --trust
dsh-app capabilities enable dsh-planning-with-files --tenant shop --app returns --allow update_plan,read_plan --approval update_plan
```

Adoption lifecycle:
1. **Verify**: exact package pin + plugin-kit `test` + DSH 0.3 compatibility matrix; manifest/probe must pass; install scripts off.
2. **Install**: existing `plugins install --trust` into the tenant's plugin store; record package/integrity/version in the capability registry.
3. **Adopt**: `DshPluginProvider` reads installed plugins + tool inventory (`describePluginTools`/manifest tools), assigns canonical tool names (declared tool name if unique; otherwise host alias `<capability>.<tool>`; collisions fail closed), records tool descriptors/schemas and defaults.
4. **Enable**: tenant/app admin allowlists tools and marks which are write tools (approval) or read-only; default is no tools enabled for any tenant until explicitly allowlisted.
5. **Invoke**: host authorizes → approval gate if write → worker invocation → output validation → audit/metrics.
6. **Disable/remove/upgrade**: disable immediately (router stops routing; in-flight calls finish/abort), upgrade requires a new verified pin + registry CAS/rollback, remove deletes the plugin and registry entry.

Tool classification:
- The host declares write tools per capability; plugin metadata is not trusted to claim read-only. Unclassified tools default to approval-required or are disabled until classified.
- Tool names are canonical and collision-free; alias map is persisted in the registry so approvals/audit/Studio stay stable across upgrades.

### 6.3 MCP and HTTP/OpenAPI capabilities

Existing `mcpTool`, `dsh.extensions.json` MCP entries, `openApiGetTool`, `feishuDocumentTool`, `giteaIssueTool`, `postgresLookupTool` and business/OpenAPI connectors are registered as `mcp`/`http` capabilities with the same descriptor, health, allowlist, audit and quota. The existing per-call connection model stays (lazy MCP import, per-call stdio/HTTP, AbortSignal); worker pools are optional later.

## 7. DSH plugin worker runtime

Problem: `callPluginTool` currently runs a DSH runtime run per invocation (via `runOnce` with plugins), which is correct for CLI but too heavy for per-tool calls from a gateway/agent. The capability layer adds a **tenant-scoped DSH plugin worker pool** behind `DshPluginProvider.invoke`, so the router API does not depend on the worker mechanism.

Worker design:
- A worker is a child Node process started with a random per-worker token, a tenant scope, a plugin manifest (installed plugin pins), and a minimal explicit env; it loads the DSH runtime and installed plugins, discovers tools, and serves a private loopback HTTP (or stdio JSON-RPC) endpoint.
- Worker protocol (internal, versioned): `hello` (worker/plugin/tool/schema metadata, token auth), `invoke` `{requestId, tool, args, tenant, user, session, deadlineMs}`, `result` `{ok, output, usage?, citations?, code?}`, `health`, `drain`, `shutdown`; args and output are JSON-bounded (e.g. 64 KiB/256 KiB), errors are fixed codes, no host secrets/prompts/tenant data are persisted or logged.
- One worker serves one tenant by default (isolation for stateful/unknown plugins); a plugin explicitly verified stateless may use a shared pool. Pool per tenant: warm workers, bounded concurrency, queue/backpressure, health/readiness, crash restart with backoff, circuit breaker per provider/plugin, graceful drain on deploy, idle eviction.
- Existing `callPluginTool`/`describePluginTools` stay for CLI/manifest and tests; the worker can reuse `loadPlugins`/DSH adapter/bootstrap under the existing DSH adapter boundary. **Spike required:** confirm DSH 0.3 exposes a supported long-lived tool-invocation seam (ctx.tools) so one warm DSH runtime can serve repeated tool calls. If DSH only supports the existing scripted-run path, the fallback is a pre-warmed pool of short-lived DSH workers (one invocation per child) behind the same provider API — with the latency trade-off measured and documented. The router/provider contract does not change either way.
- No plugin code in the host process; the worker is the only place DSH plugin code runs. Worker crash/timeout never affects the host gateway or other tenants.

## 8. Enterprise control plane

| Concern | Design |
| --- | --- |
| Registry | `CapabilityStore` interface: local JSON adapter (dev, `dsh.extensions.json` style) and Postgres adapter (enterprise, shared across nodes, CAS/versioned, per-tenant enablement/allowlists, provenance, audit). Registry reads cached with TTL; writes CAS with rollback to previous version. |
| Tenancy/RBAC | Existing tenant/app/member model and Studio SSO/OIDC/RBAC; add capability admin role (install/enable/disable/allowlist) separate from app user roles; every capability enable/disable/invoke is tenant/app scoped and audited. |
| Approvals | Reuse existing tool approval (static + conditional required) and `approvalCheckpoint`; capability write tools carry host-declared approval policy; plan review uses the planning pack gate + Studio inbox; reviewer separation and reconcile receipts preserved. |
| Audit | Append-only audit events: `capability.install|verify|enable|disable|upgrade|rollback|invoke|deny|error` with tenant/app/capability/provider/version/tool/outcome/duration; no args/prompts/secrets/PII; existing audit sink; Studio view. |
| Quota/rate limits | Per tenant/app/capability/provider: requests/minute, concurrency, token/cost budget; `TENANT_BUSY`/429 backpressure; worker queue bounds; per-tenant circuit breaker. |
| Secrets | Host env/KMS only; per-tenant provider keys resolved by the host; child env is explicitly minimal; no credentials in registry, logs, traces or error messages; DSH credentials stay in the DSH package boundary. |
| Observability | OTel spans (capability, provider, version, tenant, tool, outcome) + Prometheus metrics (calls, errors, p95 latency, worker pool/queue depth, circuit state, health); existing run traces/usage; no prompt/PII content. |
| Supply chain | Exact pins, integrity (sha512/commit SHA), allowed sources, plugin-kit verification + DSH matrix, license metadata, provenance record, no install scripts, staged upgrade + rollback. |

## 9. Loose coupling

- Core contract: core adds only the capability SPI/resolver types (or the capabilities package imports core public `/tooling` + `createAgent`/`createApp` types). Core does not statically import DSH plugin code, packs, or the DSH runtime outside the existing adapter boundary (`src/runtime/dsh-adapter/**`, `src/native.ts`).
- `CapabilityProvider` is the only extension point: native packs, DSH plugin workers, MCP and HTTP adapters all implement it; the router never knows which kind it is.
- Packs are independently versioned and installed; `dsh-app plugins install`/remove does not rebuild the SDK; disabling one provider never affects others; DSH optional runtime absence only marks DSH plugin capabilities unavailable while native packs remain ready.
- Fallback chain per capability (config): native pack → same provider alternate → explicit unavailable (`CAPABILITY_UNAVAILABLE`), never an unauthorized fallback; plugin failures are isolated to their provider/tenant.
- Stable tool names and contracts; provider changes happen behind the registry, not in app code.

## 10. High availability and operations

Data plane:
- API/gateway nodes are stateless behind a load balancer; runs/approvals/checkpoints/ledger/memory/registry live in shared stores (Postgres `postgresHaPool`/Patroni + etcd + synchronous standby as documented in `docs/postgres-ha.zh-CN.md`), so any node can resume/reconcile; SSE clients use run IDs and shared state, no node affinity.
- Postgres HA keeps existing fail-closed behavior: when the primary is uncertain, pause writes rather than risk split-brain; backups/restores use existing artifact/recovery flows.
- DSH plugin workers run on any host (or a dedicated worker pool deployment); worker health is in the registry; per-tenant affinity for stateful plugins; shared pool only for verified stateless plugins.
- Circuit breaker/timeout/retry: per tool deadline + abort; retry only idempotent read-only tools (or explicit receipts); write tools never auto-retry; breakers per provider/plugin/tenant; bulkhead concurrency.
- Graceful operations: readiness/liveness probes; rolling deploy with drain (stop accepting new invocations, finish in-flight up to deadline, then close); zero-downtime capability upgrade/rollback; warm worker pool; crashed worker restarted with backoff; unhealthy provider removed from routing and surfaced in Studio.
- Degraded modes: DSH optional packages absent → native packs + host models ready, DSH plugin capabilities `unavailable`; plugin worker down → provider unhealthy, other providers unaffected; Postgres unavailable → fail closed with fixed error, no local outbox replay.

## 11. Repository and package layout

Recommended: a new sibling package, like Studio/plugin-kit, so core stays thin and DSH plugin code stays out of core:

```
capabilities/
  package.json          # @yuhangwu97/dsh-app-capabilities, bin dsh-capability
  src/index.ts           # createCapabilityRegistry, createCapabilityRouter, packs, providers
  src/registry.ts        # CapabilityStore adapters (memory, JSON, Postgres)
  src/router.ts          # resolve/authorize/approve/invoke/audit
  src/native/web.ts      # webSearch, webFetch, webTools
  src/native/planning.ts # planningTools (plan/goal + approval gate)
  src/native/memory.ts   # memoryTools
  src/native/notify.ts   # notifyChannel (webhook, Feishu)
  src/providers/dsh-plugin.ts  # DshPluginProvider + worker pool
  src/providers/mcp.ts   # MCP capability adapter (reuse mcpTool)
  src/providers/http.ts  # HTTP/OpenAPI adapter (reuse connectors)
  src/worker/entry.ts    # DSH plugin worker process
  test/                  # unit + loopback + crash/HA tests
```

Core changes (minimal, additive):
- New public subpath `./capabilities` exporting the contracts (`CapabilityProvider`, `CapabilityDescriptor`, `CapabilityHealth`, `CapabilityStore`, `createCapabilityRouter`) so `createApp`/`createAgent`/gateway can integrate capabilities without importing the optional package. Core stays at 18 root exports; exports 60 → 61. (Or keep contracts in the capabilities package and integrate via returned `BusinessTool[]`; the subpath is recommended for typed gateway integration.)
- Add `CAPABILITY_UNAVAILABLE` to `DshError` (proposed 27 codes) — open decision; alternatively map to `TOOL_FAILED` with fixed message.
- `dsh-app capabilities` commands dynamically load `@yuhangwu97/dsh-app-capabilities` like Studio commands (fail closed `NOT_CONFIGURED` with install hint when absent). `dsh-app plugins install` stays unchanged and automatically feeds installed plugins into capability adoption.
- Layer guard: capabilities package is a sibling outside the 180-file core guard (or its files land in L2/L4 if contracts live in core); docs/architecture updated with the boundary and counts.

CLI sketch:

```sh
dsh-app capabilities list [--tenant t] [--app a] [--json]
dsh-app capabilities install <dsh-plugin-package@version | native-pack | mcp-url>
dsh-app capabilities verify <id>             # plugin-kit test + DSH matrix + manifest/schema
dsh-app capabilities enable <id> --tenant shop --app returns --allow <tool,...> [--approval <tool,...>]
dsh-app capabilities disable <id> --tenant shop --app returns
dsh-app capabilities upgrade <id> --version <pin> [--canary]
dsh-app capabilities rollback <id> --to <version>
dsh-app capabilities call <tool> [json] [--tenant t] [--user u] [--app a]
```

Programmatic sketch:

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk'
import { createCapabilityRegistry, postgresCapabilityStore } from '@yuhangwu97/dsh-app-capabilities'

const registry = createCapabilityRegistry({ store: postgresCapabilityStore(pool) })
const app = await createApp({
  tenant: 'shop',
  authenticate,
  model: 'deepseek',
  capabilities: registry, // exposes allowlisted capability tools for tenant/app
  approvals: { name: 'returns', version: '1', store },
})
```

## 12. Phasing and validation

| Phase | Scope | Validation |
| --- | --- | --- |
| P0 (spike) | Verify DSH 0.3 long-lived tool invocation seam; prove a warm DSH plugin worker serving multiple tool calls (or pre-warmed per-call pool fallback) | Spike report with latency, crash isolation, tool schema parity |
| P1 | `capabilities` package skeleton + contracts + registry (memory/JSON) + router; native `web` pack + `planning` pack; `dsh-app capabilities` CLI; Studio Context/Usage panel | Unit + loopback tests; SSRF/allowlist/approval/tenant tests; cassette/offline; audit/metrics completion |
| P1 | `DshPluginProvider` + worker pool + adoption of existing `dsh-app plugins install`; enable/allowlist/approval; DSH 0.3 matrix + plugin-kit | Worker crash/timeout/drain tests; per-tenant isolation; collision/alias tests; latency benchmark vs `callPluginTool` |
| P2 | Postgres capability store + per-tenant enablement/quotas + audit sink + Studio capability admin; `memory` pack + `notify`/Feishu pack; official connector bridge docs | Postgres HA/fail-closed tests; multi-node integration; quota/backpressure; secrets/PII checks |
| P2 | Official DSH presets catalog + skill packs; tenant/app allowlist UI; canary/upgrade/rollback | DSH matrix for every preset; plugin-kit verification; site/docs |
| P3 | Vision/browser/computer-use MCP presets, artifacts/UI events, provider presets, TUI/mobile evaluation | MCP presets only; trust/allowlist docs; no native OS code |

## 13. Open decisions

1. **Packaging**: new `@yuhangwu97/dsh-app-capabilities` package (recommended) vs core `./capabilities` subpath only vs both; confirm.
2. **DSH worker seam**: approve a spike to test a warm DSH runtime tool-invocation seam; if unsupported, accept pre-warmed per-call DSH worker pools (higher latency) or restrict DSH plugin tool adoption to DSH-backed runtime.
3. **Error code**: add `CAPABILITY_UNAVAILABLE` as 27th `DshError` code vs map to `TOOL_FAILED` with fixed message.
4. **Native pack scope**: confirm P1 order (web → planning → Studio Context/Usage → memory → notify/Feishu → official presets).
5. **Tool classification defaults**: default new plugin tools to disabled-until-allowlisted and treat unclassified tools as approval-required (recommended) — confirm.
6. **Official connector bridge**: docs/install helper only vs an SDK wrapper (`dsh-app connectors install feishu|wecom|dingtalk|notion|linear|tencent-docs|tencent-meeting`) that runs them in the DSH runtime.
