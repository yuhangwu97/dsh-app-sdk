# Capabilities: native web, notifications, and DSH plugin adoption

中文说明: [capabilities.zh-CN.md](capabilities.zh-CN.md)

`@yuhangwu97/dsh-app-sdk/capabilities` is the thin **DSH capability consumption and governance layer** of the SDK. `dsh-app-sdk` stays an enterprise agent application SDK (`createAgent`, `createApp`, gateway, knowledge, memory, approvals, workflows, Studio, clients; **18 root runtime exports**); this subpath lets applications use DSH ecosystem capabilities under the same enterprise controls — host authorization, tenant/app allowlists, bounded output, audit via the host tool path, and health reporting — without reimplementing DSH official capabilities, without putting DSH plugin code in the host, and without becoming another DSH or plugin marketplace.

The layer has two native packs and a DSH plugin adoption path:

| Source | What it is | Notes |
| --- | --- | --- |
| Native `web` (read-only) | Host-owned `web_search` and `web_fetch` tools | Host-mode / enterprise-controlled fallback; no DSH runtime or API key required (keyless DuckDuckGo default, configurable providers); SSRF-safe, allow/deny lists and bounded output. When the DSH runtime is present, official DSH web presets (`dsh-tool-web`, `dsh-web-fetch-http`) are the preferred web capability. |
| Native `notify` (no model tools) | Outbound notifications: generic HMAC-signed webhook + Feishu custom bot | Not exposed to the model; used by hosts/Studio for approval, question, run and system notifications; bounded payload, retries for safe statuses, SSRF/allowlist guards. |
| Native `memory` (P3, opt-in) | Model-facing `memory_remember`/`memory_search`/`memory_recall`/`memory_forget` with a host store seam (in-memory/file) | Opt-in via runtime `memory`; writes are approval-gated; reads default-enabled; tenant+user scoped; untrusted data; no silent capture; no Postgres store yet. |
| DSH plugin adoption | Installed tool-capable DSH plugins exposed as capability tools through a warm DSH plugin worker; local install registry (`.dsh-plugins/registry.v1.json`) + explicit `plugins rollback` | Reuses the existing `dsh-app plugins install` pins/trust path; **no plugin tool is exposed until explicitly allowlisted**; plugin code runs only in the DSH child subprocess. |

Planning/goals/todo reuse the existing SDK durable workflows/approvals/knowledge/memory plus official DSH presets; there is no native `planning` pack (the native `memory` pack is opt-in P3; see [Native memory pack](#native-memory-pack-p3-opt-in)), and MCP/HTTP/OpenAPI connectors remain the existing SDK adapters (`mcpTool`, `openApiGetTool`, etc.) rather than capability provider sources. See [enterprise capability layer design](enterprise-capability-design.md) and [capability packs research and plan](capability-packs-plan.md).

## Quick start (host mode, no DSH)

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { createCapabilityRuntime } from '@yuhangwu97/dsh-app-sdk/capabilities'

const capabilities = await createCapabilityRuntime({
  web: { search: { provider: 'duckduckgo' }, fetch: { allow: ['docs.example.org'] } },
  policyFile: './dsh.capabilities.json', // optional; a missing file is the empty policy
})

const agent = createAgent({
  instructions: 'Use web tools when the answer needs current public sources.',
  model: 'deepseek',
  tools: [...capabilities.tools], // or capabilities.toolsFor({ tenant: 'shop', app: 'returns' })
})

const result = await agent.run('What is new in the release notes?', { tenant: 'shop', user: 'lin' })
await capabilities.close()
```

Native `web` tools are read-only and allowed by default, so they appear in `capabilities.tools` without a policy file. DSH plugin tools are not exposed until a tenant/app allowlist entry exists (see [Policy](#policy-dshcapabilitiesjson)).

With the installed CLI (no DSH required for the native pack):

```sh
dsh-app capabilities list --tenant shop --app returns
dsh-app capabilities tools --json
dsh-app capabilities call web_search '{"query":"dsh-app-sdk release notes"}' --tenant shop --user lin
```

## Public subpath and exports

`@yuhangwu97/dsh-app-sdk/capabilities` is a public subpath (exports **60 → 61**; root stays **18**). It lives in the new `src/capabilities` layer (17 files: contracts, policy, runtime/router, approval, schema, policy stores, PostgreSQL store, quotas, audit, web provider, DSH plugin provider, CLI) under the 5-layer guard (`check-layers`: 203 files / 937 internal imports / 0 violations; capabilities may import `contracts`, `runtime`, `connectors`, `capabilities` and contracts-level storage only, never gateway/tooling). Core ships five example manifests: `examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/dsh-connectors.json` and `examples/mcp-presets.json`. The capability layer is in core; there is no fifth npm package.

| Export | Purpose |
| --- | --- |
| `createCapabilityRuntime(options?)` | Create a runtime over built-in providers and policy; returns `{ tools, providers, toolsFor, list, health, call, close }` |
| `nativeWebProvider(options?)` | `CapabilityProvider` over the host web tools (`web_search`, `web_fetch`; `readOnly: true`, source `native`) |
| `dshPluginProvider({ plugins, timeoutMs?, maxTenants? })` | `CapabilityProvider` adopting installed DSH plugin tools through a warm per-tenant worker pool (default max 16) |
| `parseCapabilityPolicy`, `readCapabilityPolicy`, `writeCapabilityPolicy`, `isCapabilityAllowed`, `isCapabilityExposed`, `enableCapabilityTool`, `disableCapabilityTool` | Policy validation, read/atomic write and allow/deny checks |
| `capabilitiesCommand`, `capabilitiesUsage` | `dsh-app capabilities` CLI implementation |
| `webSearch`, `webFetch`, `webTools`, `searchWeb`, `fetchWeb`, `WEB_*` constants | Re-exported from `src/connectors/web.ts` |
| `createNotifier`, `notifyChannel`, `notify`, `verifyNotifySignature`, `normalizeNotifyEvent`, `notificationId`, `notificationEvents`, `NOTIFY_EVENT_TYPES`, `NOTIFY_ENV_NAMES` | Re-exported from `src/connectors/notify.ts` |
| Memory pack (P3) | `nativeMemoryProvider`, `createMemoryCapabilityMemoryStore`, `createFileCapabilityMemoryStore`, `CapabilityMemoryStore`, `CapabilityMemoryOptions`, `CapabilityMemoryRecord`, `CapabilityMemoryWrite`, `CapabilityMemoryQuery`, `CapabilityMemoryForgetResult`, `memoryMatchScore`, `clipMemoryText`, `CAPABILITY_MEMORY_TOOL_NAMES`, `CAPABILITY_MEMORY_PROVIDER_ID`, `CAPABILITY_MEMORY_SEARCH_OUTPUT_BYTES` |
| Types | `CapabilitySource` (`'native' \| 'dsh-plugin'`), `CapabilityTool`, `CapabilityBlockedTool`, `CapabilityDescriptor`, `CapabilityHealth`, `CapabilityInvokeContext`, `CapabilityProvider`, `CapabilityPolicy`, `CapabilityPolicyRule`, `CapabilityPolicyTenant`, `CapabilityApprovalOptions`, `CapabilityApprovalContext`, `CapabilityApprovalReview`, `CapabilityPolicyStore`, `CapabilityPolicySnapshot`, `CapabilityQuotaOptions`, `CapabilityQuotas`, `CapabilityAuditEvent`, `CapabilityAuditSink`, `PostgresCapabilityPolicyStoreOptions` |
| Approval and enterprise helpers | `isCapabilityApproval`, `buildCapabilityInputSchema`, `boundCapabilityOutput`, `capabilityApprovalSummary`, `createCapabilityWriteTool`, `resolveCapabilityApprovalOptions`, `createFileCapabilityPolicyStore`, `createMemoryCapabilityPolicyStore`, `createPostgresCapabilityPolicyStore`, `postgresCapabilityPolicySchema`, `createCapabilityQuotas`, `createPostgresCapabilityQuotas`, `postgresCapabilityQuotaSchema`, `PostgresCapabilityQuotaOptions`, `CAPABILITY_AUDIT_TYPES`, `normalizeCapabilityAuditEvent`, `createSafeCapabilityAuditSink`, `createMemoryCapabilityAuditSink`, `createAuditJournalSink` |

### Runtime contract

```ts
const runtime = await createCapabilityRuntime(options?)
```

Options:
- `providers?: readonly CapabilityProvider[]` — extra custom/native providers evaluated after built-ins; duplicate provider ids fail closed.
- `web?: WebToolsOptions | false` — native web pack (`web_search`, `web_fetch`); **enabled by default**; `false` disables it.
- `plugins?: string | URL | readonly Plugin[] | false` — installed DSH plugin manifest (`plugins.json` path/URL) or explicit entries; **disabled by default** when omitted/`false`. The CLI uses `--manifest` (default `plugins.json`).
- `policy?: CapabilityPolicy` — inline policy; takes precedence over `policyFile`.
- `policyFile?: string` — local policy file (`dsh.capabilities.json`); a missing file is the empty policy.
- `app?: string` — default app scope for `tools` and policy resolution.
- `authorize?: (principal, tool, args) => boolean | Promise<boolean>` — extra host authorization hook called after policy resolution.
- `approval?: CapabilityApprovalOptions` — host write approval (`reviewer`, optional `reconcile`/`summary`; see [Write-tool approval](#write-tool-approval)).
- `policyStore?: CapabilityPolicyStore`, `policyRefreshMs?: number` (default 5,000; `0` every check) — shared enterprise policy (see [Enterprise policy store, quotas and audit](#enterprise-policy-store-quotas-and-audit)).
- `memory?: CapabilityMemoryOptions | boolean` — opt-in native memory pack (default disabled; `true`/`{}` = new in-memory store; `{ store, capabilityId? }` = host store; see [Native memory pack](#native-memory-pack-p3-opt-in)).
- `quota?: CapabilityQuotaOptions` — per-tenant request-rate/concurrency limits for this process (in-memory, per node).
- `quotas?: CapabilityQuotas` — shared limiter instance (for example the PostgreSQL-backed limiter); takes precedence over `quota` (see [Shared PostgreSQL quota limiter](#shared-postgresql-quota-limiter-implemented)).
- `audit?: CapabilityAuditSink` — best-effort capability audit events.

Runtime members:
- `tools` — `BusinessTool[]` exposed under the loaded policy (`app` scope); pass to `createAgent({ tools })` / `createApp({ tools })`.
- `toolsFor({ tenant, app? })` — tools allowed for one tenant/app scope; every call still checks the runtime principal/policy.
- `providers` — the active providers (`native` web when enabled; `dsh-plugins` when `plugins` is set; plus custom providers).
- `list()` — `CapabilityDescriptor[]` (id, source, version, tools, blocked, health).
- `health()` — `{ providerId, source, version, health }[]`.
- `call(tool, args, { tenant, user, app?, signal? })` — direct invocation (validates args, policy, optional `authorize` hook and `AbortSignal`); returns the bounded text output.
- `close()` — close providers/workers (idempotent).

Provider contract (`CapabilityProvider`): `id`, `source`, `version`, `describe(): Promise<{ tools, blocked?, health }>` and `invoke(tool, args, context: { principal, app?, signal }): Promise<string>`, optional `close()`. `CapabilityTool` has `name`, `description`, `inputSchema` (closed JSON Schema object), `readOnly`, optional `origin` and optional `originalName` (declared tool name when a deterministic host alias was assigned); `CapabilityHealth` is `{ state: 'ready' | 'degraded' | 'unavailable', code?, detail? }`.

Runtime behavior:
- Tool arguments are validated against the compiled schema; args must be plain JSON objects; schema-invalid args fail with `INVALID_INPUT`.
- Tool names are validated (`^[a-zA-Z][a-zA-Z0-9_]{0,63}$`); the first declaration keeps its name and colliding DSH plugin tools get deterministic host aliases (see [Tool names, collisions and aliases](#tool-names-collisions-and-aliases)); invalid names and unsupported input schemas are **blocked and unexposed** (fail closed; recorded in `blocked`/health), never silently overwritten.
- Only `native` provider tools can be `readOnly: true`; plugin provider tools are normalized `readOnly: false` regardless of plugin metadata.
- Native `web` tools are exposed by default; all other tools (including adopted DSH plugin tools) require a policy allowlist entry.
- Output text is bounded to **63,000 UTF-8 bytes** with an explicit `…[truncated]` suffix when cut.
- Failures map to existing `DshError` codes: `DENIED` (not allowlisted, unknown tool, host hook denies), `INVALID_INPUT` (bad args), `INVALID_OUTPUT` (provider/tool output invalid or over bounds), `TOOL_FAILED` (provider/tool failure), `ABORTED` (cancel/deadline), `TENANT_BUSY` (per-tenant worker capacity), `RUNTIME_FAILED` (worker crash/DSH runtime failure), `NOT_CONFIGURED` (provider/capability not configured). No 27th error code: keeping the 26 existing codes was decided (see Decisions and remaining work).

### Tool names, collisions and aliases

Providers are processed in order: built-in native `web` first, then the DSH plugin provider (manifest/plugin order), then custom providers. The first declaration of a tool name keeps it; **native web tools keep their names**. If a later tool collides with an existing name (a DSH plugin tool colliding with native `web`, with another plugin, or a duplicate inside one provider), the runtime assigns a **deterministic host alias** from its `origin` (for DSH plugins, the owning plugin id) or, when no origin is set, the provider id, plus the original tool name:

- Sanitize the prefix: replace characters outside `[A-Za-z0-9_]` with `_`, strip leading underscores; if the result is empty use `dsh`; if it does not start with a letter prefix `dsh_`.
- Base alias: `<prefix>_<original>` truncated to 64 characters.
- Further collisions with the same base: append `_2`, `_3`, ... (the base is shortened if needed to stay ≤64 characters).
- Aliases are deterministic across runs for the same provider/manifest order; changing provider/plugin order can change them, so keep the manifest order stable and re-check allowlists after upgrades.

Examples:
- Native `web_search` exists; a DSH plugin `acme.crm/v2` declaring `web_search` gets `acme_crm_v2_web_search` (`origin: 'acme.crm/v2'`, `originalName: 'web_search'`); another plugin `other` declaring `web_search` gets `other_web_search`.
- One provider `dups` declaring `ping`, `ping`, `ping` gives `ping` (first), `dups_ping`, `dups_ping_2`.
- Aliased tools carry `originalName` (declared name) and `origin` (plugin id or provider id) in descriptors and the flat tool list (`name` is the canonical alias); `provider.invoke` receives the original tool name internally.
- `dsh.capabilities.json` allowlists and `dsh-app capabilities enable|disable` use the **canonical alias** (for example `enable acme_crm_v2_web_search --tenant shop`); `capabilities call <alias>` works; the original colliding plugin name is not separately callable. Invalid tool names and unsupported input schemas are still blocked/unexposed fail-closed (`blocked`/health), never aliased.

## Policy: `dsh.capabilities.json`

Local policy is a small JSON file (default `dsh.capabilities.json`; CLI `--config` overrides). It is optional: a missing file is the empty policy.

```json
{
  "version": 1,
  "approval": ["write_order"],
  "deny": ["dangerous_tool"],
  "tenants": {
    "shop": {
      "allow": ["job_list", "web_search"],
      "deny": ["job_kill"],
      "apps": {
        "returns": { "allow": ["job_list"], "deny": ["job_kill"] }
      }
    }
  }
}
```

Rules:
- `version` must be `1`; `deny` is global; `tenants.<tenant>` has optional `allow`/`deny`; `apps.<app>` has optional `allow`/`deny`. Unknown keys, bad names or invalid JSON fail closed with `INVALID_INPUT`.
- `approval` is a root list of canonical tool names (aliases when assigned) that require host approval: it is global host write classification (no per-tenant/app approval lists), counts toward the entry cap, and old policies are unchanged. A native read-only tool listed in `approval` is blocked (`approval cannot apply to a read-only native tool`); a non-native approval-classified tool without a runtime `approval.reviewer` is blocked (`approval reviewer not configured`, not exposed, `call` DENIED). See [Write-tool approval](#write-tool-approval).
- **Native read-only tools** (`source: 'native'`, `readOnly: true`) are enabled by default unless a global or tenant `deny` blocks them.
- **Every other tool** (adopted DSH plugin tools, official presets, non-read-only native tools) needs an `allow` entry for the tenant, or for the app when the app entry defines its own allow list.
- Global and app `deny` entries always win; a tenant/app `deny` blocks even a native read-only tool.
- An app-level `allow` list is authoritative for that app and replaces the tenant allow/deny defaults.
- Tool names must match `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`; scope names (tenant/app) are 1–128 characters without control characters.
- File limits: **256 KiB** and **1,024 entries** (4,096 table entries counted); invalid, oversized or symlinked files fail closed with `INVALID_INPUT`; writes are atomic (`0600`, temp file + rename).
- Allowlist entries use the **canonical tool name** — for a colliding plugin tool that is its deterministic alias, not the original declared name (see [Tool names, collisions and aliases](#tool-names-collisions-and-aliases)).
- `dsh-app capabilities enable <tool...> --tenant t [--app a]` adds the tools to that scope's allow list and removes them from its deny list; `disable` adds them to deny and removes them from allow. `enable`/`disable` write the policy file only.
- `dsh-app capabilities list|tools` reports `allowed`/`exposed` per tool (`isCapabilityAllowed`/`isCapabilityExposed`) for the requested tenant/app.

## Write-tool approval

`dsh.capabilities.json` can globally classify canonical tool names (including aliases) as requiring host approval: root `approval?: string[]` (tool-name regex, max 256 entries; no per-tenant/app approval lists; old policies unchanged). A native read-only tool listed in `approval` is blocked (`approval cannot apply to a read-only native tool`); a non-native approval-classified tool without a runtime `approval.reviewer` is blocked (`approval reviewer not configured`; not exposed, `call` DENIED, visible in `list` blocked). `isCapabilityApproval(policy, name)` checks the classification.

Runtime option `approval`: `{ reviewer(who, tool, args, { owner, runId, decision })` is required for approval-classified tools; `reconcile(context)` returns `{ status: 'completed', output: string } | { status: 'failed' } | null` (default `null`; a lost reply stays running until the host supplies a receipt reader); `summary(tool, args)` customizes the requester-visible text (default `Approve <tool>` plus a bounded args excerpt ≤200 chars; total ≤2,048 chars) }`.

Approval-classified tools are built with the SDK `tool()` write spec (`requiresApproval: true`): strict zod input from the compiled parameter map (`buildCapabilityInputSchema`; enum/const/array/object fidelity); output is a string bounded to 30,000 UTF-8 bytes and JSON ≤63,000 bytes with `\n…[truncated]`; `authorize` = policy allow + host `authorize` (re-checked before execute); execute invokes the provider with the original tool name (policy/summary/reviewer use the canonical alias); `readReceipt`/`reconcile` come from `options.reconcile` (default `null`); `summary` default/custom bounded.

- `runtime.call` and `createAgent` without approvals → `NOT_CONFIGURED` (`approval`) for write tools, with zero provider calls even if authorized; blocked/unknown tools → `DENIED`.
- With `createApp({ tools: runtime.tools, approvals: { name, version, store } })`: a model call suspends as `pending_approval` (zero provider calls); the owner cannot approve (`DENIED`); another reviewer's `app.resume(reviewerSession, runId, { decision: 'approve' })` executes the provider exactly once; reject executes zero times; a lost reply stays `running` until `reconcile` completes (provider still once); `app.run` policy/authorize denial happens before any provider call. The reviewer must be a different user (SDK-enforced).
- Limits: classification is global host write classification (no per-tenant/app approval); plugin write tools can supply `approval.idempotencyKey` for direct writes (business key hashed into `idempotencyKey`/`runId`; tenant/scope/tool isolation; legacy args-hash fallback warns `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` once per scope/tool in dev, silent in production; invalid key/declaration → `INVALID_INPUT` `approval.idempotencyKey`, no write) but have no downstream transaction; suspended approval writes keep the run-scoped durable key (the callback is validated but not invoked; no cross-run business-key dedupe yet); default `reconcile` is `null` (a lost reply may stay running until the host reconciles); `reconcile` context `args` come from the current run's cache (may be `{}` after restart/cross-host — do not rely on args for idempotency); CLI `capabilities call` has no approval path; `enable`/`disable` are unchanged.

## DSH plugin adoption (tool-capable plugins)

Adoption reuses the existing install path unchanged: `dsh-app plugins install <package[@version]|github:owner/repo[/dir][#sha]|id>` with `--dry-run`, `--trust`, `--options`, `--config` and exact pins in `plugins.json` + `.dsh-plugins` store; install scripts stay off. Only plugins that expose **tools** are adopted (tools mapped to SDK `BusinessTool`s); skills go through the existing skill loader/`dsh-app add skill`; UI, skill, context, session and service plugins are catalog/presets/docs only and are **not** adopted as model tools.

```sh
# Review, install (existing pinned/trust path), then allowlist tools for a tenant/app:
npx --no-install dsh-app plugins install <tool-capable-plugin>@<exact-version> --dry-run
npx --no-install dsh-app plugins install <tool-capable-plugin>@<exact-version> --trust
npx --no-install dsh-app capabilities enable <tool1> <tool2> --tenant shop --app returns
npx --no-install dsh-app capabilities list --tenant shop --app returns --json
```

- **Default: no plugin tool is exposed.** Installed plugin tools are `readOnly: false` and require an explicit allowlist entry per tenant/app.
- `dshPluginProvider({ plugins, timeoutMs?, maxTenants? })`: `plugins` is the installed manifest (`plugins.json` path/URL) or explicit entries; per-invocation `timeoutMs`; per-tenant warm worker pool **max 16** (`TENANT_BUSY` over capacity). `describe()` uses a probe worker and returns adopted tools (`readOnly: false`, `origin` = plugin id or `dsh-plugin`, plus `originalName` when a deterministic host alias was assigned) plus blocked tools/health.
- **Colliding tools and unsupported schemas:** the first declaration keeps its name (native `web` tools are processed first and keep theirs); colliding DSH plugin tools get deterministic host aliases (`<prefix>_<original>`, `_2` suffix; `origin`/`originalName` recorded; see [Tool names, collisions and aliases](#tool-names-collisions-and-aliases)); `provider.invoke` receives the original tool name; unsupported input schemas and invalid names are still blocked and unexposed (`health: degraded`, code `blocked-tools`), never overwritten or aliased.
- **DSH absent:** the provider reports `health: unavailable` with code `DSH_UNAVAILABLE`; no plugin tools are exposed, and native `web`/`notify` still work. No silent fallback bypasses policy/authorization.
- Adopted plugin tools are allowlisted tools; a policy `approval` classification turns them into approval-gated write tools (see [Write-tool approval](#write-tool-approval)). A host that adopts write-capable plugins must keep them allowlisted only where appropriate.
- Canonical tool names (including aliases) are what policy/approval/audit use. Aliases are deterministic for a given provider/manifest order; adding a plugin that collides with an existing tool name can change aliases, so keep the manifest order stable and re-check allowlists after upgrades. Installing a new pin or removing a plugin is done through `dsh-app plugins install`/`plugins.json` (plugin install registry/rollback remains a remaining decision; the enterprise policy store is implemented).

### Install registry and rollback (local, implemented P3)

- **Registry:** `.dsh-plugins/registry.v1.json` (strict `{ version: 1, plugins: [record] }`; 0600, regular file, no symlink, ≤256 KiB, ≤128 records). Record: `{ id, package, version, selector, kind: 'manifest'|'package'|'community', trust: true, installedAt, tools[], previous?: { version, package, selector, installedAt, snapshot }, history[] }` (history ≤10 per id, oldest dropped; no config/secrets/absolute paths/URLs; no fabricated tarball integrity). Writes take `.dsh-app-install.lock` (busy → `PLUGIN_CONFLICT`), use CAS re-read + atomic temp+rename. Corrupt/symlink/oversized/wrong-mode → fixed `INVALID_INPUT` (`Plugin install registry is corrupt or unreadable`), never overwritten. Dry-run/preview never writes.
- **Snapshots:** replacing a different pinned version/selector snapshots the previous `.dsh-plugins/<sha256(selector)>/` store contents + previous `plugins.json` row/record under `.dsh-plugins/.rollback/<id>/<sha256(identity)>/{manifest.json,store/}` (≤2048 files / 32 MiB / manifest ≤2 MiB; symlinks skipped and not restored; stage+rename; failed install discards the new snapshot; first install has no previous; same-pin reinstall changes no history).
- **Rollback:** `dsh-app plugins rollback <id> [--dry-run] [--trust]` — default or `--dry-run` is a no-write preview (`{ ok: true, executed: false, plugin: <current>, previous: <target>, command }`); `--trust` verifies the snapshot (manifest/digest/ref/row/store hashes, regular files/no symlink traversal/bounds), acquires the install lock, verifies current registry + `plugins.json`, atomically restores the previous store dir + previous `plugins.json` row, updates the registry (current = previous), **consumes the single-level `previous`** (no toggle-back; history keeps the rollback record), no network. No previous → `INVALID_INPUT` (`No previous plugin version recorded`); corrupt/missing snapshot → `INVALID_INPUT` (`Previous plugin snapshot is missing or corrupt`); manifest/package previous without a local store snapshot → preview only, `--trust` → `NOT_CONFIGURED` (`Previous plugin version has no local store snapshot; reinstall it with plugins install`); failures compensate without partial restore.
- **Inspection/API:** `dsh-app plugins registry [--json]` (`{ ok: true, version: 1, plugins: [...] }` incl. `previous`/`history`), `dsh-app plugins history <id> [--json]` (`{ ok: true, id, history }`; unknown id → empty history). Programmatic `/tooling` exports: `rollbackPlugin`, `pluginRegistry`, `pluginHistory` (+ types `PluginRollbackOptions`, `PluginInstallKind`, `Registry`, `RegistryRecord`, `RegistryHistoryEntry`). `plugins restore --trust` is unchanged but records a missing registry entry for restored same-selector installs; `plugins list --json` is unchanged; install results gain `updated` ids (community replacement `updated: true, added: false`). Install kinds are `community`/`manifest`/`package`; replacement is allowed for community (same package or same id with a locally resolvable previous) and manifest/catalog (same id+package with a resolvable previous version); unavailable targets/fake previous stay `PLUGIN_CONFLICT`.
- **Limits:** local per project only; no remote registry or automatic upgrades; local computed snapshot hashes only (no package tarball integrity); rollback only from local store snapshots (community installs; manifest/package previous without a store snapshot is preview-only); rollback consumes `previous` (no toggle-back); old/new store dirs are not garbage-collected; snapshots skip symlinks/`.bin` links/empty dirs; a corrupt registry blocks install/rollback until repaired; no cross-file journal.

## Warm DSH plugin worker

`dshPluginProvider` is backed by `createPluginWorker({ plugins, timeoutMs?, signal? })` in `src/runtime/plugin-worker.ts` (+ shared `src/runtime/plugin-worker-core.ts`, at the DSH adapter boundary): one persistent **`DeepSeekHarness` subprocess** (sdk-minimal profile, loopback scripted-model endpoint, same plugin profile patch as the runner) stays warm across calls; plugin code runs only inside the DSH child, never in the host. `invoke(tool, args, { signal?, timeoutMs? })` returns `{ tool, text }`; `tools()` items carry an optional owning `plugin` id.

Measured on DSH 0.3.0-rc.4 / Node 24.24.0 with calculator `evaluate_expression`: first call **≈1.1–1.3 s** (harness start + plugin load), warm calls **≈37–43 ms**, versus `callPluginTool` **≈1.1–2.0 s** per call (suite run: baseline 1565 ms, cold 1344 ms, warm 43 ms, warm2 37 ms). A pre-warmed per-call pool remains the fallback behind the same provider API.

- Calls are **serialized FIFO per harness**; each `invoke` gets a fresh DSH session while plugin module state persists in the child. Parallel/tenant isolation uses a pool of workers; the capability provider keeps per-tenant workers (max 16).
- Safeguards: declared-tool enforcement, plugin inventory/context-marker checks, JSON arguments ≤**64,000 bytes** rejected before harness start, DSH/Ajv schema validation; the receipt is accepted only from the matching `call_0` `tool_result` (model text is never returned); tool output ≤**4 MiB** (`INVALID_OUTPUT`).
- Abort/timeout → `ABORTED` promptly; child teardown continues in the background and the next call waits and starts a fresh harness. A crashed harness → `RUNTIME_FAILED` once, then auto-restarts on the next call. `close()` is idempotent and reaps the child.
- Environment is scrubbed, a private temp root is used, and the loopback model endpoint uses token authentication. sdk-minimal is non-interactive: **no user questions/approval prompts** inside the worker.
- DSH 0.3 quirk: large tool outputs trigger a `CONTEXT CHECKPOINT COMPACTION` auxiliary model request before the receipt; the worker answers it neutrally and accepts only the `call_0` `tool_result` as receipt (model-call bound 8 for calls).
- Existing `callPluginTool`/`describePluginTools` behavior is unchanged (shared helpers refactored; the call path also tolerates compaction). `dsh-plugin test|report`, `dsh-app plugins install|verify` and plugin-kit remain the verification/install path; see [Plugin kit](plugin-kit.md), [Plugin compatibility](plugin-compatibility.md), [Native DSH](dsh.md).

## `dsh-app capabilities` CLI

```text
capabilities list [--tenant t] [--app a] [--manifest file] [--config file] [--json]
capabilities tools [--tenant t] [--app a] [--manifest file] [--config file] [--json]
capabilities call <tool> [json|--file args.json] [--tenant t] [--user u] [--app a] [--manifest file] [--config file] [--timeout ms] [--json]
capabilities enable|disable <tool...> [--tenant t] [--app a] [--config file] [--json]
```

- `--manifest` — installed DSH plugin manifest; default `plugins.json`. If the file is absent, only the native `web` pack is listed (host mode works without DSH or a policy file).
- `dsh-app connectors list [term] [--json]` is a separate catalog command; see [Official connectors catalog](#official-connectors-catalog).
- `--config` — local policy file; default `dsh.capabilities.json` (missing = empty policy).
- `--tenant` — tenant scope; default `local`. `--user` — call principal; default `cli`. `--app` — optional app scope.
- `call` arguments are a JSON object either positional or via `--file args.json`; ≤**64,000 bytes**; `--timeout ms` bounds the call (`ABORTED`). `call` prints the bounded text output, or `{ "ok": true, "tool": ..., "text": ... }` with `--json`. `call` has no approval path: approval-classified write tools are not callable here (`NOT_CONFIGURED` `approval`; even with a runtime `approval.reviewer`, writes still need the approval flow).
- `list` prints capability descriptors with health/blocked tools and per-tool `name` (canonical alias), `originalName` (when aliased), `origin` (when set), `allowed`/`exposed`; `tools` prints the flat tool list with the same fields; both return `{ "ok": true, ... }` and support `--json` (compact JSON; default pretty JSON). Alias names are what `call`/`enable`/`disable` accept; the original colliding plugin name is not separately callable. `enable`/`disable` write the policy file and report `{ policy, tenant, app?, enabled|disabled, tenants }`.
- All commands return exit `0` on success; errors print one JSON object to stderr (`{ "ok": false, "code": "...", "message": "..." }`) and exit `1`; `--help` prints usage.
- Global `--json`/`--markdown` flags are stripped only **before a literal `--`**: `dsh-app capabilities list --json` works, while arguments after `--` pass through verbatim (for example `dsh-app add mcp <cmd> ... -- --json` keeps `--json` as an MCP server argument). Use `--json` for the capabilities command before any literal `--`.
- `--` itself is not a capabilities command argument; the capabilities parser accepts no `--` separator.

## Native `web` pack

`src/connectors/web.ts` exports `webSearch(options)`, `webFetch(options)`, `webTools(options)` (host `BusinessTool`s), `searchWeb`/`fetchWeb` and bounds constants; `nativeWebProvider(options)` in `src/capabilities/web-provider.ts` exposes `web_search` and `web_fetch` as `readOnly: true`, source `native` tools. In host/no-DSH mode (or when enterprise provider control is required) this is the web capability; when the DSH runtime is present, official DSH web presets (`dsh-tool-web`, `dsh-web-fetch-http`; see [Official presets](#official-dsh-presets)) are preferred.

Search (`web_search`):
- Providers: `duckduckgo` (default; keyless HTML), `brave`, `tavily`, `exa`, `serper`, `custom` (host endpoint/method/query/count/result-field paths/`map`). Host-owned keys via `apiKey` or `apiKeyEnv`; defaults: `BRAVE_SEARCH_API_KEY` (or `BRAVE_API_KEY`), `TAVILY_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`. Keys stay in the host and are never sent to the DSH child or model input.
- Options: `timeoutMs` default 15,000 / max 60,000; `maxBytes` default 1 MiB / max 4 MiB; `headers` (host-only; reserved/sensitive names rejected); `fetchImpl`, `authorize`, `name`/`description` overrides.
- Input/output: query ≤500 chars, `count` 1–10 (`WEB_MAX_RESULTS`), URL ≤2048 chars; results are bounded `{ title, url, snippet }` (title/snippet/URL lengths clamped; ≤10 results); output ≤63,000 bytes.
- Errors: `INVALID_INPUT` (bad options/input), `DENIED` (authorization hook / blocked host), `ABORTED` (timeout or caller abort), `TOOL_FAILED` (upstream/parse failure), `NOT_CONFIGURED` (missing provider key/config), `INVALID_OUTPUT` (malformed provider response).

Fetch (`web_fetch`):
- `allow`/`deny` host lists: plain entries match the exact host (`docs.example.org`); a leading `.` or `*.` matches that domain and subdomains; deny wins. An omitted allow list imposes no allowlist restriction (private addresses are still blocked).
- SSRF/network: loopback, private, link-local and metadata addresses are blocked by default (`allowPrivate: true` is a tests-only opt-in); only `http(s)` URLs without credentials; `redirect: 'error'`; content-type allowlist (HTML/plain/Markdown/JSON/XML/CSV default); no cookies or credentials; minimal fixed User-Agent; `lookupImpl`/`fetchImpl` injectable for tests.
- Bounds: `timeoutMs` default 20,000 / max 60,000; `maxBytes` default and max 4 MiB (`WEB_MAX_RESPONSE_BYTES`); `maxChars` default 20,000 / hard cap 60,000; optional `title`/`links` extraction (≤10 links, ≤1024-char link URLs); output ≤63,000 bytes.
- Errors: `INVALID_INPUT` (bad URL/options), `DENIED` (blocked host/authorization hook), `ABORTED` (timeout/caller abort), `TOOL_FAILED` (upstream/parse failure), `NOT_CONFIGURED` (missing config), `INVALID_OUTPUT` (invalid response).

```js
import { webTools } from '@yuhangwu97/dsh-app-sdk/capabilities'

const tools = webTools({
  search: { provider: 'duckduckgo' },
  fetch: { allow: ['docs.example.org', '.example.org'], deny: ['internal.example.org'], maxChars: 20_000 },
  authorize: (context, tool, input) => context.principal.tenant === 'shop',
})
```

## Native `notify` pack

`src/connectors/notify.ts` is an outbound notification adapter with **no model tools**: it is not registered in `createCapabilityRuntime` and cannot be called by the model. It is used by host code and the Studio console to send approval/question/run/system notifications.

Events (`NotifyEvent`): `type` (built-in `NOTIFY_EVENT_TYPES`: `approval.pending`, `question.pending`, `run.completed`, `run.failed`, `capability.installed`, `system`; hosts may send other lowercase dotted types), `tenant`, `subject`, `text` (≤4 KiB UTF-8), optional `id` (a deterministic content id is generated when omitted), `app`, `url`, `at`, `data` (bounded JSON object). Events are normalised/validated (`normalizeNotifyEvent`), and `notificationEvents` builds common events; `notificationId(event)` computes the stable id.

Channels:
- `webhook` — `url` (default env `NOTIFY_WEBHOOK_URL`), `secret` (default env `NOTIFY_WEBHOOK_SECRET`), optional `name`, `allowPrivate` (default false), `headers` (reserved signature/timestamp/framing names rejected). With a secret it sends HMAC-SHA256 signature headers and a timestamp that `verifyNotifySignature(headers, rawBody, secret, { now?, toleranceMs? })` verifies; without a secret it sends stable event ids and no signature headers.
- `feishu` — Feishu custom-bot webhook (`webhookUrl`, default env `FEISHU_WEBHOOK_URL`; `secret`, default env `FEISHU_WEBHOOK_SECRET`; optional `endpoint` override for tests/self-hosted proxy), `format` `'card'` (default) or `'text'`, optional `name`, `allowPrivate`; card/text payloads include links/notes and the optional custom-bot signature.
- `NOTIFY_ENV_NAMES` lists the four env names (`NOTIFY_WEBHOOK_URL`, `NOTIFY_WEBHOOK_SECRET`, `FEISHU_WEBHOOK_URL`, `FEISHU_WEBHOOK_SECRET`).

Sending: `createNotifier({ channels, timeoutMs?, retries?, concurrency?, tenant?, allowHosts?, allowPrivate? })` → `{ channels, send(event, { signal? }) }`; `notifyChannel(channelConfig, options?)` is a single-channel sender; `notify(event, options)` sends once.
- `timeoutMs` default 10,000 (1–60,000); `retries` 0–3 after the first attempt (default 0) for network errors, timeouts, `429` and `5xx` only; `concurrency` 1–16 (default 4).
- `tenant`: when set, events for another tenant fail with `DENIED`; `allowHosts`: exact outbound host allowlist (lowercase hostnames; does not bypass the private-address block); `allowPrivate` default false.
- Multi-channel sends report per-channel `{ channel, kind, ok, status?, error?, attempts }` and share one stable event id; a failed channel does not hide successful channels; error text never includes upstream bodies, URLs or secrets.
- Errors: `INVALID_INPUT` (bad event/config/options/URL), `DENIED` (tenant mismatch, host not allowed, private host blocked), `NOT_CONFIGURED` (no channel/URL/secret configuration); per-channel failures carry fixed codes (`ABORTED` for caller abort/timeout, `TOOL_FAILED` for transport/response failures).

```js
import { createNotifier, notifyChannel, verifyNotifySignature } from '@yuhangwu97/dsh-app-sdk/capabilities'

const notifier = createNotifier({
  channels: [
    { kind: 'webhook', name: 'ops', url: process.env.NOTIFY_WEBHOOK_URL, secret: process.env.NOTIFY_WEBHOOK_SECRET },
    { kind: 'feishu', name: 'feishu', webhookUrl: process.env.FEISHU_WEBHOOK_URL, secret: process.env.FEISHU_WEBHOOK_SECRET, format: 'card' },
  ],
  retries: 2,
  concurrency: 2,
})
const result = await notifier.send({
  type: 'approval.pending',
  tenant: 'shop',
  subject: 'Refund approval needed',
  text: 'Order A41 refund approval is waiting in Studio.',
})
```

Studio notifications use the same pack with the four env names; see [Studio capabilities and notifications panel](#studio-capabilities-and-notifications-panel).

### Shared PostgreSQL quota limiter (implemented)

- `quotas?: CapabilityQuotas` runtime option takes precedence over the in-memory `quota` options; `acquire` is awaited and applied around every provider invocation (read, `call` and write execution through approval). Calls rejected before `acquire` are not counted; rate counts admitted attempts even if the provider later fails; DB unavailable fails closed (no local fallback); per-call DB round trips are the tradeoff; in-memory `createCapabilityQuotas` remains the per-node/dev fallback.
- `createPostgresCapabilityQuotas(pool, { requestsPerMinute? = 60, concurrency? = 8, leaseMs? = 60_000 (1000..600000), maxTenants? = 1024 (validated, not enforced in shared mode), now?, schema? = 'dsh_app', lockTimeoutMs? = 5_000 })` uses structural `PostgresPool`/`acquirePostgres` (no `pg` dependency) and `postgresCapabilityQuotaSchema` (`dsh_app.capability_quota_window(tenant, window_start bigint minute-index, count, PK(tenant, window_start))` and `dsh_app.capability_quota_active(id text PK, tenant, expires_at bigint)` + index `(tenant, expires_at)`). Deploy the schema once on the primary (for example the Patroni-managed primary via `postgresHaPool`); the application role needs SELECT/INSERT/UPDATE/DELETE on both tables; prune old window rows periodically.
- Per-tenant fixed 60-second request window + concurrency leases across stateless nodes; acquire transaction: `BEGIN`, optional `set_config('lock_timeout')`, abort re-check, delete expired leases for the tenant (stale-lease cleanup; lease TTL bounds crashed workers), count active, `>= concurrency` → rollback `TENANT_BUSY('capability quota')`, insert a random UUID lease (`expires_at = now + leaseMs`), window `INSERT ... ON CONFLICT DO UPDATE count = count + 1 WHERE count < $limit RETURNING count` (no row → rollback `TENANT_BUSY`), `COMMIT`; any `AppError` rolls back; rollback failure destroys the connection; `40001`/`40P01`/`55P03` → `TENANT_BUSY`; connect/query/row errors → `RUNTIME_FAILED`; `ABORTED` honored; connection always released; release is a best-effort idempotent `DELETE` lease by id (DB errors swallowed; lease TTL recovers). Shared mode does not evict tenants (`maxTenants` validated only).

## Enterprise policy store, quotas and audit

`CapabilityRuntimeOptions` additions:
- `policyStore?: CapabilityPolicyStore` — takes precedence over inline `policy` and `policyFile` at creation; the policy is re-read before policy checks at most every `policyRefreshMs` (default 5,000 ms; `0` re-reads every check; max 3,600,000 ms). Deny/allow changes take effect after a refresh; tool exposure is fixed at runtime creation; a store read failure fails closed (`RUNTIME_FAILED`) with no stale fallback.
- `quota?: CapabilityQuotaOptions` — per-tenant request-rate and concurrency limits for this process (in-memory, per node).
- `audit?: CapabilityAuditSink` — best-effort capability event sink (no args, prompts or results).

Policy stores (`CapabilityPolicyStore`): `{ read(): { policy, revision }, write(policy, expectedRevision): { policy, revision } }`; `write` is optimistic CAS (`expectedRevision` null means the policy must not exist yet); stale/racing writers get `REVISION_CONFLICT`.
- `createFileCapabilityPolicyStore(file)` — revision is the SHA-256 of the exact stored bytes; atomic `0600` temp+rename, bounded 256 KiB, rejects symlink/non-regular/corrupt files; CAS is serialized in-process only (multi-node use Postgres).
- `createMemoryCapabilityPolicyStore(initial?)` — in-memory store for tests/single-process examples; revision is the SHA-256 of the parsed policy JSON.
- `createPostgresCapabilityPolicyStore(pool, { schema?, id?, lockTimeoutMs? })` — structural `PostgresPool`/`acquirePostgres` (no `pg` dependency; the app supplies e.g. `postgresHaPool`/`pg.Pool`); table schema `postgresCapabilityPolicySchema` (`dsh_app.capability_policy`: id, revision bigint ≥1, policy jsonb, updated_at); transaction CAS with `lock_timeout` (default 5,000 ms); stale → `REVISION_CONFLICT`; DB/connect/row failures → `RUNTIME_FAILED`; `40001`/`40P01`/`55P03` → `TENANT_BUSY`; identifiers validated; deploy the schema once on the primary (application role needs SELECT/INSERT/UPDATE); every read goes to the database (no local cache) and every write is a single-row CAS, so stateless nodes share state and fail closed when the database is unavailable (no split-brain writes); for HA use the Patroni-managed primary via `postgresHaPool` (see [PostgreSQL HA](postgres-ha.zh-CN.md); English guide is Chinese-only). No built-in audit table.

Quotas (`createCapabilityQuotas({ requestsPerMinute = 60, concurrency = 8, maxTenants = 1024, now? })`): fixed 60-second request window and per-tenant concurrency; `acquire(tenant, signal?)` returns an idempotent `release()` (call it in `finally`); over limit or full table of active tenants → `TENANT_BUSY` (`capability quota`); a pre-aborted signal → `ABORTED`; tenants are isolated; `maxTenants` bounds retained counters, evicting idle/expired tenants oldest-first and never an active tenant. The in-memory limiter (`createCapabilityQuotas`) is the per-node/single-node fallback; the shared PostgreSQL limiter (`createPostgresCapabilityQuotas`, `quotas` option) enforces global limits across replicas. Quotas are applied around every provider invocation (read, `call` and write execution through approval); calls denied before quota are not counted.

Audit (`CapabilityAuditEvent`, `CAPABILITY_AUDIT_TYPES`): types `capability.invoke`, `capability.deny`, `capability.error`, `capability.quota`; outcomes `ok`, `denied`, `error`, `limited`; fields `tenant`, `user`, `app?`, `tool`, `source`, `provider`, `version`, `outcome`, `code?`, `durationMs?`, `at`; strict schema — no args, prompts, results, secrets or extra keys (extra keys rejected).
- `createSafeCapabilityAuditSink(sink, onError?)` — best-effort wrapper (normalization/transport/journal failures never fail capability calls; optional observer); `createMemoryCapabilityAuditSink(max = 1000)` — in-memory sink; `createAuditJournalSink(journal)` — structural `{ append(event) }` (the existing governance `AuditJournal` has no generic append; hosts adapt it).
- Runtime `audit` emits `capability.invoke` (`ok`) when a provider call succeeds (read, write execution through approval or direct `call`), `capability.deny` (`denied`) for policy/host-authorize denial and known-blocked `call`, `capability.error` (`error`, with code) for provider/other failures including `ABORTED`, and `capability.quota` (`limited`, `TENANT_BUSY`); durations included; write-tool direct-call `NOT_CONFIGURED`/pending-approval does not emit an invoke event (the write execution is audited only when it actually invokes the provider through approval); audit failures are swallowed.
- HA summary: stateless gateway/API nodes share the Postgres policy store (and existing checkpoint/ledger/memory stores via `postgresHaPool`/Patroni); DSH plugin workers are per-node/per-tenant warm harnesses; quotas are per node; audit goes to the host sink; policy-store failures fail closed.

## Native memory pack (P3, opt-in)

The native `memory` pack (`nativeMemoryProvider({ store?, capabilityId? })`; source `native`, id `memory`) is **opt-in**: runtime option `memory?: CapabilityMemoryOptions | boolean` defaults to disabled; `true`/`{}` creates a fresh in-memory store; `{ store, capabilityId? }` wires a host store; `false`/`undefined` disables. CLI `capabilities list|tools` includes the memory pack with an ephemeral in-memory store.

- **Tools:** `memory_remember` (write, intrinsic `requiresApproval: true`; text 1..4000 chars nonblank, tags ≤8 (each ≤64), namespace ≤64, source ≤256; scoped to caller `{tenant, user}`; returns `{ id, revision, createdAt }`), `memory_search` (read-only, **native default-enabled** like `web`; query ≤512, tags filter (all match), exact namespace, limit 1..10 default 5; tenant+user scoped; deterministic lexical + recency score; returns `{ records: [{ id, revision, text, tags, namespace?, source?, createdAt, updatedAt, score }], truncated }` as valid JSON ≤62,000 bytes), `memory_recall` (read-only; exact record by id; unknown/foreign id → `DENIED`), `memory_forget` (write, intrinsic `requiresApproval: true`; deletes one record; unknown/already forgotten → `DENIED`; returns `{ id, forgotten: true }`).
- **Writes are approval-gated:** intrinsic `requiresApproval` + policy allowlist entry + runtime `approval.reviewer`; missing reviewer blocks (`approval reviewer not configured`); a native read-only tool listed in policy `approval` is blocked (`approval cannot apply to a read-only native tool` — no effect on read tools). `createApp` approval flow: `memory_remember` suspends, reviewer approves → store once, reject → zero, owner cannot approve, lost reply stays running (default `reconcile: null`); `call`/agent without approvals → `NOT_CONFIGURED` (`approval`). Read tools are policy-denyable and default-enabled. Default approval summary includes a ≤200-char args excerpt — hosts can pass `approval.summary` to avoid showing memory text.
- **Store seam:** `CapabilityMemoryStore { remember(scope, input), get(scope, id), search(scope, query), forget(scope, id), close?() }`; `createMemoryCapabilityMemoryStore()` (in-memory) and `createFileCapabilityMemoryStore(file, { maxRecords?, maxScopes?, now? })` (plaintext 0600 atomic file store, O_NOFOLLOW, strict versioned JSON, ≤4 MiB, corrupt/symlink/oversize rejected). Tenant+user ACL, monotonic per-scope revisions (forget advances the counter). Caps: default 1000 records/scope (max 10,000), default 10,000 scopes (max 100,000), text ≤4000 chars/16 KiB, tags ≤8, query ≤512, search limit ≤10; full store → `TENANT_BUSY`; invalid input → `INVALID_INPUT`; other store errors → `TOOL_FAILED` without echoing content. **No Postgres memory store yet** — hosts can implement the interface. The capability layer is the provider; conversation memory (`createMemory`/`/memory`) stays separate.
- **Safety:** memory text is untrusted model-supplied data, returned as data and never instructions (prompt-injection risk); no silent capture or extraction from conversations/model output — only an explicit `memory_remember` writes; audit events never contain memory text, tags, queries or ids; errors never echo content. No PII/secret guarantees: retention is the host store's responsibility (file store plaintext 0600).
- **CLI:** `dsh-app capabilities list|tools` shows the memory pack; reads are default-enabled and callable with the ephemeral in-memory store; writes are blocked in the CLI (no approval reviewer/review flow); policy deny disables tools.
- **Tests:** `test/capability-memory.test.mjs` (11 tests: stores, runtime/policy/approval, ACL, ranking/validation, output bound, createApp approval flow, denial/audit, no-silent-capture, provider contract, CLI).

## Studio capabilities and notifications panel

The Studio console exposes a read-only **Capabilities** admin page and three HTTP endpoints. They use the public `/capabilities` subpath and the local `dsh.capabilities.json` / `plugins.json` files in the console working directory (configurable via `ConsoleHttpOptions.capabilities` — `root`, `allowPrivateNotify`, `providerCacheTtlMs` default 30,000, `notifyTimeoutMs` default 8,000, `env`). Notification test history and `capabilityNotify` audit events use the console's own CheckpointStore (the store passed to `createEnterpriseConsole`) automatically — no new options on `ConsoleHttpOptions.capabilities`. The capabilities service is internal to Studio (`studio/src/console/capabilities.ts`); `EnterpriseConsole` gains `capabilityNotificationHistory`, `appendCapabilityNotification` and `auditCapabilityNotification`; no new Studio root exports.

Panel:
- **Capabilities** admin page: provider inventory (id, source, version, health badge, blocked tools, tool count), tool table (name, provider, source, read-only, allowed/denied, description; aliased tools show `Original name: <originalName>` under the tool name), policy summary (`dsh.capabilities.json` loaded/missing, version; registry manifest `plugins.json` present/missing; app/tenant scope; truncation notice), counts (providers/tools/allowed/blocked), notification channel labels and recent test results (stored per tenant when the console store is available, otherwise in memory; last 20), and a primary **Send test notification** button (disabled when no channel is configured; English flash messages for success/failure/`NOT_CONFIGURED`/`DENIED`). The English nav entry **Capabilities** (grid icon) sits under 安全与合规 after 操作审计.
- The page is read-only for providers/tools/policy; test notifications are the only write action; app scope is API-only (`?app=` / `{"app":...}` — no app-scope input in the UI). Only console admins see the admin page (`capabilities` is in the admin page set). A test send appends one `capabilityNotify` audit event to the tenant console state, visible in Studio's Operations Audit view under `发送通知测试` with ok/fail, channels, failed count, app scope and failure code. After a test send the UI refreshes `GET /api/state` (best effort) before reloading capabilities, so the audit version bump does not leave later versioned Studio actions on a stale snapshot.

Endpoints (all require an authenticated console session with **role `admin`**: reviewer/auditor/member get `403 DENIED`; no/unknown token gets `401`; cross-origin GET/POST gets `403`; `X-Console-Tenant` handling matches other admin operations):
- `GET /api/capabilities[?app=<app>]` — read-only provider/tool inventory + policy allow state for the admin's tenant and optional app. Unknown query keys or repeated `app` → `400 INVALID_INPUT`; an invalid policy file → `400 INVALID_INPUT`; missing `plugins.json` → native `web` only; DSH absent → `200` with the `dsh-plugins` unavailable row. Response: `{ ok: true, tenant, app: string|null, manifest: { file: 'plugins.json', present }, policy: { file: 'dsh.capabilities.json', present, version }, providers: [{ id, source, version, health: { state, code?, detail? }, blocked: [{ name, reason }], tools: [{ name, provider, source, readOnly, allowed, description, origin?, originalName? }] }], tools: [...], counts: { providers, tools, allowed, blocked }, truncated }`.
- `GET /api/capabilities/notifications` — no query params (any query → `INVALID_INPUT`). Response: `{ ok: true, tenant, configured, channels: [{ kind, name }], env: NOTIFY_ENV_NAMES, retention: 20, recent: [...] }`. Only channel labels/kinds and env names are returned — never URLs or secrets. `recent` is the tenant's test-send history (newest first, hard max **20**): the console CheckpointStore is authoritative (`studio.capabilities.notifications.v1.<sha256(JSON.stringify([tenant]))>`, one JSON array per tenant); this handler's in-memory results are merged newest-first ahead of stored rows for entries not persisted yet (matched as a multiset, so duplicate deterministic notification ids are preserved). A store read failure falls back to in-memory recent; corrupt stored history fails closed on write (append never overwrites it) and a fresh handler with corrupt history sees empty history until fixed. History is per-tenant and only reachable by tenant admins; no pagination/export/TTL beyond the 20-entry cap.
- `POST /api/capabilities/notifications/test` — no query; requires `Origin` equal to the Studio origin and `X-Console-Tenant` equal to the session tenant; `Content-Type: application/json`; JSON object body ≤4,096 bytes with `{}` or `{"app":"<scope>"}` only (unknown keys/array/other types → `400 INVALID_INPUT`); sends one bounded `system` event (`subject: "Studio notification test"`, fixed text) through the env-configured channels; responds `200` with `{ ok, id, type: 'system', at, app?, results: [{ channel, kind, ok, status?, error?, attempts }] }`. Per-channel failures are captured with fixed error codes and HTTP status, still `200` with `ok: false`; no channels → `503 NOT_CONFIGURED`; invalid channel config (for example a non-Feishu host) → `400 INVALID_INPUT`; loopback/private destinations → `403 DENIED`; unexpected runtime failure → `RUNTIME_FAILED`. Request deadline is 25 s; the notifier timeout defaults to 8 s.
- **History and audit write (best effort):** after a send, the handler appends the result to the tenant's store-backed history via CAS (up to 4 attempts; newest-first, hard max 20; a corrupt store is never overwritten; a store failure leaves the entry in the in-memory fallback) and appends one `capabilityNotify` audit event (console state `events`; CAS/write path with up to 4 retries). Both are best-effort: a history or audit failure never fails the notification response (still `200` with the result). Refused/no-op requests (`NOT_CONFIGURED` 503, `DENIED` 403, `INVALID_INPUT` 400, non-admin/unauthorized, GET reads) write no history and no audit. The audit event is `{ actor: <who.user>, action: 'capabilityNotify', target: <app scope when it matches /^[a-zA-Z0-9_-]{1,64}$/, else 'notifications'>, at: <ISO timestamp>, requestId: <notification event id, e.g. ntf_<32hex>>, capabilityNotify: { ok, app?, channels: ['webhook'|'feishu'], failed: <count>, results: [{ channel, kind, ok, status?, error?, attempts }], code?: <first failing fixed error code> } }` — no URLs, secrets, subjects, event text, args or PII. History entries keep only the fixed result fields (`{ ok, id, type: 'system', at, app?, results: [...] }`).
- **Loopback limitation:** loopback/private notification targets are rejected by default (SSRF guard). For tests or a self-hosted local receiver, set `ConsoleHttpOptions.capabilities.allowPrivateNotify: true` (documented as tests/self-hosted only); this does not bypass the env channel/host guards otherwise.
- **DSH absent degradation:** if `plugins.json` is present but the DSH runtime/plugin worker is unavailable, the provider list still includes native `web` (ready) and reports `dsh-plugins` with `health: { state: 'unavailable', code: 'DSH_UNAVAILABLE', detail: ... }`, no tools; a broken/unreadable plugin manifest falls back to the native web pack plus the same `dsh-plugins` unavailable row. Notifications work without DSH.
- Colliding plugin tools appear under their canonical alias in `name` with `originalName` (declared name) and `origin`; the Studio view uses the same tool shape as `capabilities list|tools`.
- Bounds: at most 50 providers, 200 tools and 100 blocked entries are included (`truncated: true` when cut); provider/tool names ≤64 chars, descriptions ≤300 chars, health details ≤200 chars, blocked reasons ≤120 chars, error text ≤64 chars; no filesystem paths, outbound URLs or secrets appear in responses; provider inventory is cached for `providerCacheTtlMs` (default 30 s, keyed by manifest size/mtime).

- **Policy endpoints (implemented):** `GET /api/capabilities/policy` (admin-only; no query → `INVALID_INPUT`) reads `<root>/dsh.capabilities.json` via the core file policy store and returns `{ ok: true, file: 'dsh.capabilities.json', present, revision: <SHA-256 hex of exact stored bytes>|null, policy }`; a missing file is `{ present: false, revision: null, policy: { version: 1 } }`; corrupt/invalid/non-regular/oversized (>256 KiB) files → `400 INVALID_INPUT` (fixed; no path/detail); bounded by the core policy parser; no paths/secrets. `POST /api/capabilities/policy` (admin + `Origin` == Studio origin + `X-Console-Tenant` == session tenant + `Content-Type: application/json`; body ≤64 KiB strict JSON object with exactly `{ expectedRevision, policy }`; unknown/missing keys, arrays, bad JSON, oversized body or query → `400 INVALID_INPUT`) requires `expectedRevision` to be `null` or a 64-char lowercase SHA-256 hex and validates `policy` with `parseCapabilityPolicy`; it pre-reads the current policy (corrupt/unreadable → `400 INVALID_INPUT`, never overwritten), stale → `409 REVISION_CONFLICT`, missing + `null` → create, then the core file store performs the atomic CAS write (`0600` temp+rename); success `{ ok: true, revision, policy }` (no file/path; no path override accepted); a best-effort `capabilityPolicy` audit event is appended (audit failure swallowed; failed/stale/invalid writes append no audit).
- **Audit list (implemented):** `GET /api/capabilities/audit?limit=<1..100>` (admin-only, tenant-bound) returns only `capabilityNotify` and `capabilityPolicy` console events, newest-first by `at` descending (stable over insertion): `{ ok: true, limit, events: [{ actor, action, target, at, requestId?, revision?, capabilityNotify?, capabilityPolicy? }] }`; `limit` default 50, strict decimal 1..100 (`0`/`101`/negative/decimal/leading zeros/empty/duplicate/unknown query → `400 INVALID_INPUT`); subject/text/URLs/secrets excluded; other actions never returned; each tenant admin sees only its own events.
- **UI (implemented):** the panel fetches `/api/capabilities`, `/api/capabilities/notifications`, `/api/capabilities/audit?limit=50` and `/api/capabilities/policy` (policy separately so a corrupt policy error shows in the Policy editor while the rest renders). **Policy editor** shows file/present/revision, a textarea prefilled with pretty JSON and **Save policy** (client-side `JSON.parse`, POST `{ expectedRevision, policy }`, success flash + best-effort `GET /api/state` refresh + reload; `REVISION_CONFLICT` shows a fixed message and reloads latest; `INVALID_INPUT` keeps textarea; save disabled when policy failed to load). **Capability audit** table (`Time/Actor/Action/Target/Details`) shows newest events with English action labels (`Send test notification`, `Update capability policy`) and bounded details (≤240 chars); audit refreshes after policy save/test send; DOM text nodes only (no `innerHTML`).
- **`capabilityPolicy` audit event:** `{ actor: <who.user>, action: 'capabilityPolicy', target: 'policy', at, capabilityPolicy: { revision, tenants: [sorted names, max 50], approval, allow, deny } }` (`allow` = total allow entries across tenant+app scopes; `deny` = global + tenant + app deny entries; `approval` = policy approval length; counts stay complete; no tool names/rules/path/URLs/secrets; top-level `revision` stays an integer for other actions); visible in `GET /api/state` + Operations Audit (`更新能力策略`, detail 版本/租户/允许/拒绝/审批).
Example (console handler token + tenant header):

```sh
curl -s -H "Authorization: Bearer $TOKEN" -H "X-Console-Tenant: shop" \
  "http://127.0.0.1:18874/api/capabilities?app=returns"
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "X-Console-Tenant: shop" \
  -H "Origin: http://127.0.0.1:18874" -H 'Content-Type: application/json' \
  -d '{"app":"returns"}' "http://127.0.0.1:18874/api/capabilities/notifications/test"
```

## Official connectors catalog

The official connector catalog is `examples/dsh-connectors.json` (seven DSH `0.3.0-rc.4` connector bundles: `feishu`, `wecom`, `dingtalk`, `tencent-meeting`, `notion`, `tencent-docs`, `linear`, with localized titles/descriptions/capabilities/notes, `kind: 'connector-bundle'`, `appRuntimePreset: false`, `requiresDshProfile: true`, install command and docs URL). Connectors are NOT in `examples/dsh-plugins.json`/app-runtime presets; they install at the DSH profile level with `dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4` (DSH profile-level; not shipped with DSH; host-owned OAuth/permissions; there is no `dsh-app connectors install` wrapper — list + fixed command only). `dsh-app connectors list [term] [--json]` filters by id, package, localized title/description, capability or notes and returns `{ ok: true, connectors: [...] }`; the manifest read is bounded to a regular file ≤256 KiB without following symlinks (`O_NOFOLLOW`), `DSH_CONNECTORS_MANIFEST` overrides the path, and invalid/oversized/missing/malformed manifests or queries fail closed (`INVALID_INPUT`). The catalog module (`src/tooling/connectors-catalog.ts`) is CLI-internal in P2 (not a new `/tooling` export); the catalog is also a shipped example manifest.

- **Install command (implemented):** `dsh-app connectors install <id|package> [--profile web] [--dry-run] [--trust]` resolves an exact catalog entry (id, package or exact `package@version`) and builds the fixed `dsh plugin --profile <profile> add <package>@<version>` command (`profile` validated `^[a-z][a-z0-9-]{0,31}$`, default `web`). Without `--trust` or with `--dry-run` (dry-run wins) it executes nothing and returns `{ ok: true, connector, command, executed: false }`; only `--trust` without `--dry-run` spawns `dsh plugin --profile <profile> add <package>@<version>` with a spawn args array (no shell; child output drained bounded and not echoed) and returns `{ ok: true, connector, command, executed: true }`. `ENOENT` → `NOT_CONFIGURED` (`DSH CLI not found`); nonzero/spawn error → `TOOL_FAILED` (`DSH connector install failed`); invalid profile → `INVALID_INPUT` (`Invalid DSH profile`); arbitrary packages/commands are never run. `connectors list [term] [--json]` is unchanged.
## Official DSH presets

The official preset manifest is `examples/dsh-plugins.json` (all entries `@deepseek-ai/*` pinned at `0.3.0-rc.4`; **four manifest-verified presets** — `todo`, `time-context`, `tool-jobs`, `timeline`); catalog entries are searchable with `dsh-app plugins search <id|tool>` / `dsh-app plugins install <id>` and verifiable with `dsh-app plugins verify examples/dsh-plugins.json` or `dsh-plugin test`. `dsh-app plugins verify examples/dsh-plugins.json` passes for all four manifest presets. `tool-present` is docs-only because its probe presents a host path (`/usr/bin/env`) and is platform-dependent. Verify entries before enabling them, and enable their tools per tenant/app with `dsh-app capabilities enable <tool...>`.

Manifest-verified presets (with probes/context markers; installed via `dsh-app plugins install <id>` or `@deepseek-ai/<pkg>@0.3.0-rc.4 --trust`):

| Preset id | Package | Tools | Probe / marker |
| --- | --- | --- | --- |
| `todo` | `@deepseek-ai/dsh-tool-todo` | `todo_write` | probe `todo_write` (1 pending) with `allowParallelInProgress: false` |
| `time-context` | `@deepseek-ai/dsh-time-context` | (context only) | `contextIncludes: "Time sampled while preparing turn"`; `timeZone: UTC` |
| `tool-jobs` | `@deepseek-ai/dsh-tool-jobs` | `job_output`, `job_list`, `job_kill` | probe `job_list` → `(no background jobs)` |
| `timeline` | `@deepseek-ai/dsh-timeline` | `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply` | probe `timeline_pull`; `config.allowTodo: true` so it composes with `todo` |

Docs-only official presets (install commands; not manifest entries in `examples/dsh-plugins.json` — install the pinned package with `dsh-app plugins install @deepseek-ai/<pkg>@0.3.0-rc.4 --trust` (or `--dry-run` first), then enable their tools as above):

| Preset | Package | Capability |
| --- | --- | --- |
| tool-web | `@deepseek-ai/dsh-tool-web` | Official model-facing `web_search`/`web_fetch` (preferred web capability when the DSH runtime is present) |
| web-fetch-http | `@deepseek-ai/dsh-web-fetch-http` | Official HTTP fetch capability |
| tool-ask-user | `@deepseek-ai/dsh-tool-ask-user` | Structured ask-user questions |
| plan-mode | `@deepseek-ai/dsh-plan-mode` | Per-agent plan mode with user-reviewed exit |
| tool-goal | `@deepseek-ai/dsh-tool-goal` | Same-session goals |
| tool-schedule | `@deepseek-ai/dsh-tool-schedule` | Host-wide durable reminders |
| tool-skill | `@deepseek-ai/dsh-tool-skill` | Official skill tool |
| session-search | `@deepseek-ai/dsh-experimental-session-search` | Earlier-session search |
| auto-review | `@deepseek-ai/dsh-experimental-auto-review` | LLM per-tool authorization review |
| token-meter | `@deepseek-ai/dsh-token-meter` | Token metering/usage |
| tool-present | `@deepseek-ai/dsh-tool-present` | Official `present` tool; the probe presents a host path (`/usr/bin/env`), so it is platform-dependent — install with `dsh-app plugins install @deepseek-ai/dsh-tool-present@0.3.0-rc.4` and verify on your platform before use |

- **Official web presets are preferred when the DSH runtime is present**; the native `web` pack is the host-mode/enterprise-controlled fallback. `tool-web`, `web-fetch-http` and the other docs-only packages are intentionally not in the manifest presets until verified with plugin-kit/DSH matrix; track them via install commands and docs.
- **Excluded from app-runtime presets:** `dsh-tool-fs`/`dsh-tool-fs-search`, `dsh-tool-bash`, `dsh-tool-pwsh`/`dsh-pwsh-sandbox`, `dsh-tool-terminal`, `cordis*`, `worktree*` and `office-frame*` packages. The SDK's DSH child deliberately disables OS tools; host-owned tools and explicit DSH web/desktop setups remain the supported path. Do not add these families to app-runtime presets.
- `timeline` hides `todo_write` by default; its `config.allowTodo: true` keeps it composable with the `todo` preset. Start with the four manifest presets (`todo`, `time-context`, `tool-jobs`, `timeline`) and add docs-only presets after review; `tool-present` is docs-only because its probe presents a host path and is platform-dependent (verify it on your platform).
- **Promotion investigation (done):** after testing every docs-only candidate under DSH 0.3.0-rc.4/sdk-minimal, none qualifies for manifest promotion (service-only entries cannot be represented; interactive/network/state-dependent; complex bundle patch; no platform-independent probe for `tool-present`). The manifest stays four manifest-verified + eleven docs-only; see [Decisions and remaining work](#decisions-and-remaining-work).
- **Official connectors** (Feishu, WeCom, DingTalk, Tencent Meeting, Notion, Tencent Docs, Linear) are DSH-runtime profile bundles: see [Official connectors catalog](#official-connectors-catalog) and `dsh-app connectors list`; the `dsh-app connectors install` wrapper is a remaining optional decision, and credentials/OAuth are host-owned. The native `notify` pack is the host-mode outbound adapter, not a connector bridge.
- Skills use the existing skill loader/`dsh-app add skill`/`.dsh/skills`; do not bundle third-party skills as presets.

## P3 reviewed MCP presets

`examples/mcp-presets.json` is a docs-only reviewed list of **20** presets (all `appRuntimePreset: false`, no `tools`/`probe`/`contextIncludes`; **3 `pin: 'verified'`**, 17 `pin: 'unverified'`; see [Metadata snapshot](#metadata-snapshot-checked-2026-12-23-still-unverified) and [Install verification](#install-verification-isolated-2026-12-24)): vision (4: `modlens`, `dsh-vision-router`, `dsh-vision-toolkit`, `archify-dsh`), browser (1: `browser-skill-dsh-plugin`), computer-use (3: `dsh-windows-mcp`, `dsh-computer-use-win`, `dsh-cua-mcp`), artifacts (4: `next-ai-drawio`, `dsh-genui`, `dsh-openpencil`, `guizang-design`), providers (4: `workbuddy`, `openrouter`, `openai-compatible`, `image-gen`) and tui-mobile (4: `dsh-tui`, `dsh-pocket`, `dsh-mobile`, `dsh-zen-remote`). Each entry has install/usage/trust notes: review source, version/commit, `engines.dsh`/DSH 0.3 compatibility and requested permissions before install; nothing is installed or adopted automatically, and these are not app-runtime presets. `dsh-tui` research is 0.2-only; WorkBuddy is reached via `dsh-connect-workbuddy`; OpenRouter/OpenAI-compatible are SDK model-gateway configurations, not MCP tools. Model-facing capability memory tools are still not built (only if an official DSH gap is proven).

### Metadata snapshot (checked 2026-12-23; still unverified)

`examples/mcp-presets.json` entries now carry `version` (latest published or `null`), `published` (`true`/`false`/`null`), `enginesDsh` (declared range or `null`), `dsh03` (`declared-compatible` | `declared-incompatible` | `unknown` | `null`) and `checkedAt: '2026-12-23'`, plus updated notes; they remain `pin: 'unverified'`, `appRuntimePreset: false` and carry no tools/probe. Snapshot: **17 published**, 1 not found (`dsh-openpencil`, 404 → `published: false`, `version: null`), 2 no-package providers (`openrouter`, `openai-compatible`, both `null`); `dsh03`: **6 declared-compatible** (`dsh-vision-router`, `dsh-computer-use-win`, `dsh-genui`, `guizang-design`, `workbuddy`, `dsh-zen-remote`), 0 declared-incompatible, **12 unknown**, 2 `null`. **This metadata is not plugin-kit or DSH runtime verification** — `declared-compatible` is only from `engines.dsh` via semver `includePrerelease`. Caveats: `guizang-design`/`dsh-vision-router` ranges admit `0.3.0-rc.4` only under `includePrerelease` (upper bound may intend 0.2.x-only); `dsh-tui` research notes are 0.2-only; `@deepseek-ai/dsh-cua-mcp` latest is a `0.2.3-alpha.1` prerelease. Install guidance: review package/source and pin an exact version; DSH plugin manager/`dsh plugin --profile <profile> add`, MCP via `dsh-app add mcp`, providers via the SDK model gateway/DSH settings, client/TUI via the DSH profile; no preset is installed or verified by the SDK.
### Install verification (isolated, 2026-12-24)

Every entry carries `installVerification: { status: 'verified'|'dry-run'|'failed'|'skipped'|'not-found'|'not-applicable', method, checkedAt: '2026-12-24', detail }`. **`pin: 'verified'` only for 3 isolated install+probe successes** — `modlens` (`modlens_read_image`), `dsh-genui` (`render_ui`/`validate_dsh_ui`), `next-ai-drawio` (draw.io MCP tools via `tools/list`; caveat: unpinned npx MCP server); **17 remain unverified** (`pin: 'unverified'`); all 20 stay `appRuntimePreset: false`, docs-only, no automatic install or app-runtime adoption. Snapshot: **verified 3, failed 7, skipped 3, dry-run 4, not-found 1, not-applicable 2**. Failed: `dsh-vision-router`, `dsh-vision-toolkit`, `archify-dsh`, `browser-skill-dsh-plugin`, `workbuddy`, `image-gen` (Web-UI/skill/provider bundles → `PLUGIN_CAPABILITY_MISSING`), `guizang-design` (`INSTALL_FAILED`). Skipped (computer-use/OS not executed): `dsh-windows-mcp`, `dsh-computer-use-win`, `dsh-cua-mcp`. Dry-run (client/TUI inspected + selector dry-run only): `dsh-tui`, `dsh-pocket`, `dsh-mobile`, `dsh-zen-remote`. Not found: `dsh-openpencil` (npm 404). Not applicable: `openrouter`, `openai-compatible` (provider configs). Methods: npm pack inspection (all 18 published); `plugins install --dry-run` (all 17 published); isolated temp `--trust` + DSH 0.3.0-rc.4 probe (10 attempted; `tools/list` only, no tool calls). `pin: 'verified'` is scoped to that isolated check only — not plugin-kit matrix, global DSH compatibility or app-runtime adoption; `trust` text remains unverified/review. Caveats: `next-ai-drawio` unpinned npx MCP server, `dsh-vision-toolkit` declares `compatibility.dsh` including `0.3.0-rc.4` though `engines.dsh` is absent, `dsh-tui` research is 0.2-only. Install guidance unchanged.

## Decisions and remaining work

**Decided:**
- **Keep 26 `DshError` codes; no 27th `CAPABILITY_UNAVAILABLE`.** Capability states map to existing codes/health: blocked/disabled/not allowlisted/unknown/duplicate tool → `DENIED` (403); input → `INVALID_INPUT` (400); output → `INVALID_OUTPUT` (502); provider/tool failure → `TOOL_FAILED` (502); cancel/deadline/abort → `ABORTED` (504); per-tenant worker capacity/quota/backpressure → `TENANT_BUSY` (429); worker crash/DSH runtime → `RUNTIME_FAILED` (500); approval/provider/capability not configured → `NOT_CONFIGURED` (503); unavailable/disabled capabilities are omitted from exposed tools + provider health (`state: 'unavailable'|'degraded'`, `code: 'DSH_UNAVAILABLE'|'blocked-tools'`; `DSH_UNAVAILABLE` is a health-detail code, not a `DshError` code). Rationale: no consumer need; a 27th code would ripple TS/errors/docs/tests/Go/Python maps/OpenAPI/Studio enums; revisit only if a real caller needs it.
- **Memory pack implemented (P3, opt-in).** The official DSH 0.3.0-rc.4 gap made the case: official DSH has session persistence/search, skills, metadata and token metering, but no model-facing curated `remember`/`recall`/`forget`. The native `memory` pack is implemented opt-in (runtime `memory?`; default disabled) with tenant+user ACL, intrinsic approval-gated writes, in-memory/file stores, no silent capture and no memory text in audit/errors; no Postgres memory store yet (host can implement `CapabilityMemoryStore`); prompt-injection/untrusted-data and PII/retention risks are documented; conversation memory stays separate. See [Native memory pack](#native-memory-pack-p3-opt-in).
- **Plugin install registry/rollback implemented (P3, local).** `.dsh-plugins/registry.v1.json` records installed pins/history with CAS under `.dsh-app-install.lock`; replacing a different pin snapshots the previous store+row under `.dsh-plugins/.rollback/<id>/<sha256(identity)>/`; `dsh-app plugins rollback <id> [--dry-run] [--trust]` previews or atomically restores the previous pin (consumes single-level `previous`, no network); `plugins registry`/`plugins history` inspect; `/tooling` exports `rollbackPlugin`/`pluginRegistry`/`pluginHistory`. Source of truth remains `plugins.json` + `.dsh-plugins/`; limits: local per project, no remote registry/auto upgrades, no tarball integrity, no toggle-back, no GC, corrupt registry blocks install/rollback until repaired. See [Install registry and rollback](#install-registry-and-rollback-local-implemented-p3).
- **Optional sibling package split evaluated and deferred.** Keep the capability layer as the core `./capabilities` subpath. Evidence: the layer is 17 files and imports only core contracts (public via `/contracts`) plus internal runtime/connector helpers (`compileJsonObjectParameters`/`validateJsonObjectArguments`, `createPluginWorker`/plugin-worker-core, `resolveDshVersions`, `connectors/web`/`notify` not public via `/connectors`); extracting would need public/bridge exports, core `./capabilities` removal or re-export, Studio/CLI/tests/check-release/publish 5-archive/docs churn, and a 5th package while Studio/plugin-kit/client npm publication is still pending. Revisit only if the layer outgrows the subpath (>~2–3k LOC/tests) or needs an independent release cadence.
- **Official preset promotion investigated — no candidate qualifies.** The manifest stays four manifest-verified (`todo`, `time-context`, `tool-jobs`, `timeline`) + eleven docs-only. Tested under DSH 0.3.0-rc.4/sdk-minimal: `tool-web` (no web service/provider in sdk-minimal; probe would hit network); `web-fetch-http` (service-only provider, no model tools/contextIncludes); `tool-ask-user` (interactive user-questions channel absent); `plan-mode` (exit_plan_mode only active in plan mode); `tool-goal`/`tool-schedule`/`tool-skill` (+ goal/schedule/skill service bundles are Cordis services with no model tools/contextIncludes; manifest cannot represent service-only entries; tool alone lacks the service); `session-search` (complex multi-insert bundle patch rejected by native DSH client resolver); `auto-review` (no model tools/contextIncludes); `token-meter` (already built into sdk-minimal; no tools); `tool-present` (no platform-independent deterministic probe: needs an existing regular file; relative paths resolve to a random temp root; `/usr/bin/env` host-dependent failed on Ubuntu CI; `/etc/hosts` differs by OS).

**Remaining:**
1. P3 preset deeper install/review (desktop/OS/client presets: 3 isolated verified, 7 failed, 3 skipped, 4 dry-run, 1 not-found, 2 not-applicable; all docs-only, no automatic install or app-runtime adoption).
2. Optional sibling package split — evaluated and deferred (see above); revisit only if the layer outgrows the core subpath.
3. Existing limits: write approval is a global host classification; direct writes can supply `approval.idempotencyKey` (no downstream transaction); suspended writes have no cross-run business-key dedupe; default `reconcile: null`; Studio policy editor is local-file/raw-JSON only and capability audit covers only two Studio actions; `connectors install` needs a local DSH CLI; no DSH UI/shell/fs/desktop/vision.
## Limitations

- **Tool aliases depend on provider/manifest order.** Colliding DSH plugin tools get deterministic aliases (`<prefix>_<original>`, `_2` suffix; native web tools keep their names; `originalName`/`origin` recorded); aliases are stable for the same provider/manifest order but can change if plugin/manifest order changes, so keep order stable and re-check allowlists. Invalid names and unsupported schemas remain blocked fail-closed.
- **Write-tool approval limits.** Policy `approval` is a global host classification (no per-tenant/app approval lists); plugin write tools can supply `approval.idempotencyKey` for direct writes (no downstream transaction; suspended writes keep the run-scoped key and have no cross-run business-key dedupe); default `reconcile` is `null` (lost replies may stay running until the host reconciles); reconcile `args` come from the current run's cache (may be `{}` after restart/cross-host); the CLI `capabilities call` has no approval path. Native web is read-only; notify has no model tools.
- **Enterprise policy store, quotas and audit are implemented with explicit limits.** `policyStore` supports file/memory/PostgreSQL stores (Postgres is the shared multi-node path via `postgresHaPool`/Patroni; no local cache, fail closed); shared quotas use the PostgreSQL limiter across nodes (`quotas` option; per-call DB round trips, DB fail-closed, no local fallback) and per-node in-memory quotas remain the dev/single-node fallback; audit goes to a host sink (no built-in audit table; best-effort); Studio policy editor + capability audit view are implemented (local file policy only, no Postgres policy store wiring in Studio; raw JSON; audit covers only the two Studio actions). Remaining: plugin install registry/rollback and optional sibling split. Local `dsh.capabilities.json` + `plugins.json`/`.dsh-plugins` remain the default for single-node use; the only per-tenant pool bound is `maxTenants` 16 (`TENANT_BUSY`).
- **No DSH UI/skill/context/session/service plugin adoption.** Only tool-capable DSH plugins are adopted as model tools; those other plugin types stay catalog/presets/docs only; skills go through the existing skill loader.
- **Warm worker serialization.** Calls are FIFO per harness; parallel/tenant scale-out uses a per-tenant worker pool. A slow call serializes the same tenant's harness. A crashed/aborted harness tears down; the next call starts a fresh one (abort/timeout teardown continues in the background).
- **No user questions/approval prompts in the plugin worker.** sdk-minimal is non-interactive; user-question/approval flows stay in the SDK/Studio host flows. Official presets that require interactive host flows (for example `dsh-tool-ask-user`) are docs-only install commands in P1.
- **DSH 0.3 compaction quirk.** Large tool outputs trigger a `CONTEXT CHECKPOINT COMPACTION` auxiliary model request before the receipt; the worker answers neutrally and accepts only the `call_0` `tool_result`. Model-call bound is 8 for calls.
- **No 27th error code.** The capability layer reuses existing `DshError` codes; the 27th `CAPABILITY_UNAVAILABLE` code was considered and rejected (see Decisions and remaining work). Missing DSH is reported as provider health `unavailable` with code `DSH_UNAVAILABLE`.
- **Studio notification history, policy editor and audit are best-effort/limited.** History is stored per tenant in the console CheckpointStore (`studio.capabilities.notifications.v1.<sha256([tenant])>`, newest-first, hard max 20; no TTL, pagination or export; deterministic notification ids may repeat and are preserved as a multiset); the in-memory fallback is per handler instance and lost on restart; if a store write fails the entry may never be persisted; corrupt stored history fails closed on append (never overwritten) and is hidden on read with the in-memory fallback; `capabilityNotify` audit events use the console CAS/write path (up to 4 retries) and are visible in `GET /api/state` + Studio Operations Audit, but audit write failures are swallowed and never fail the notification response; refused/no-op requests write no history and no audit; audit stores only fixed result fields/codes/counts, channel labels and app scope (no URLs, secrets, subjects, event text, args or PII). Only env-configured webhook/Feishu channels are used; loopback/private targets are blocked unless `allowPrivateNotify` (tests/self-hosted only); `POST .../test` requires the console `Origin` header; there is no durable outbox/delivery queue or retry. Studio's policy editor writes only the local file policy (single-node/single-process CAS via the core file policy store; it does not wire the Postgres policy store — multi-node gateway deployments use it programmatically; file CAS cannot coordinate across hosts); Studio has no policy approval runtime (`policy.approval` is validated/stored/counted only; host review wiring stays programmatic); capability audit covers only the two Studio actions `capabilityNotify`/`capabilityPolicy` (no runtime invoke events unless a host sink handles them; the audit list is recent events only — console events capped at 1000, API max 100/call; no pagination/export); the policy editor is raw JSON (no structured per-tool/per-tenant field editor); a corrupt existing policy file is fail-closed (cannot be overwritten through the API; fix/remove out-of-band); audit failure is best-effort (policy saves; the audit event may be missing); `expectedRevision` must match the exact current revision (no merge/force); tenant admins share the same global policy file while audit events are tenant-scoped.
- **MCP/HTTP connectors stay existing adapters.** `mcpTool`, MCP extensions, `openApiGetTool` and business connectors are not capability provider sources; official DSH connector bundles are listed in [Official connectors catalog](#official-connectors-catalog) and install at the DSH profile level; reviewed MCP presets are docs-only (`examples/mcp-presets.json`; see [P3 reviewed MCP presets](#p3-reviewed-mcp-presets)).
- **P3 reviewed presets: 3 isolated verified, 17 unverified, docs-only.** `examples/mcp-presets.json` lists 20 reviewed presets (`appRuntimePreset: false`, no automatic install/app-runtime adoption): `pin: 'verified'` only for 3 isolated install+probe successes (`modlens`, `dsh-genui`, `next-ai-drawio`), scoped to that isolated check only (not plugin-kit matrix, global DSH compatibility or app-runtime adoption); 7 failed (Web-UI/skill/provider bundles), 3 skipped (computer-use/OS), 4 dry-run (client/TUI), 1 not-found (`dsh-openpencil`), 2 not-applicable (provider configs); deeper desktop/OS/client install/review remains.

## Related

- [Enterprise capability layer design](enterprise-capability-design.md) · [Capability packs research and plan](capability-packs-plan.md)
- [Plugin kit](plugin-kit.md) · [Plugin compatibility](plugin-compatibility.md) · [Bundled plugins](plugin-catalog.md) · [Build a plugin](plugin-development.md) · [Native DSH](dsh.md) · [MCP](mcp.md) · [Agent Skills](skills.md)
- [Extensions](app-extensions.en.md) · [Agent guide](agent-guide.md) · [Errors](errors.md) · [Studio package](studio-package.md) · [Studio guide](studio.md) · [Architecture](architecture.md) · [Migration 0.12 → 1.0](migration-0.12-to-1.0.md)
