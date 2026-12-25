# Enterprise capability layer design: official DSH presets first, native web + notify, tool-capable plugin adoption

Status: **A+ scope approved — P0 spike complete; P1 complete** (`@yuhangwu97/dsh-app-sdk/capabilities` subpath, native `web`/`notify` packs, tool-capable DSH plugin adoption via the warm worker, deterministic host alias mapping for colliding plugin tools, local policy and `dsh-app capabilities` CLI, Studio Capabilities/Notifications panel + API (persistent per-tenant notification history + `capabilityNotify` audit, best effort), official presets catalog — 4 manifest-verified + 11 docs-only — plus tests/docs/counts/site). P2 implemented: write-tool approval (`approval` policy + `approval.reviewer`/`reconcile`/`summary`), enterprise policy store (file/memory/PostgreSQL `postgresHaPool`/Patroni, shared CAS, fail-closed), per-tenant quotas, best-effort capability audit events, Studio persistent notification history + `capabilityNotify`, official connectors catalog + `dsh-app connectors list`, and P3 reviewed MCP presets catalog/docs (`examples/mcp-presets.json`). Remaining: P3 preset deeper install/review, optional sibling package (evaluated/deferred), existing limits. P3 also implemented: native memory pack (opt-in; 4 tools; tenant+user ACL; in-memory/file stores), plugin install registry/rollback (local registry + snapshots; `plugins rollback/registry/history`), P3 preset isolated install verification (3 verified/17 unverified; all docs-only), sibling split evaluation (keep core subpath; deferred). Snapshot date: 2026-12-23.
Companion: [capability packs research and phasing](capability-packs-plan.md).

## 1. Positioning

`dsh-app-sdk` is an **enterprise agent application SDK plus a thin DSH capability consumption and governance layer** — not another DSH, not a DSH UI clone, not a plugin marketplace or runtime replacement.

The core SDK stays what it is: `createAgent`, `createApp`, tenant gateway, knowledge, memory, approvals, durable workflows, Studio, browser/Go/Python clients, **18 root runtime exports**, and a host/no-DSH mode that works without the optional DSH runtime. On top of that, a thin capability layer lets applications **consume DSH ecosystem capabilities under enterprise governance** (tenant/app allowlists, host authorization, approvals, audit, quotas, health and observability) without reimplementing DSH official capabilities, putting DSH plugin code in the host, or turning the SDK into a second plugin platform.

Three capability sources behind one contract:

1. **Built-in native packs** — only two first-party host-owned packs: `web` (`web_search`, `web_fetch`) and `notify` (outbound notifications; no model tools). They need no DSH runtime and work in host/no-DSH mode, as the host-mode and enterprise-controlled path (web) and the outbound notification path (notify).
2. **Official DSH presets first** — the default way to get DSH ecosystem capabilities is the verified official DSH 0.3 preset catalog: todo, time-context, tool-web, web-fetch-http, tool-ask-user, plan-mode, tool-goal, tool-schedule, tool-jobs, timeline, tool-skill, session-search, auto-review and token-meter. When the DSH runtime is present, official web presets are the preferred web capability; planning, memory, skills and context reuse the existing SDK durable/approval/knowledge/memory plus official presets rather than new native packs.
3. **Tool-capable DSH plugin adoption** — reviewed DSH plugins that expose tools are adopted as SDK capabilities through the existing `dsh-app plugins install` path and an isolated, warm DSH plugin worker. Only tool-capable plugins are adopted; UI, skill, context, session and service plugins are catalog/presets/docs only.

Existing MCP servers and HTTP/OpenAPI business connectors remain the external capability adapters (`mcpTool`, MCP extensions, `openApiGetTool`, `feishuDocumentTool`, `giteaIssueTool`, `postgresLookupTool`, business connectors). Everything is reached through one **Capability Registry + Capability Router** with the same enterprise controls.

Explicit non-goals of the identity: not a DSH UI clone; not a plugin marketplace, registry replacement or runtime replacement; not reimplementing DSH official capabilities (web search, planning/goal, todo, session search, token meter, connectors and skills are official DSH presets, verified and pinned); not adopting UI/skill/context/session/service plugins as model tools; not a fifth npm package in P1.

## 2. Goals and non-goals

Goals:
- One model for capability discovery, enablement, authorization, invocation, health, observation and removal, reusing existing SDK/Studio tenant/app/RBAC/approval/audit/quota seams.
- Loose coupling: core stays lean (18 root runtime exports); the capability layer is a new core subpath and layer, with DSH plugin code only inside the DSH runtime subprocess (worker); host/no-DSH mode works with native packs; DSH plugin capabilities degrade visibly when DSH is absent.
- Official presets first: prefer verified official DSH presets over new native implementations; the native web pack is the host-mode/enterprise-controlled fallback and the notify pack is the outbound notification path.
- Enterprise control: multi-tenant enablement and allowlists, host authorization, approvals for writes, audit, quotas/rate limits, host-owned secrets, supply-chain pinning and provenance.
- High availability: stateless API/gateway nodes share the Postgres policy store (CAS, `postgresHaPool`/Patroni path) and existing checkpoint/ledger/memory stores; DSH plugin workers are per-node/per-tenant warm harnesses; quotas are per-node in-memory and audit goes to the host sink. Remaining: P3 preset deeper install/review and optional sibling split (evaluated/deferred) (Studio policy editor + capability audit view implemented; shared PostgreSQL quota implemented).
- Direct adoption: taking a tool-capable DSH plugin's tools is `dsh-app plugins install <selector> --trust` plus enabling the tools for a tenant/app; no SDK rebuild, no custom code, no second install path.

Non-goals:
- Rebuilding the DSH UI shell, themes, skins or fun plugins, or any DSH UI/desktop/TUI surface.
- Adopting DSH UI, skill, context, session or service plugins as model tools — they stay in the catalog, official presets and docs.
- Native `planning` or `memory` packs: planning/goals/todo reuse existing SDK durable workflows/approvals/checkpoints plus official DSH presets (`todo`, `plan-mode`, `tool-goal`, `tool-skill`); memory reuses existing SDK conversation memory/knowledge and official presets; model-facing memory tools are built only later if an official gap is proven (P3 optional decision).
- Bundling shell/filesystem/PowerShell/terminal/cordis/worktree tools into app-runtime agents: the SDK's DSH child deliberately disables OS tools; host-owned tools and explicit official presets remain the path. These are excluded from the app-runtime official preset catalog.
- Vendoring third-party plugin code into the SDK tarball or core; a general community plugin marketplace/skill store (DSH/DSH Works already provide discovery; the SDK keeps a curated verified catalog and plugin-kit verification).
- Native vision, browser, computer-use, artifacts, image generation, TUI or mobile implementations — reviewed MCP/plugin presets only, in P3.
- A separate `@yuhangwu97/dsh-app-capabilities` sibling package or runtime service in P1 (rejected for P1; avoid release friction while Studio/plugin-kit/client first npm publication is pending).

## 3. Decided scope (A+ convergence)

| Area | Decided |
| --- | --- |
| Identity | Enterprise agent application SDK + thin DSH capability consumption/governance layer; NOT another DSH, not a plugin marketplace/runtime replacement. |
| Native packs | Only `web` and `notify`; no native `planning`/`memory` packs. |
| Official presets | Verified official DSH 0.3 preset catalog first (14 presets listed in §7.2); exclude fs/bash/pwsh/terminal/cordis/worktree; official web presets preferred when DSH runtime is present; native web pack is the host-mode/enterprise-controlled fallback. |
| Plugin adoption | Only tool-capable DSH plugins; reuse `dsh-app plugins install`; default none enabled until per-tenant/app allowlist; plugin code runs in the DSH worker subprocess, never in the host; first declaration keeps its name, colliding DSH plugin tools get deterministic host aliases (`<prefix>_<original>`, `_2` suffix; native web tools keep names); invalid names/unsupported schemas still blocked. |
| Write-tool approval | Implemented: policy root `approval` (global canonical/alias tool names; native read-only tools blocked) + runtime `approval.reviewer`/`reconcile`/`summary`; `requiresApproval: true` write tools; `createApp` approvals flow (approve/reject/reconcile). Native web read-only; notify has no model tools; DSH plugin tools are intrinsic `requiresApproval` by default (host opts trusted read-only tools/plugins explicitly). |
| Packaging | Core new subpath `@yuhangwu97/dsh-app-sdk/capabilities` (exports 60 → 61; root stays 18; new `src/capabilities` layer in the 5-layer guard — 203 files / 938 internal imports / 0 violations at P1) + `dsh-app capabilities` CLI in core; warm plugin harness (`src/runtime/plugin-worker.ts`, `plugin-worker-core.ts`) in core at the DSH adapter boundary; NO fifth npm package in P1. |
| Control plane | Optional: local `dsh.capabilities.json` + plugin/preset pins default; enterprise mode implemented: file/memory/PostgreSQL policy store (CAS, refresh TTL, fail-closed), per-tenant quotas (per-node in-memory), best-effort audit events/sinks, Studio persistent notification history + `capabilityNotify` audit. Remaining: P3 preset deeper install/review, optional sibling split (evaluated/deferred). Studio policy editor + capability audit view implemented. |
| DSH absent | Native `web`/`notify` and host apps ready; DSH plugin capabilities unavailable/omitted with health status; no silent authorization bypass. |
| Errors | P1 reuses existing `DshError` codes (`DENIED`, `NOT_CONFIGURED`, `INVALID_INPUT`/`INVALID_OUTPUT`, `TOOL_FAILED`, `ABORTED`, `TENANT_BUSY`); no 27th code (decided: keep 26; see Decisions). |
| Worker | P0 spike outcome: warm DSH plugin harness (`createPluginWorker`: one persistent `DeepSeekHarness` subprocess across calls; first call ≈1.1–1.3 s for harness start + plugin load, warm calls ≈37–43 ms vs `callPluginTool` ≈1.1–2.0 s per call; suite run: baseline 1565 ms, cold 1344 ms, warm 43 ms, warm2 37 ms) with a pre-warmed per-call pool fallback behind the same provider API. Calls are serialized FIFO per harness; the capability provider keeps a pool of per-tenant workers (max 16). |
| P1 scope | Implemented: capability subpath contracts/policy/runtime/router + native web + notify (webhook/Feishu) + tool-capable DSH plugin adoption via warm worker + `dsh-app capabilities` CLI + Studio Capabilities/Notifications panel + API (`GET /api/capabilities[?app=]`, `GET /api/capabilities/notifications`, `POST /api/capabilities/notifications/test`; store-backed per-tenant history + `capabilityNotify` audit) + official presets catalog (`examples/dsh-plugins.json`: 4 manifest-verified + 11 docs-only) + deterministic host alias mapping for colliding plugin tools (native web keeps names; policy/CLI use the canonical alias; `originalName`/`origin` on descriptors) + tests/docs/zh + counts/site updates. |
| P2 scope | Implemented: write-tool approval + enterprise policy store/Postgres/quotas/audit events + HA notes + Studio persistent history/audit + official connector catalog/CLI list + P3 MCP presets catalog. Remaining: P3 preset deeper install/review, optional sibling split (evaluated/deferred). |
| P3 scope | Reviewed MCP presets (vision/browser/computer-use/artifacts/providers/TUI/mobile) only; optional native memory pack implemented opt-in (P3). |

## 4. Design principles

1. **Official presets first; native only for the proven host-mode/enterprise gap.** Prefer verified official DSH presets for planning, goals, todo, skills, session/context and web when the DSH runtime is present. Native packs cover only `web` (keyless/enterprise-controlled fallback, read-only, SSRF-safe) and `notify` (outbound notifications, no model tools). Do not reimplement official capabilities natively.
2. **Host owns policy, credentials and audit.** Every capability tool call passes host `authorize`/`checkAccess`; enablement, approvals, quotas, tenancy and audit are host decisions. Plugin code never receives host secrets, pools or tenant stores except explicitly configured child env.
3. **Core is thin; the capability layer is optional.** Core exposes the agent/app/gateway contract and the capability SPI in `@yuhangwu97/dsh-app-sdk/capabilities`. DSH plugin workers stay behind the DSH adapter boundary; installing/enabling capabilities never requires rebuilding core.
4. **Fail closed, degrade visibly.** Missing DSH runtime, an unhealthy worker, an unallowlisted tool or a disabled capability is omitted with health status or fails with an existing fixed code; there is no silent fallback that bypasses authorization. Native web/notify remain available without DSH.
5. **Pinned supply chain.** Adopted DSH plugins are pinned by exact version (npm integrity or GitHub SHA), verified by `dsh-plugin test` and the DSH matrix before adoption; install scripts are off by default; provenance/license recorded in the registry/catalog.
6. **Bounded and isolated.** Inputs/outputs are bounded, worker processes are tenant-scoped by default, calls carry deadlines/abort signals, output is validated, and no private text/prompts/secrets leak into errors, logs or traces.
7. **Versioned contracts.** Capability descriptors, tools and presets carry versions; the registry records the contract version; compatible upgrades happen behind pinned versions with rollback.

## 5. Reference architecture

```mermaid
flowchart LR
  subgraph Client
    A[Host Model / OpenAI-compatible / DeepSeek] --> APP[createApp / DshApp / HTTP gateway]
    B[DSH runtime agents] --> APP
    C[Go / Python / browser clients] --> APP
  end
  subgraph ControlPlane[Optional enterprise control plane]
    REG[Capability Registry: local dsh.capabilities.json / Postgres policy store]
    POL[Policy: tenant/app allowlist, approval, quota]
    AUD[Audit + OTel / Prometheus]
  end
  APP --> ROUTER[Capability Router]
  ROUTER --> WEB[Native pack: web, read-only fallback]
  ROUTER --> NOTIFY[Native pack: notify, no model tools]
  ROUTER --> PRESETS[Official DSH presets: todo, time-context, tool-web, plan-mode, tool-goal, ...]
  ROUTER --> DSP[Tool-capable DSH plugin adoption: warm worker]
  ROUTER --> MCP[MCP provider: mcpTool / mcp extensions]
  ROUTER --> HTTP[HTTP / OpenAPI / business connectors]
  PRESETS --> W1[DSH runtime worker]
  DSP --> W1
  W1 --> PLG[Official DSH presets / adopted DSH plugins: pinned, in child process]
  REG --> ROUTER
  POL --> ROUTER
  ROUTER --> AUD
  STORE[(Shared checkpoints / ledger / knowledge / memory; Postgres capability policy)] --> REG
```

Data plane:
- `CapabilityRouter` resolves a capability/tool name to a provider for the current tenant/app, applying policy and allowlists before invocation; unallowlisted or disabled capabilities are not exposed or fail closed.
- Native `web` tools run in-process as host `BusinessTool`s (read-only, low latency, host authorization/approval/audit). The `notify` pack is an outbound adapter with no model tools.
- Official DSH presets and adopted DSH plugins run inside the DSH runtime worker (DSH child process); the router invokes their tools over a private loopback/JSON-RPC protocol with the warm harness. DSH plugin code never runs in the host.
- MCP and HTTP connectors keep their existing adapters (`mcpTool`, `openApiGetTool`, etc.) and wrap them with the same capability metadata/policy/health/audit.

Control plane:
- Optional. Local `dsh.capabilities.json` + plugin/preset pins are the default; enterprise deployments use the file/memory/PostgreSQL policy store (CAS, refresh TTL, fail-closed), per-tenant quotas and best-effort audit events/sinks. Remaining: P3 preset deeper install/review and optional sibling split (evaluated/deferred) (Studio policy editor + capability audit view implemented; shared PostgreSQL quota implemented).

## 6. Core contracts

The new public subpath `@yuhangwu97/dsh-app-sdk/capabilities` (exports 60 → 61; root stays 18) is the only public surface for installing, enabling and calling capabilities; provider implementations stay behind the `CapabilityProvider` contract. Implemented in `src/capabilities/` (`types.ts`, `policy.ts`, `registry.ts`, `web-provider.ts`, `dsh-plugin.ts`, `cli.ts`, `index.ts`). `index.ts` exports:

```ts
// types (src/capabilities/types.ts)
export type CapabilitySource = 'native' | 'dsh-plugin'
export interface CapabilityTool { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean; origin?: string; originalName?: string }
export interface CapabilityBlockedTool { name: string; reason: string }
export interface CapabilityHealth { state: 'ready' | 'degraded' | 'unavailable'; code?: string; detail?: string }
export interface CapabilityDescriptor { id: string; source: CapabilitySource; version: string; tools: readonly CapabilityTool[]; blocked: readonly CapabilityBlockedTool[]; health: CapabilityHealth }
export interface CapabilityInvokeContext { principal: Principal; app?: string; signal: AbortSignal }
export interface CapabilityProvider {
  readonly id: string
  readonly source: CapabilitySource
  readonly version: string
  describe(): Promise<{ tools: readonly CapabilityTool[]; blocked?: readonly CapabilityBlockedTool[]; health: CapabilityHealth }>
  invoke(tool: string, args: Record<string, unknown>, context: CapabilityInvokeContext): Promise<string>
  close?(): Promise<void>
}
export interface CapabilityPolicy {
  version: 1
  deny?: readonly string[]
  tenants?: Record<string, { allow?: readonly string[]; deny?: readonly string[]; apps?: Record<string, { allow?: readonly string[]; deny?: readonly string[] }> }>
}

// policy helpers (policy.ts)
parseCapabilityPolicy, readCapabilityPolicy, writeCapabilityPolicy, isCapabilityAllowed, isCapabilityExposed,
enableCapabilityTool, disableCapabilityTool

// runtime (registry.ts)
createCapabilityRuntime(options?: CapabilityRuntimeOptions): Promise<CapabilityRuntime>
interface CapabilityRuntime {
  readonly tools: readonly BusinessTool[]
  readonly providers: readonly CapabilityProvider[]
  toolsFor(scope: { tenant: string; app?: string }): readonly BusinessTool[]
  list(): Promise<readonly CapabilityDescriptor[]>
  health(): Promise<readonly { providerId: string; source: string; version: string; health: CapabilityHealth }[]>
  call(tool: string, args: unknown, options: { tenant: string; user: string; app?: string; signal?: AbortSignal }): Promise<string>
  close(): Promise<void>
}

// providers, CLI and packs
nativeWebProvider(options?: WebToolsOptions): CapabilityProvider
dshPluginProvider(options: { plugins: string | URL | readonly Plugin[]; timeoutMs?: number; maxTenants?: number }): CapabilityProvider
capabilitiesCommand(args, { json?, signal? }), capabilitiesUsage
// re-exported from src/connectors/web.ts and src/connectors/notify.ts
webSearch, webFetch, webTools, searchWeb, fetchWeb, createNotifier, notifyChannel, notify, verifyNotifySignature, notificationId, ...
```

`createCapabilityRuntime` options: `providers?` (custom/native providers evaluated after built-ins; duplicate provider ids fail closed), `web?: WebToolsOptions | false` (native web pack; default enabled), `plugins?: string | URL | readonly Plugin[] | false` (installed DSH plugin manifest; default disabled), `policy?` (inline policy, takes precedence), `policyFile?` (local policy file; a missing file is the empty policy), `app?` (default app scope), `authorize?` (extra host hook `(principal, tool, args) => boolean | Promise<boolean>`, called after policy resolution).

Policy semantics (implemented in `policy.ts`, enforced by `registry.ts`):
- Local policy file `dsh.capabilities.json` (CLI default; `--config` overrides): `version: 1`, optional global `deny`, per-tenant `allow`/`deny`, optional per-app `allow`/`deny`. Limits: 256 KiB, 1,024 entries (4,096 table entries); a missing file is the empty policy; invalid JSON, unknown keys, bad names, symlinks or oversized files fail closed with `INVALID_INPUT`; writes are atomic (`0600`).
- **Native read-only tools are enabled by default** unless a global/tenant deny blocks them; **every other tool** (installed DSH plugin tools, official presets, non-read-only native tools) requires an allow entry for the tenant, or for the app when the app entry defines its own allow list. Global and app denies always win; an app-level allow list is authoritative for that app and replaces the tenant allow/deny defaults.
- `enableCapabilityTool`/`disableCapabilityTool` (and `dsh-app capabilities enable|disable <tool...> --tenant t [--app a]`) update the local policy: enable adds to allow and removes from that scope's deny; disable adds to deny and removes from allow.
- `tools`/`toolsFor` expose only tools allowed by the policy; `list()`/`health()` report provider health and blocked tools. Blocked tools (invalid name, unsupported input schema) stay unexposed; colliding tools get deterministic host aliases with `originalName`/`origin` on the descriptor and the original name passed to `provider.invoke` (native `web` tools keep their names). Plugin provider tools are normalized `readOnly: false` regardless of plugin metadata (host-declared only).

Router/runtime behavior:
1. Expose only capabilities/tools allowed by the local policy as above; omit blocked/unhealthy/unavailable tools (for example DSH plugins when DSH is absent) and report them via `blocked`/`health`/`list`.
2. Check host authorization before any provider call: policy allow, optional host `authorize` hook, the tool's `checkAccess` before and after invocation; the `BusinessTool` wrapper also validates arguments against the compiled schema and checks `AbortSignal`. P1: native `web` is read-only; `notify` has no model tools; adopted plugin tools are allowlisted read/allowlisted tools; capability-level write approval is P2.
3. Enforce schema validation, argument bounds and output bounds: capability runtime output is bounded to **63,000 UTF-8 bytes** with an explicit `…[truncated]` suffix; provider failures map to fixed codes; timeouts/aborts become `ABORTED`.
4. The first declaration of a tool name keeps it; **native `web` tools are processed first and keep their names**. A later colliding tool (a DSH plugin tool colliding with native `web`, with another plugin, or a duplicate inside one provider) gets a deterministic host alias from its `origin` (DSH plugin id) or provider id plus the original name: sanitize non-`[A-Za-z0-9_]` to `_` and strip leading underscores, use `dsh` if empty, prefix `dsh_` if not starting with a letter; base `<prefix>_<original>` truncated to 64 characters; further collisions append `_2`, `_3`, ... (shortening the base to stay ≤64). Aliases are deterministic for the same provider/manifest order; changing plugin order can change them. Invalid tool names and unsupported input schemas still fail closed (blocked/unexposed, never aliased). Aliased descriptors carry `originalName` and `origin`; policy allowlists, model tools, approvals/audit and CLI `call` use the canonical alias; the original colliding name is not separately callable; `provider.invoke` receives the original tool name internally.
5. Emit existing run trace/audit/metrics through the host tool invocation path; never include args, prompts, credentials, PII or raw provider bodies.
6. Map failures to existing fixed codes: `DENIED` (unauthorized/disabled/not allowed/unknown tool), `NOT_CONFIGURED` (capability/tool/provider not configured), `INVALID_INPUT`/`INVALID_OUTPUT` (malformed request/response; output over bounds), `TOOL_FAILED` (provider/tool failure), `ABORTED` (cancel/deadline), `TENANT_BUSY` (per-tenant worker capacity/quota/backpressure), `RUNTIME_FAILED` (worker crash/DSH runtime failure). no 27th `DshError` code: keeping 26 was decided (see Decisions); missing DSH is reported as provider health `unavailable` with code `DSH_UNAVAILABLE`.

## 7. Capability sources

### 7.1 Built-in native packs (only `web` and `notify`)

| Pack | Tools | Implementation | Security/enterprise |
| --- | --- | --- | --- |
| `web` | `web_search`, `web_fetch` | Implemented in `src/connectors/web.ts`: `webSearch`, `webFetch`, `webTools`, `searchWeb`, `fetchWeb`; keyless DuckDuckGo HTML search plus `brave`/`tavily`/`exa`/`serper`/`custom` providers; fetch with host allow/deny lists, SSRF/private/link-local/metadata block, `redirect: 'error'`, content-type allowlist, no cookies/credentials, HTML-to-text/Markdown, citations; bounds: 10 results, 500-char query, 2048-char URL, search 15 s default/60 s max and 1 MiB default/4 MiB max, fetch 20 s default/60 s max and 4 MiB default/max, 60,000 max chars, 63,000-byte output cap, 10 links | Host-owned keys (`apiKey`/`apiKeyEnv`; provider endpoints host-only); read-only; tenant/app policy + optional host `authorize` hook; optional per-tenant provider allowlist; `allowPrivate` is test-only opt-in. Host-mode and enterprise-controlled fallback; official DSH web presets (`dsh-tool-web`, `dsh-web-fetch-http`) are the preferred web capability when the DSH runtime is present |
| `notify` | (no model tools) | Implemented in `src/connectors/notify.ts`: `createNotifier`, `notifyChannel`, `notify`, `verifyNotifySignature`, `normalizeNotifyEvent`, `notificationId`, `notificationEvents`, `NOTIFY_EVENT_TYPES` (`approval.pending`, `question.pending`, `run.completed`, `run.failed`, `capability.installed`, `system`); channels `webhook` (HMAC-signed, stable event ID) + `feishu` (card/text + optional custom-bot signature); event `subject` + `text` (≤4 KiB UTF-8); notifier `timeoutMs` default 10 s (1–60,000), `retries` 0–3 (only network/timeout/429/5xx), `concurrency` 1–16, optional `tenant`/`allowHosts`/`allowPrivate`, private-address block; multi-channel partial failures; Studio admin **Capabilities** page/API implemented (channels, store-backed per-tenant test history with in-memory fallback, Send test notification, best-effort `capabilityNotify` audit; no durable outbox) | Host-owned webhook/bot secrets; no model tools; bounded payload; SSRF/host allowlist guards; no PII/secrets in logs; audit/metrics via host integration |

No native `planning` or `memory` packs:
- **Planning, goals and todo** reuse the existing SDK durable workflows/approvals/checkpoints (`workflow({ durable })`, `approvalCheckpoint`, tool approval) plus the verified official DSH presets (`todo`, `plan-mode`, `tool-goal`, `tool-skill`, ...). A plan-review presentation belongs in Studio panels/documents; no new native planning engine or plan artifact.
- **Memory** reuses existing SDK conversation memory, knowledge stores and official DSH presets (context/skill/session presets). Model-facing memory tools (`remember`/`recall`/`forget`) are **not** built in P1/P2; they are a P3 optional item only if an official DSH gap is proven and the host approves/ACLs are designed.
- Web search/fetch and notifications are the only native packs because the first is the host-mode/enterprise-controlled fallback for the official web presets and the second is an outbound integration the official preset catalog does not provide as a host-owned adapter.

### 7.2 Official DSH presets first (verified catalog, implemented)

The **verified official preset catalog** is `examples/dsh-plugins.json` (all entries `@deepseek-ai/*` pinned at `0.3.0-rc.4`; **four manifest-verified presets** — `todo`, `time-context`, `tool-jobs`, `timeline`), plus docs-only install commands for the remaining safe official presets (including `tool-present`, whose probe presents a host path and is platform-dependent). Verify entries with `dsh-app plugins verify examples/dsh-plugins.json` or `dsh-plugin test` (`verify` passes for all four manifest presets); install with `dsh-app plugins install <id>` (catalog entries) or `dsh-app plugins install @deepseek-ai/<pkg>@0.3.0-rc.4 --trust` (docs-only packages); enable tools per tenant/app with `dsh-app capabilities enable <tool...>`.

Manifest-verified presets (four; with probes/context markers):

| Preset id | Package | Tools | Probe / marker |
| --- | --- | --- | --- |
| `todo` | `@deepseek-ai/dsh-tool-todo` | `todo_write` | probe `todo_write` (1 pending) with `allowParallelInProgress: false` |
| `time-context` | `@deepseek-ai/dsh-time-context` | (context only) | `contextIncludes: "Time sampled while preparing turn"`; `timeZone: UTC` |
| `tool-jobs` | `@deepseek-ai/dsh-tool-jobs` | `job_output`, `job_list`, `job_kill` | probe `job_list` → `(no background jobs)` |
| `timeline` | `@deepseek-ai/dsh-timeline` | `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply` | probe `timeline_pull`; `config.allowTodo: true` so it composes with `todo` |

Docs-only official presets in P1 (install the pinned package with `--dry-run` then `--trust`; not manifest entries until verified with plugin-kit/DSH matrix): `tool-web` (`@deepseek-ai/dsh-tool-web`), `web-fetch-http` (`@deepseek-ai/dsh-web-fetch-http`), `tool-ask-user` (`@deepseek-ai/dsh-tool-ask-user`), `plan-mode` (`@deepseek-ai/dsh-plan-mode`), `tool-goal` (`@deepseek-ai/dsh-tool-goal`), `tool-schedule` (`@deepseek-ai/dsh-tool-schedule`), `tool-skill` (`@deepseek-ai/dsh-tool-skill`), `session-search` (`@deepseek-ai/dsh-experimental-session-search`), `auto-review` (`@deepseek-ai/dsh-experimental-auto-review`), `token-meter` (`@deepseek-ai/dsh-token-meter`) and `tool-present` (`@deepseek-ai/dsh-tool-present`; probe presents a host path — platform-dependent; install with `dsh-app plugins install @deepseek-ai/dsh-tool-present@0.3.0-rc.4` and verify on your platform).

- **Explicitly excluded from app-runtime presets:** `dsh-tool-fs`, `dsh-tool-fs-search`, `dsh-tool-bash`, `dsh-tool-pwsh`, `dsh-pwsh-sandbox`, `dsh-tool-terminal`, `cordis*`, `worktree*` and `office-frame*`. The SDK's DSH child deliberately disables OS tools; host-owned tools and explicit DSH web/desktop setups remain the path.
- When the DSH runtime is present, official web presets are the preferred web capability; the native `web` pack is the host-mode/enterprise-controlled fallback (no key/DSH requirement, or tenant-specific provider control).
- Presets are catalog/presets/docs entries, not generic third-party plugins: they are official DSH capabilities enabled by explicit allowlist for a tenant/app, pinned and verified; their tools use the same `dshPluginProvider`/warm-worker adoption path (tools are `readOnly: false` and require an allowlist entry). The `timeline` preset's `config.allowTodo: true` keeps it composable with `todo`. Skill packs use the existing skill loader/`dsh-app add skill`/`.dsh/skills`; do not bundle third-party skills.
- Official DSH connector bundles (Feishu, WeCom, DingTalk, Tencent Meeting, Notion, Tencent Docs, Linear) are listed in `examples/dsh-connectors.json` (7 bundles) and `dsh-app connectors list [term] [--json]`; install them at the DSH profile level with `dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4` (not app-runtime presets; host-owned OAuth/permissions). The `dsh-app connectors install` wrapper is not implemented (remaining optional decision).

### 7.3 Tool-capable DSH plugin adoption (thin layer)

Reuse the existing install path unchanged: `dsh-app plugins install <package[@version]|github:owner/repo[/dir][#sha]|id>` plus `--dry-run`, `--trust`, `--options`, `--config` and exact pins in `plugins.json` + `.dsh-plugins` store. Only plugins that expose **tools** are adopted (tools mapped to SDK `BusinessTool`s); skills go through the existing skill loader/packs; UI, context, session and service plugins are catalog/presets/docs only and are not adopted as model tools. Install scripts stay off. Default: no plugin tool is enabled for any tenant/app until explicitly allowlisted.

P1 implementation: `dshPluginProvider({ plugins, timeoutMs?, maxTenants? })` (options: `plugins` = installed `plugins.json` path/URL or explicit plugin entries; per-invocation `timeoutMs`; per-tenant warm worker pool max `16`; over capacity throws `TENANT_BUSY`). It describes adopted tools with `readOnly: false` and intrinsic `requiresApproval: true` by default (explicit `readOnlyTools`/`readOnlyPlugins` opt safe tools/plugins into read-only; `writeTools` overrides), plus `origin` (owning plugin id or `dsh-plugin`) and `originalName` when a deterministic host alias was assigned; unsupported input schemas are recorded as blocked (`health: degraded`, code `blocked-tools`); when DSH is missing or cannot start, the provider reports `health: unavailable` (code `DSH_UNAVAILABLE`) and no tools are exposed. Adopted tools are allowlisted by host policy (native read-only tools are the only default-enabled tools) using the **canonical name** — for a colliding plugin tool that is its deterministic host alias (`<prefix>_<original>`, `_2` suffix; native `web` tools keep their names; see §6). Invalid names are blocked/unexposed (fail closed); collisions are aliased, not blocked, and `provider.invoke` receives the original tool name.

```sh
dsh-app plugins install <tool-capable-plugin>@<exact-version> --dry-run
dsh-app plugins install <tool-capable-plugin>@<exact-version> --trust
dsh-app capabilities enable <tool1> <tool2> --tenant shop --app returns
```

Adoption lifecycle:
1. **Verify**: exact package pin + plugin-kit `test`/`report` + DSH 0.3 compatibility matrix; manifest/probe must pass; install scripts off.
2. **Install**: existing `plugins install --trust` into the plugin store; `plugins.json`/`.dsh-plugins` hold the pins; `dsh-app capabilities list|tools` loads the manifest (`--manifest`, default `plugins.json`) and reports adopted tools.
3. **Adopt**: `dshPluginProvider` starts a warm worker per tenant (the probe worker for `describe()`), loads installed tool-capable plugins and their tool inventory; the first declaration keeps its name, colliding tools get deterministic host aliases (`<prefix>_<original>`, `_2` suffix; `originalName`/`origin` recorded) with descriptors/schemas; invalid names/unsupported schemas are blocked.
4. **Enable**: tenant/app admin allowlists tool names (`dsh-app capabilities enable <tool...> --tenant t [--app a]` writes `dsh.capabilities.json`); default is no plugin tool enabled until explicitly allowlisted.
5. **Invoke**: host policy/authorization → warm worker invocation → output validation → host trace/audit. Plugin tools run inside the DSH runtime subprocess (worker), never in the host.
6. **Disable/remove/upgrade**: disable immediately (policy deny stops exposure/authorization); upgrade requires a new verified pin; remove deletes the plugin from `plugins.json`/`.dsh-plugins` and re-adopts the manifest. Postgres registry/CAS/rollback is P2.

Tool classification: native `web` tools are read-only; DSH plugin tools are always normalized `readOnly: false` for policy/default exposure, and carry intrinsic `requiresApproval: true` unless the host explicitly trusts them via `readOnlyTools`/`readOnlyPlugins` (still allowlisted). `writeTools` forces approval. Plugin metadata is never trusted for read-only classification. P1 adopts plugin tools as allowlisted read/allowlisted tools; write-tool approval for plugin tools is P2. Tool names are canonical (aliases for collisions are deterministic; `originalName`/`origin` recorded); invalid names and unsupported schemas are blocked (fail closed); policy/approvals/audit/CLI `call` use the canonical alias; native web tools keep their names.

### 7.4 MCP and HTTP/OpenAPI capabilities (existing adapters; outside the capability provider SPI in P1)

Existing `mcpTool`, `dsh.extensions.json` MCP entries, `openApiGetTool`, `feishuDocumentTool`, `giteaIssueTool`, `postgresLookupTool` and business/OpenAPI connectors remain existing SDK adapters with their current authorization/audit/limits; they are **not** new capability provider sources in P1 (`CapabilitySource` is `native` or `dsh-plugin`). The existing per-call connection model stays (lazy MCP import, per-call stdio/HTTP, AbortSignal). Official DSH connector bundles (Feishu/WeCom/DingTalk/Notion/Tencent Docs/Linear/Tencent Meeting) are listed in `examples/dsh-connectors.json`; `dsh-app connectors list` displays them and `dsh-app connectors install <id|package> --trust` runs the fixed DSH profile command at DSH profile level (not an app-runtime preset).

## 8. DSH plugin worker runtime (P0 outcome, implemented as `createPluginWorker`)

P0 proved and P1 ships the **warm DSH plugin harness** in `src/runtime/plugin-worker.ts` (+ shared `src/runtime/plugin-worker-core.ts`): `createPluginWorker({ plugins, timeoutMs?, signal? })` (sync; returns `{ tools(options?), invoke(tool, args, { signal?, timeoutMs? }), close() }`) keeps **one `DeepSeekHarness` subprocess warm** (sdk-minimal profile, loopback scripted-model endpoint, same plugin profile patch as the runner) across calls, without starting a DSH runtime per call. `invoke` returns `{ tool, text }`; `tools()` items carry an optional owning `plugin` id.

Measured on DSH 0.3.0-rc.4 / Node 24.24.0 with calculator `evaluate_expression`: first call **≈1.1–1.3 s** (harness start + plugin load), warm calls **≈37–43 ms**, versus `callPluginTool` **≈1.1–2.0 s** per call (suite run: baseline 1565 ms, cold 1344 ms, warm 43 ms, warm2 37 ms). The fallback remains a pre-warmed per-call DSH worker pool behind the same provider API; the router/provider contract does not depend on the mechanism.

Worker behavior and safeguards (implemented):
- Calls are **serialized FIFO per harness**; each `invoke` gets a fresh DSH session while plugin module state persists in the child. Parallel/tenant isolation uses a **pool of workers**; the capability provider keeps per-tenant warm workers (default max 16; over capacity → `TENANT_BUSY`).
- Declared-tool enforcement, tool inventory/context-marker checks, JSON arguments ≤**64,000 bytes** rejected before harness start, DSH/Ajv schema validation; the receipt is accepted only from the matching `call_0` `tool_result` (model text is never returned); tool output ≤**4 MiB** (else `INVALID_OUTPUT`).
- Abort/timeout → `ABORTED` promptly; child teardown continues in the background and the next call waits and starts a fresh harness. A crashed harness → `RUNTIME_FAILED` once, then auto-restart on the next call. `close()` is idempotent and reaps the child. Environment is scrubbed, a private temp root is used, and the loopback model endpoint uses token authentication; sdk-minimal is non-interactive (no user questions/approval prompts).
- DSH 0.3 quirk: large tool outputs trigger a `CONTEXT CHECKPOINT COMPACTION` auxiliary model request before the receipt; the worker answers it neutrally and accepts only the `call_0` `tool_result` as receipt (model-call bound is 8 for calls).
- Existing `callPluginTool`/`describePluginTools` behavior is unchanged (shared helpers were refactored; the call path also tolerates the compaction request). Plugin tools run only inside the DSH child subprocess; the provider holds a thin worker client and never imports DSH plugin modules into the host process. Worker crash/timeout never affects the host gateway or other tenants.

## 9. Enterprise control plane (optional)

| Concern | Implemented in `capabilities` | Implemented in P2 / remaining |
| --- | --- | --- |
| Registry / policy | Local `dsh.capabilities.json` (256 KiB, `version: 1`, `deny`, per-tenant and optional per-app `allow`/`deny`, 1,024-entry cap) + `plugins.json` manifest pins; native read-only tools enabled by default, every other tool (plugin tools, presets) requires an explicit allowlist entry; app allow list is authoritative; atomic `0600` writes; `list`/`tools`/`enable`/`disable` CLI | Postgres capability registry/policy store: shared across nodes, CAS/versioned, per-tenant enablement/allowlists, provenance and audit admin; TTL read cache; rollback to previous version |
| Tenancy/RBAC | Tenant/app/user scope resolved from the host principal and policy; CLI `dsh-app capabilities` admin commands (`--tenant`, `--app`) write local policy; optional host `authorize` hook | Existing tenant/app/member model + Studio SSO/OIDC/RBAC; capability admin role separate from app user roles; every enable/disable/invoke audited |
| Approvals | Existing tool approval (static + conditional `required`) works for host tools; native web is read-only; notify has no model tools; adopted DSH plugin tools are allowlisted and default intrinsic `requiresApproval: true` (trusted read-only opt-in via `readOnlyTools`/`readOnlyPlugins`) | Reuse `approvalCheckpoint`; policy `approval` classification remains additive; reviewer separation and reconcile receipts preserved; DSH plugin writes never take the direct path without a configured approval reviewer |
| Audit | Existing run trace/audit/metrics via the host tool invocation path (capability/tool/provider/outcome); no args/prompts/secrets/PII | Append-only audit events (`capability.install|verify|enable|disable|upgrade|rollback|invoke|deny|error`), existing audit sink, Studio admin view |
| Quota/rate limits | Per-tenant warm worker pool cap (`maxTenants` 16 → `TENANT_BUSY`); bounded args/output; policy scope | Per tenant/app/capability/provider requests/minute, concurrency, token/cost budget; per-tenant circuit breaker; worker queue bounds |
| Secrets | Host env/config only; web provider keys (`apiKey`/`apiKeyEnv`) and notify webhook/bot secrets stay host-owned; worker env scrubbed | Per-tenant provider keys resolved by the host; no credentials in registry, logs, traces or errors; DSH credentials stay in the DSH package boundary |
| Observability | `dsh-app capabilities list|tools` and `runtime.list()`/`health()` (provider health/blocked tools), job trace + audit via host; no prompt/PII content | OTel spans + Prometheus metrics (calls, errors, p95 latency, worker pool/queue depth, circuit state, health); no prompt/PII content |
| High availability | Single-node local mode; clear degraded status (`DSH_UNAVAILABLE` health when DSH is absent); native web/notify still work | Stateless API/gateway nodes behind a load balancer; shared Postgres stores; independently restartable worker pools; rolling upgrade/rollback; DSH absent → native packs ready, DSH capabilities unavailable |

Degraded modes: DSH optional packages absent → native `web`/`notify` and host apps ready; DSH plugin tools are unavailable/omitted with health status (`DSH_UNAVAILABLE`; no silent fallback that bypasses authorization); worker down → provider unhealthy, other providers unaffected; Postgres policy store unavailable → `RUNTIME_FAILED` fail-closed (no stale policy fallback, no split-brain writes); no local outbox replay.

**Studio panel and API (implemented):** the admin-only **Capabilities** page (English nav label, under 安全与合规 after 操作审计) shows read-only provider/tool inventory, policy state (`dsh.capabilities.json`, `plugins.json`), notification channels, recent test results (store-backed per tenant when the console CheckpointStore is available, otherwise in-memory fallback; last 20) and a **Send test notification** button. Three endpoints, all requiring an authenticated **admin** session (reviewer/auditor/member `403 DENIED`; no/unknown token `401`; cross-origin GET/POST `403`; POST also requires `Origin` equal to the Studio origin, `X-Console-Tenant` equal to the session tenant, `Content-Type: application/json` and a JSON object body ≤4,096 bytes): `GET /api/capabilities[?app=<scope>]`, `GET /api/capabilities/notifications` and `POST /api/capabilities/notifications/test`. Env channels are `NOTIFY_WEBHOOK_URL`/`NOTIFY_WEBHOOK_SECRET` and `FEISHU_WEBHOOK_URL`/`FEISHU_WEBHOOK_SECRET`. Notification test history persists per tenant in the console CheckpointStore (`studio.capabilities.notifications.v1.<sha256(JSON.stringify([tenant]))>`; one JSON array per tenant, newest-first, hard max 20; store authoritative, in-memory fallback for unsaved entries; corrupt history fails closed on append and falls back on read; no TTL/pagination/export; fixed result fields only, no URLs/secrets/args/PII). Each test send also appends a `capabilityNotify` audit event to the tenant console state (`events`, visible in `GET /api/state` + Studio Operations Audit under `发送通知测试` with ok/fail, channels, failed count, app scope and failure code; `{ actor, action: 'capabilityNotify', target: <app scope or 'notifications'>, at, requestId: <notification id>, capabilityNotify: { ok, app?, channels, failed, results, code? } }`, no URLs/secrets/subjects/text/args/PII). History and audit writes are best-effort and never fail the notification response; refused/no-op requests (`NOT_CONFIGURED`, `DENIED`, `INVALID_INPUT`, non-admin, GET) write neither; loopback/private targets are blocked unless `capabilities.allowPrivateNotify: true`; missing channels → `503 NOT_CONFIGURED`, invalid channel config → `400 INVALID_INPUT`, invalid policy file → `400 INVALID_INPUT`; DSH absent → `200` with native `web` ready plus `dsh-plugins` `unavailable` (`DSH_UNAVAILABLE`). No new options on `ConsoleHttpOptions.capabilities`; the service uses the console store automatically through `EnterpriseConsole` methods `capabilityNotificationHistory`, `appendCapabilityNotification`, `auditCapabilityNotification` (internal service in `studio/src/console/capabilities.ts`; options `root`, `env`, `allowPrivateNotify`, `providerCacheTtlMs` default 30 s, `notifyTimeoutMs` default 8 s stay on `ConsoleHttpOptions`/`MultiTenantConsoleHttpOptions.capabilities`). The UI shows `Original name: <originalName>` under aliased tools, notes stored-vs-in-memory history, and refreshes `GET /api/state` best-effort after a test send before reloading capabilities.

## 10. Error handling

P1 reuses existing `DshError` codes only: `DENIED` (unauthorized, disabled, not allowlisted or unknown tool), `NOT_CONFIGURED` (capability/tool/provider not configured), `INVALID_INPUT`/`INVALID_OUTPUT` (request/response validation; output over bounds), `TOOL_FAILED` (provider/tool failure), `ABORTED` (cancel/deadline, including warm-worker abort/timeout), `TENANT_BUSY` (per-tenant worker capacity/quota/backpressure), `RUNTIME_FAILED` (worker crash/DSH runtime failure). The 27th code `CAPABILITY_UNAVAILABLE` was considered and rejected: keep the 26 codes (see Decisions); unavailable/disabled states map to existing codes and provider health. Unavailable/disabled capabilities are omitted from exposed model tools with health status (missing DSH → provider health `unavailable`, code `DSH_UNAVAILABLE`; blocked tools recorded in `blocked`); direct invocation fails closed with an existing code; no silent authorization bypass.

## 11. Packaging, repository layout and CLI

**Packaging decision (P1, implemented): put the thin capability layer in CORE.**
- New public subpath `@yuhangwu97/dsh-app-sdk/capabilities` (exports **60 → 61**; root stays **18**); new `src/capabilities` layer in the 5-layer guard (check-layers: **203 files / 938 internal imports / 0 violations** at P1; architecture/README/site counts still need the P1 doc update).
- `dsh-app capabilities` CLI is implemented in `src/capabilities/cli.ts` and wired through core CLI; the DSH warm plugin harness is `src/runtime/plugin-worker.ts` + `src/runtime/plugin-worker-core.ts` at the DSH adapter boundary; no new root runtime exports. P1 local policy lives in `dsh.capabilities.json`; installed plugin pins stay in `plugins.json`/`.dsh-plugins`.
- **No fifth npm package in P1.** The sibling `@yuhangwu97/dsh-app-capabilities`/packs package and a separate runtime service are rejected for P1 (Studio/plugin-kit/client first npm publication is still pending; avoids release friction); revisit only if the layer outgrows the core subpath.

Layout (implemented):
```
src/capabilities/index.ts      # public subpath barrel: types, policy helpers, runtime, providers, CLI, web/notify re-exports
src/capabilities/types.ts      # CapabilitySource/Tool/Descriptor/Provider/Policy contracts
src/capabilities/policy.ts     # dsh.capabilities.json parse/read/write/allow/expose/enable/disable
src/capabilities/registry.ts   # createCapabilityRuntime: policy + providers + BusinessTool exposure + call/list/health
src/capabilities/web-provider.ts   # nativeWebProvider (read-only web tools; source 'native')
src/capabilities/dsh-plugin.ts     # dshPluginProvider: per-tenant warm DSH worker pool (max 16)
src/capabilities/cli.ts        # dsh-app capabilities list|tools|call|enable|disable
src/capabilities/version.ts    # sdk version helper
src/connectors/web.ts          # native web pack: webSearch, webFetch, webTools, searchWeb, fetchWeb
src/connectors/notify.ts       # native notify pack: createNotifier, notifyChannel, notify, verifyNotifySignature, ...
src/runtime/plugin-worker.ts   # createPluginWorker: warm DeepSeekHarness subprocess (shared with plugin-worker-core.ts)
studio/src/console/capabilities.ts # Studio read-only capabilities view + notification test service
studio/console/app.js          # Studio admin Capabilities page
docs/capabilities.md + docs/capabilities.zh-CN.md # user docs + site page
```

CLI (implemented; `capabilitiesUsage`):

```sh
dsh-app capabilities list [--tenant t] [--app a] [--manifest file] [--config file] [--json]
dsh-app capabilities tools [--tenant t] [--app a] [--manifest file] [--config file] [--json]
dsh-app capabilities call <tool> [json|--file args.json] [--tenant t] [--user u] [--app a] [--manifest file] [--config file] [--timeout ms] [--json]
dsh-app capabilities enable|disable <tool...> [--tenant t] [--app a] [--config file] [--json]
# install stays on the existing path:
dsh-app plugins install <tool-capable-plugin>@<exact-version> --trust
```

Defaults: `--config` is `dsh.capabilities.json`; `--manifest` is `plugins.json`; call arguments are JSON (positional or `--file`) ≤64,000 bytes; `--tenant` defaults to `local`, call `--user` defaults to `cli`; `enable`/`disable` write the local policy (tool names, not capability ids); `list`/`tools` work in host mode without DSH plugins or a policy file (native read-only web tools are listed; DSH plugin tools are reported unavailable/omitted when DSH is absent).

Programmatic API (implemented; subpath `@yuhangwu97/dsh-app-sdk/capabilities`):

```ts
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { createCapabilityRuntime, nativeWebProvider, dshPluginProvider, notifyChannel } from '@yuhangwu97/dsh-app-sdk/capabilities'

const runtime = await createCapabilityRuntime({
  web: { search: { provider: 'duckduckgo' }, fetch: { allow: ['docs.example.org'] } },
  plugins: './plugins.json',          // installed DSH plugins (manifest/URL/entries); false/omitted disables
  policyFile: './dsh.capabilities.json', // missing file = empty policy; native read-only tools enabled by default
  // optional: authorize: (principal, tool, args) => boolean, providers: [...]
})

const agent = createAgent({
  model: 'deepseek',
  tools: [...runtime.tools], // or runtime.toolsFor({ tenant: 'shop', app: 'returns' })
  // a direct createApp 'capabilities' option is not part of P1; pass runtime tools to createAgent/createApp
})

const direct = await runtime.call('web_search', { query: 'dsh-app-sdk' }, { tenant: 'shop', user: 'lin' })
await runtime.close()

// Notifications are outbound only (no model tools): `subject` and `text` are required.
const channel = notifyChannel({ kind: 'webhook', name: 'ops', url: 'https://hooks.example.org/notify', secret: process.env.NOTIFY_SECRET })
await channel.send({ type: 'run.failed', tenant: 'shop', subject: 'Run failed', text: 'Run run-1 failed.' })
// Feishu custom bot: notifyChannel({ kind: 'feishu', webhookUrl: process.env.FEISHU_WEBHOOK_URL, secret: process.env.FEISHU_WEBHOOK_SECRET })
```

`nativeWebProvider` / `dshPluginProvider` can also be passed as custom `providers` (or used directly as `CapabilityProvider` implementations); built-in providers come first and duplicate provider ids fail closed.

## 12. Phasing and validation

| Phase | Scope | Status / validation |
| --- | --- | --- |
| P0 (spike) | Warm DSH plugin harness: persistent `DeepSeekHarness` subprocess across scripted tool-call runs; measure latency vs per-call `callPluginTool`; fallback pre-warmed per-call pool behind the same provider API | **Done**: first call ≈1.1–1.3 s, warm calls ≈37–43 ms, vs `callPluginTool` ≈1.1–2.0 s per call (suite: baseline 1565 ms, cold 1344 ms, warm 43 ms, warm2 37 ms); FIFO serialization, crash/abort/timeout recovery, output/arg bounds, compaction quirk verified; `test/plugin-worker.test.mjs` (11 tests) |
| P1 (complete) | Capability subpath contracts/policy/runtime/router (`@yuhangwu97/dsh-app-sdk/capabilities`, 60 → 61 exports; `src/capabilities` layer); native `web` pack + native `notify` pack (webhook/Feishu); tool-capable DSH plugin adoption via warm worker; deterministic host alias mapping for colliding plugin tools; `dsh-app capabilities` CLI; Studio Capabilities/Notifications panel + API; verified official presets catalog (4 manifest-verified + 11 docs-only); tests/docs/zh/counts/site | **Implemented**: subpath/policy/runtime/CLI, web/notify packs, `dshPluginProvider`, warm worker; alias mapping (native web keeps names; `<prefix>_<original>`, `_2` suffix; `originalName`/`origin`; policy allowlist uses alias); tests `capabilities.test.mjs`, `capability-cli.test.mjs`, `capability-web.test.mjs`, `capability-notify.test.mjs`, `plugin-worker.test.mjs`, `studio-capabilities.test.mjs`, `official-presets.test.mjs`; `check-layers` 203 files/938 imports/0 violations; `examples/dsh-plugins.json` four manifest-verified presets; Studio API/panel + docs/site/counts updated |
| P2 | **Implemented**: write-tool approval (policy `approval` + runtime `approval.reviewer`/`reconcile`/`summary` + createApp approvals flow); enterprise policy store (file/memory/Postgres CAS, `postgresHaPool`/Patroni, fail-closed) + per-tenant quotas + best-effort audit events; Studio persistent notification history + `capabilityNotify` audit; official connector catalog + `dsh-app connectors list`; P3 MCP presets catalog (`examples/mcp-presets.json`). **Remaining**: P3 memory pack implemented opt-in, P3 preset deeper install/review, optional sibling split (evaluated/deferred), existing limits. | Postgres HA/fail-closed tests; multi-node integration; quota/backpressure; secrets/PII checks; plugin write approval and reconcile |
| P3 | Reviewed MCP presets (vision/browser/computer-use/artifacts/providers/TUI/mobile) only; optional model-facing memory tools only if an official DSH gap is proven | MCP preset trust/allowlist docs; memory gap proof + approval/ACL tests if built; no native OS code |

## 13. Decisions

**Decided (A+ scope):**
1. Identity: enterprise agent application SDK + thin DSH capability consumption/governance layer; not another DSH, not a plugin marketplace/runtime replacement.
2. Native packs: only `web` + `notify`; no native `planning`/`memory` packs; planning/memory reuse existing durable/approval/knowledge/memory and official presets; memory tools only later if an official gap is proven.
3. Official presets first: verified official DSH 0.3 catalog (14 presets; §7.2); fs/bash/pwsh/terminal/cordis/worktree excluded from app-runtime presets; official web presets preferred when DSH runtime is present; native web pack is the host-mode/enterprise-controlled fallback.
4. Plugin adoption: tool-capable DSH plugins only; reuse `dsh-app plugins install`; default no plugin tool enabled until per-tenant/app allowlist; plugin code in the DSH worker subprocess; collisions use deterministic host aliases (native web keeps names; `<prefix>_<original>`, `_2` suffix; descriptor `originalName`/`origin`; policy allowlist/CLI use the alias; invalid names/unsupported schemas still blocked).
5. Write-tool approval: P1 adopted plugin tools are allowlisted read/allowlisted tools (`readOnly: false`); native web read-only; notify has no model tools; write-tool approval for plugin tools is P2.
6. Packaging: core subpath `./capabilities` (60 → 61 exports; root 18; new `src/capabilities` layer) + `dsh-app capabilities` CLI; warm plugin harness in core at the DSH adapter boundary; no fifth npm package in P1.
7. Control plane: local `dsh.capabilities.json` policy + plugin/preset pins default in P1; Postgres registry/tenant policy/quotas/audit admin/HA in P2.
8. DSH absent: native web/notify + host apps ready; DSH preset/plugin capabilities unavailable/omitted with health status (`DSH_UNAVAILABLE`); no silent authorization bypass.
9. Error handling: P1 reuses existing `DshError` codes (`DENIED`, `NOT_CONFIGURED`, `INVALID_INPUT`/`INVALID_OUTPUT`, `TOOL_FAILED`, `ABORTED`, `TENANT_BUSY`, `RUNTIME_FAILED`); no 27th `CAPABILITY_UNAVAILABLE` code (decided: keep 26; see Decisions).
10. Worker: `createPluginWorker` warm DSH plugin harness (persistent subprocess across calls; first call ≈1.1–1.3 s, warm calls ≈37–43 ms vs `callPluginTool` ≈1.1–2.0 s) preferred; pre-warmed per-call pool fallback behind the same provider API; per-tenant pool max 16; FIFO per harness; abort/timeout teardown continues in background and next call starts a fresh harness.
11. P1 complete; P2 implemented: write-tool approval; enterprise policy store/Postgres/quota/audit events; HA notes (stateless nodes + shared Postgres, per-node workers/quotas); Studio persistent history/audit; connectors catalog/CLI list; P3 MCP presets catalog. Remaining decisions are listed below and P3 preset install/review.

**Remaining:**
1. P3 preset deeper install/review (desktop/OS/client presets: 3 isolated verified, 7 failed, 3 skipped, 4 dry-run, 1 not-found, 2 not-applicable; all docs-only, no automatic install or app-runtime adoption).
2. Optional sibling package split — evaluated and deferred; keep the core `./capabilities` subpath, revisit only if the layer outgrows it (>~2–3k LOC/tests/independent cadence).
3. Existing limits (write approval global classification; direct writes can supply `approval.idempotencyKey` (business key hashed; legacy args-hash fallback warns in dev; no downstream transaction); suspended writes have no cross-run business-key dedupe; default `reconcile: null`; Studio policy editor local-file/raw-JSON only and audit two actions; `connectors install` needs a local DSH CLI; no DSH UI/shell/fs/desktop/vision).
