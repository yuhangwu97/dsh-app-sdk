# Capability layer plan: official DSH presets first, native web + notify, tool-capable plugin adoption

Status: **A+ scope approved — P0 done; P1 complete; P2 implemented** (`@yuhangwu97/dsh-app-sdk/capabilities` subpath, native `web`/`notify` packs, tool-capable DSH plugin adoption via the warm worker, deterministic host aliases, local policy and `dsh-app capabilities` CLI, Studio Capabilities/Notifications panel + API with persistent per-tenant history + `capabilityNotify` audit, official presets catalog 4 manifest-verified + 11 docs-only, write-tool approval, enterprise policy store/Postgres/quota/audit, connectors catalog + `dsh-app connectors list`, P3 MCP presets catalog; tests/docs/zh/counts/site). Remaining: memory P3 optional (gap proven), P3 preset install/review, plugin install registry/rollback, optional sibling package. Snapshot date: 2026-12-23.
Design baseline: [enterprise capability layer design](enterprise-capability-design.md).

Sources: the official DSH 0.3.0-rc.4 packages (`@deepseek-ai/dsh`, `@deepseek-ai/dsh-official-bundles`), the DSH Works open registry (`https://dsh.works/awesome-dsh-plugins/market/index.json`, 17,784 npm-market entries; 49,776 filtered entries across 17 functional areas), this repository's catalog, and the plugin-kit demo reports. Star counts are the registry's `sortKeys.stars` (GitHub stars, attention signal only, not quality). DSH has no first-party marketplace yet; discovery is community-driven and noisy (the registry reports filtering 49,064 topic repositories down to 49,776 kept/filtered entries, rejecting 7,559). Treat all community plugin claims as unverified until checked with `dsh-plugin test` and the DSH matrix. The ecosystem tables below are research input; they do not change the A+ scope in this plan.

## 1. What the DSH ecosystem is building

### 1.1 Official DSH bundles and plugins (0.3.0-rc.4)

Official capability packages (`@deepseek-ai/dsh-*`), grouped by what they do:

| Area | Packages | Capability |
| --- | --- | --- |
| Profiles | `dsh-base`, `dsh-headless`, `dsh-web-app`, `dsh-acp-app`, `dsh-sdk-app`, `dsh-sdk-preset`, `dsh-sdk-minimal`, `dsh-cua-mcp` | Profile bundles: base, one-shot headless, web UI, ACP stdio, SDK/JSON-RPC, computer-use MCP |
| Web | `dsh-tool-web`, `dsh-web-fetch-http` | Model-facing `web_search` / `web_fetch` over `ctx.web`, HTTP fetch capability |
| Planning | `dsh-tool-todo`, `dsh-plan-mode`, `dsh-tool-goal`, `dsh-goal`, `dsh-goal-round-driver`, `dsh-command-goal`, `dsh-timeline` | `todo_write`, per-agent plan mode with user-reviewed exit, same-session goals and goal rounds, task trees/progress timeline |
| Orchestration | `dsh-tool-workflow`, `dsh-workflow-ptc`, `dsh-tool-subagent`, `dsh-tool-subagent-control`, `dsh-subagent-claude-code`, `dsh-subagent-codex` | Workflow script/PTC orchestration, subagent delegation and control, on-demand Claude Code/Codex subagents |
| Sessions | `dsh-session-persistence-sqlite`, `dsh-session-projection`, `dsh-session-reference`, `dsh-session-auto-resume`, `dsh-experimental-session-search`, `dsh-experimental-session-titles`, `dsh-latest-reminder` | SQLite persistence, projection, session references, auto-resume, earlier-session search, titles, per-turn reminders |
| Context | `dsh-time-context`, `dsh-tmux-context`, `dsh-token-meter`, `dsh-compaction-basic`, `dsh-compaction-tool-result-pruner`, `dsh-command-compact`, `dsh-persona`, `dsh-agent-instructions`, `dsh-tool-skill`, `dsh-skill`, `dsh-skill-filesystem`, `dsh-skill-office` | Time/terminal context, token metering, compaction and tool-result pruning, persona, AGENTS.md/CLAUDE.md instructions, skill loading and Office skills |
| Tools/safety | `dsh-tool-ask-user`, `dsh-tool-schedule`, `dsh-schedule`, `dsh-tool-jobs`, `dsh-jobs-local`, `dsh-tool-present`, `dsh-tool-fs`, `dsh-tool-fs-search`, `dsh-tool-bash`, `dsh-tool-pwsh`, `dsh-fs-local`, `dsh-pwsh-sandbox`, `dsh-tool-workspace-dependencies`, `dsh-experimental-auto-review` | Ask-user questions, host-wide durable reminders, background jobs, explicit file delivery, filesystem/shell/PowerShell tools and sandbox, workspace dependencies, LLM per-tool authorization review |
| MCP/interop | `dsh-mcp-client`, `dsh-mcp-resources`, `dsh-http-proxy` | MCP server tools and resources, HTTP proxy |
| Official connectors | `dsh-feishu`, `dsh-wecom`, `dsh-dingtalk`, `dsh-tencent-meeting`, `dsh-notion`, `dsh-tencent-docs`, `dsh-linear` | Feishu docs/messages; WeCom docs/calendar/meetings/to-dos/messages; DingTalk calendar/to-dos/docs/AI tables/group chats/contacts; Tencent Meeting meetings/recordings/minutes; Notion pages/databases; Tencent Docs; Linear issues/projects/comments |
| Optional/experimental bundles | `dsh-experimental-plugin-market-bundle`, `dsh-experimental-forge-bundle`, `dsh-experimental-inspector-profile`, `dsh-experimental-liveshare`, `dsh-experimental-voice-input-bundle`, `dsh-read-aloud-bundle`, `dsh-experimental-ralph-bundle`, `dsh-voice-input-bundle`, `dsh-client-ui-connectors`, `dsh-client-ui-exec-host`, `dsh-experimental-voice-input-bundle`, etc. | Plugin market Discover tab, change-request/worktree forge panel, inspector, live share, voice input/read aloud, ralph loop, connectors tab, execution-host picker |

### 1.2 Community mainstream plugins (DSH Works, by functional area, stars)

Top entries by stars (snapshot 2026-12-23; `0.3` means the latest version's `engines.dsh` admits 0.3.0-rc.4, `untagged` means no engine declared, `no` means declared older range — re-verify all with plugin-kit before bundling):

| Area | Plugin | Stars | Capability | DSH 0.3 |
| --- | --- | ---: | --- | --- |
| UI/workbench | `dsh-better-sidebar` | 5553 | Full sidebar workbench: file rendering/editing, terminal, Git, subagents, third-party tabs | 0.3 |
| UI/design | `@next-ai-drawio/dsh` | 37669 | AI draws on a live draw.io canvas in the sidebar, hand-editable, versioned | untagged |
| UI/design | `@changfenhuang/dsh-genui` | 1178 | Inline interactive UI components in assistant replies via the `dsh-ui` fence | 0.3 |
| UI/design | `dsh-design-studio` | 371 | Design workbench: web/app/poster screens in the right sidebar | 0.3 |
| Knowledge/RAG | `@wxg-prc-cpg/dsh-weknora` | 39843 | WeKnora knowledge retrieval: semantic search, document reading, RAG/agent answers | untagged |
| Capabilities | `dsh-mole` | 78813 | Official Mole CLI skill: disk usage read, preview/run cleanup on macOS/Windows | 0.2 only |
| Capabilities | `@plannotator/dsh` | 17713 | Plan review with visual annotation | 0.2 only |
| Capabilities | `@wxg-prc-cpg/browser-skill-dsh-plugin` | 11188 | BrowserSkill browser automation (`browser_*` tools) | untagged |
| Capabilities | `billion-context` | 9652 | Context compression: small windows, month-long sessions | untagged |
| Capabilities | `dsh-ops` | 6531 | Native file and PTC tools on Windows/Linux/macOS | 0.3 |
| Capabilities | `@astron-team/skillhub-dsh` | 5606 | SkillHub browsing and local skill management | untagged |
| Capabilities | `dsh-connect-workbuddy` | 2849 | Connect locally signed-in WorkBuddy models to DSH, read-only credits overview | 0.3 |
| Capabilities | `dsh-free-search` | 2385 | Keyless web search (DuckDuckGo HTML backend) | 0.3 |
| Capabilities | `dsh-media-desk` | 1989 | Script/title/cover/storyboard drafting | 0.3 |
| Capabilities | `dsh-guizang-design` | 1295 | Design skills: web decks, cards, typography | 0.3 |
| Capabilities | `dsh-drawai` | 1203 | Editable draw.io canvas + AI diagram tools | 0.3 |
| Capabilities | `@chorus-aidlc/chorus-dsh` | 1243 | Lifecycle/MCP/prompt/skill bundle | 0.3 |
| Planning | `dsh-planning-with-files` | 28728 | Per-turn plan injection, write reminders, compaction recovery, turn tracking | 0.2 only |
| Agents | `dsh-agent-teams` | 3441 | AgentTeams: coordinate subagent teams from the web UI | 0.3 |
| Agents | `comet-dsh-plugin` | 3350 | Resumable long-horizon workflow + skill platform + memory | 0.3 |
| Agents | `dsh-claude-dashboard` | 2029 | Data-backed dashboard skill (baoyu-design) | 0.3 |
| Memory | `@memtensor/memos-local-plugin` | 12686 | L1/L2/L3 memory, reflection-weighted value backprop, skill crystallization | 0.3 |
| Memory | `dsh-context` | 5717 | Context tab: what the model's context window is made of | 0.3 |
| Memory | `@zilliz/memsearch-dsh` | 3100 | Shared markdown memory across agents, capture/recall | untagged |
| Memory | `dsh-deja` | 1971 | Session history of 19 other coding agents: recall, session digest | 0.3 |
| Memory | `dsh-mnemon` | 1307 | Local-first three-tier memory: runtime, searchable docs, supervised memory | 0.3 |
| Memory | `dsh-thoughtdag` | 865 | Editable thought graph from the current session | 0.3 |
| Vision | `@tt-a1i/archify-dsh` | 113385 | Architecture-diagram skill bundle | untagged |
| Vision | `@liustack/modlens` | 5221 | Vision for text-only models: image understanding via a `dsh.bundle` | untagged |
| Vision | `dsh-vision-router` | 1331 | Turn-level vision routing, provider fallbacks, cached `vision_describe` | 0.3 |
| Vision | `@anionex/dsh-vision-toolkit` | 961 | Image Q&A, long-screenshot OCR, UI restoration for text-only models | 0.3 |
| Channels | `@xmanrui/dsh-im` | 4180 | QR-code IM channel: Feishu, WeChat, DingTalk bots | untagged |
| Channels | `dsh-pocket` | 3400 | Phone access to DSH | 0.3 |
| Usage/cost | `dsh-whale-widget` | 7715 | DeepSeek balance / usage widget | 0.3 |
| Usage/cost | `dsh-plugin-cost-meter` | 3616 | DeepSeek usage and cost tracking | 0.3 |
| Usage/cost | `dsh-tokenledger` | 1771 | Token attribution / tracing / budget alerts | 0.3 |
| Safety | `@plannotator/dsh` | 17713 | Plan review / visual annotation | 0.2 only |
| Marketplace | `dshmarket` | 15292 | Visual plugin market inside DSH: browse/search/one-click install | 0.3 (alpha/rc ranges) |
| Fun | `dsh-pet` | 7377 | Floating desktop pet in the web UI | 0.3 |
| TUI/mobile | `@deepseek-harness-tui/dsh-tui` | 9312 | Claude Code-style interactive TUI front door | 0.2 only |
| Skills | `@vinvcn/dsh-mattpocock-skills-zh` | 6823 | Matt Pocock skills suite deck (wayfinder, etc.) | 0.3 |
| Knowledge | `scansci-pdf` | 1332 | PDF/literature MCP tools | 0.3 |
| Providers | `@struktoai/mirage-dsh` | 4068 | Mirage workspace providers (`ctx.fs`/`ctx.shell` over mounted resources) | 0.2 only |
| Providers | `dsh-image-gen` | 2193 | Text-to-image / image-to-image | untagged |

Takeaways:
- The largest community attention is in **UI/workbench (1,551 entries)**, **capabilities/tools (4,200)**, **memory/context (3,018)**, **agents/orchestration (1,699)**, **models (1,296)**, **usage/cost (1,016)**, **knowledge (697)** and **vision (503)**. Most entries are small/single-author; only a few cross 1,000 stars.
- **Many popular plugins are not yet DSH 0.3-ready** (declared `0.2.x` or untagged). This is the main ecosystem gap: the official 0.3 line moved the engine range and some tool/plugin seams; a plugin that claims compatibility without a verified `engines.dsh` must be checked before it can be recommended.
- The official DSH line is already strong in **web search/fetch, planning/goals, todo, session persistence/search, token metering/compaction, connectors (Feishu/WeCom/DingTalk/Notion/Tencent Docs/Linear/Tencent Meeting), MCP and skills**. The community is strongest in **UI shells, visual workbenches, memory/context panels, long-horizon workflows, vision and IM channels**.

## 2. Positioning and what dsh-app-sdk already covers

`dsh-app-sdk` is an **enterprise agent application SDK plus a thin DSH capability consumption and governance layer** — not another DSH, not a DSH UI clone, not a plugin marketplace or runtime replacement. The core SDK stays the enterprise app SDK (`createAgent`, `createApp`, gateway, knowledge, memory, approvals, workflows, Studio, clients; **18 root exports**; host/no-DSH mode works). The capability layer lets apps consume DSH ecosystem capabilities under enterprise governance without reimplementing DSH official capabilities or putting DSH plugin code in the host.

A+ scope in one line: **official DSH presets first; native packs only `web` + `notify`; only tool-capable DSH plugins are adopted; the control plane is optional (local policy default; enterprise policy store/Postgres, per-tenant quotas, audit events and HA notes implemented); no fifth npm package.**

| Capability | Current SDK | A+ scope / gap |
| --- | --- | --- |
| Agent/app runtime, tools, approvals, durable workflows | `createAgent`, `createApp`, `workflow({durable})`, `tool({approval})`, `DshError`, testing toolkit | No change; existing seams are used by capability tools |
| HTTP/SSE gateway, tenant isolation, mailbox/inbox, audit, quota | `createApp` gateway, `createTenantGateway`, Studio inbox/approval, budget/ledger | No change; capability router reuses host authorization/audit/quota |
| Knowledge/RAG, documents, ingestion, citations | `askKnowledge`, knowledge adapters (memory/Postgres/RAG), evidence checks | No change; memory guidance reuses this rather than new native memory tools |
| Conversation memory | `createMemory`, context history, retention | No native `remember`/`recall`/`forget` tools in P1/P2; reuse existing memory/knowledge + official presets; memory tools only P3 if an official gap is proven |
| MCP servers/resources, reviewed plugins, skills | `dsh.extensions.json`, `dsh-app add mcp|skill|plugin`, `loadExtensions`, `loadSkill` | Keep; tool-capable DSH plugin adoption implemented in P1 (`dshPluginProvider` via warm worker, allowlisted tools); skills continue through the existing skill loader/packs; MCP/HTTP adapters are outside the capability provider SPI |
| DSH plugin presets | `examples/dsh-plugins.json`: `todo`, `time-context`; plugin catalog + `dsh-app plugins install` + plugin-kit verification | **Implemented in P1**: `examples/dsh-plugins.json` carries 4 manifest-verified official presets (`todo`, `time-context`, `tool-jobs`, `timeline`); 11 more (`tool-web`, `web-fetch-http`, `tool-ask-user`, `plan-mode`, `tool-goal`, `tool-schedule`, `tool-skill`, `session-search`, `auto-review`, `token-meter`, `tool-present`; `tool-present`'s probe presents a host path and is platform-dependent) are docs-only install commands; exclude fs/bash/pwsh/terminal/cordis/worktree/office-frame |
| Studio console/workbench/verification | `dsh-app console`, `init enterprise`, `verify`, budget/ledger, model gateway | **Implemented in P1**: admin-only **Capabilities** page (providers/tools/policy state/channels/recent test sends + Send test notification; aliased tools show `Original name`) and `GET /api/capabilities[?app=]`, `GET /api/capabilities/notifications`, `POST /api/capabilities/notifications/test`; persistent per-tenant notification history in the console CheckpointStore + `capabilityNotify` audit (best effort); `dsh-app capabilities list|tools|call|enable|disable` covers the local/CLI flow |
| Web search/fetch | — | Native `web` pack implemented in P1 (`src/connectors/web.ts` + `nativeWebProvider`; host-mode/enterprise-controlled fallback, read-only, SSRF-safe, keyless DuckDuckGo + configurable providers); official `dsh-tool-web`/`dsh-web-fetch-http` presets are preferred when the DSH runtime is present |
| Plan/goal lifecycle | Durable workflows/approvals/checkpoints exist; no native plan tools | No native planning pack; reuse existing durable/approval/checkpoint + official `todo`/`plan-mode`/`tool-goal`/`tool-skill` presets |
| Context/usage view | Usage/ledger exist; no context composition view | Reuse existing usage/ledger; official `token-meter`/`timeline` presets in the P1 catalog; no new native context pack |
| Notifications/channels | Studio inbox + webhook receipts; no outbound notifications | Native `notify` pack implemented in P1 (`src/connectors/notify.ts`: HMAC-signed webhook + Feishu card/text, stable event ids, retries for safe statuses, SSRF/host allowlist guards; no model tools); Studio notifications panel/API implemented (store-backed per-tenant history + `capabilityNotify` audit; in-memory fallback when the store is unavailable); official connectors catalog/CLI list implemented (`examples/dsh-connectors.json`, `dsh-app connectors list [term] [--json]`, profile-level `dsh plugin --profile web add` command; `dsh-app connectors install` wrapper is a remaining optional decision) |
| Vision/browser/computer use, TUI/mobile, artifacts/genui | MCP/plugin extension and browser/Go/Python clients only | Not native; reviewed MCP presets only in P3 |
| Providers | DeepSeek/OpenAI-compatible/host models in model gateway | No provider presets in P1; P3 reviewed presets only when a host-owned, auditable adapter exists |

## 3. A+ plan: capability layer (official presets first)

Build a **thin capability layer** in CORE as a new public subpath `@yuhangwu97/dsh-app-sdk/capabilities` (exports **60 → 61**; root stays **18**; new `src/capabilities` layer in the 5-layer guard — check-layers **200 files / 917 internal imports / 0 violations** at P1) with `createCapabilityRuntime`/`nativeWebProvider`/`dshPluginProvider`, a `dsh-app capabilities` CLI (`list|tools|call|enable|disable`) and local `dsh.capabilities.json` policy. Studio Capabilities/Notifications panel + the verified official presets catalog remain P1 deliverables. No fifth npm package in P1. Details, contracts, architecture and error mapping: [enterprise capability layer design](enterprise-capability-design.md).

Principles:
1. Host-owned, authorized, auditable: every capability tool is a `BusinessTool` or Studio panel/outbox event using existing `authorize`/`checkAccess`/approval/audit/tenant/citation rules; credentials stay in the host; errors reuse existing `DshError` codes; no secret/prompt/PII leakage.
2. Official presets first: the verified official DSH preset catalog is the default source of DSH ecosystem capabilities; the native layer covers only the gap (host-mode web fallback and outbound notify).
3. Zero DSH dependency for native packs: `web` and `notify` work with host models and do not require the optional DSH runtime; DSH plugin capabilities/presets degrade visibly when DSH is absent.
4. Not a bundle of third-party code: do not vendor community plugins into the SDK tarball. Catalog/preset entries are pinned and verified with plugin-kit; adopted plugins are installed through the existing `dsh-app plugins install` path.
5. Trust boundary: web fetch uses host allow/deny lists, `redirect: 'error'`, bounded responses, SSRF checks and response caps; shell/filesystem/terminal/desktop tools are **not** built in or enabled in app-runtime presets.

### P0 (done) — warm DSH plugin harness

- Implemented as `createPluginWorker({ plugins, timeoutMs?, signal? })` (sync; returns `{ tools(options?), invoke(tool, args, { signal?, timeoutMs? }), close() }`) in `src/runtime/plugin-worker.ts` + `plugin-worker-core.ts`: **one persistent `DeepSeekHarness` subprocess** (sdk-minimal profile, loopback scripted-model endpoint, same plugin profile patch as the runner) stays warm across scripted tool-call runs; `invoke` returns `{ tool, text }`; `tools()` items carry an optional owning `plugin` id.
- Measured on DSH 0.3.0-rc.4 / Node 24.24.0 with calculator `evaluate_expression`: first call **≈1.1–1.3 s** (harness start + plugin load), warm calls **≈37–43 ms**, vs `callPluginTool` **≈1.1–2.0 s** per call (suite run: baseline 1565 ms, cold 1344 ms, warm 43 ms, warm2 37 ms). Fallback: pre-warmed per-call DSH worker pool behind the same provider API; the router/provider contract does not change either way.
- Concurrency/safeguards: calls are serialized FIFO per harness; each invoke gets a fresh DSH session while plugin module state persists in the child; per-tenant pool max 16 (`TENANT_BUSY` over capacity); declared-tool/inventory/context-marker checks; args ≤64,000 bytes before harness start; DSH/Ajv schema validation; receipt only from the matching `call_0` `tool_result` (model text never returned); output ≤4 MiB (`INVALID_OUTPUT`); abort/timeout → `ABORTED` promptly (child teardown continues in background; next call waits and starts a fresh harness); crash → `RUNTIME_FAILED` once, then auto-restart; idempotent `close()` reaps the child; env scrubbed, private temp root, loopback model token auth, non-interactive sdk-minimal.
- DSH 0.3 quirk: large tool outputs trigger a `CONTEXT CHECKPOINT COMPACTION` auxiliary model request before the receipt; the worker answers it neutrally and accepts only the `call_0` `tool_result` as receipt (model-call bound 8 for calls). `callPluginTool`/`describePluginTools` behavior is unchanged (shared helpers refactored; call path also tolerates compaction). Plugin code stays in the DSH child subprocess, never in the host.
- Tests: `test/plugin-worker.test.mjs` (11 tests: warm latency, FIFO queue, declared-tool/schema/context-marker checks, arg/output bounds, abort/timeout recovery, crash recovery, idempotent close, worker abort).

### P1 — capability layer, native web + notify, official presets, tool-capable plugin adoption

P1 scope — implemented:
- **Capability subpath contracts/policy/runtime** in core `@yuhangwu97/dsh-app-sdk/capabilities` (`src/capabilities/{types,policy,registry,web-provider,dsh-plugin,cli,index,version}.ts`; exports 60 → 61; root 18): `createCapabilityRuntime({ providers?, web?, plugins?, policy?, policyFile?, app?, authorize? })` → `{ tools, providers, toolsFor, list, health, call, close }`; local `dsh.capabilities.json` policy (256 KiB, `version: 1`, `deny`, per-tenant and optional per-app `allow`/`deny`, 1,024-entry cap/4,096 table entries; missing = empty policy; invalid/symlink/oversized fail closed `INVALID_INPUT`; atomic `0600` writes); **native read-only tools enabled by default; every other tool (adopted plugin tools, presets) requires an explicit allowlist entry**; app allow list authoritative; global/app deny wins; tool names validated, duplicate/invalid names and unsupported schemas blocked (fail closed; no automatic alias mapping in P1); output bounded to 63,000 bytes with explicit truncation; args validated via compiled schema; optional host `authorize` hook; `enableCapabilityTool`/`disableCapabilityTool`/`isCapabilityAllowed`/`isCapabilityExposed`/`readCapabilityPolicy`/`writeCapabilityPolicy`/`parseCapabilityPolicy` exported.
- **Native `web` pack** (`src/connectors/web.ts`): `webSearch`, `webFetch`, `webTools`, `searchWeb`, `fetchWeb`; `nativeWebProvider` in `src/capabilities/web-provider.ts`.
- **Native `notify` pack** (`src/connectors/notify.ts`): `createNotifier`, `notifyChannel`, `notify`, `verifyNotifySignature`, `notificationId`, `notificationEvents`; channels `webhook` + `feishu`; no model tools.
- **Tool-capable DSH plugin adoption** via the warm worker: `dshPluginProvider({ plugins, timeoutMs?, maxTenants? })` with per-tenant warm worker pool (max 16; `TENANT_BUSY` over capacity); reuse existing `dsh-app plugins install`; only plugins exposing tools; tools `readOnly: false`; unsupported-schema tools blocked (`degraded`/`blocked-tools`); DSH absent → `unavailable` health code `DSH_UNAVAILABLE`; **colliding plugin tools get deterministic host aliases** (`<prefix>_<original>`, `_2` suffix; native web keeps names; descriptor `originalName`/`origin`; policy allowlist/CLI use the alias); invalid names still blocked.
- **`dsh-app capabilities` CLI** (`list|tools|call|enable|disable`, `--manifest` default `plugins.json`, `--config` default `dsh.capabilities.json`, call args ≤64,000 bytes, `--timeout`).
- **Tests**: `test/capabilities.test.mjs`, `test/capability-cli.test.mjs`, `test/capability-web.test.mjs`, `test/capability-notify.test.mjs`, `test/plugin-worker.test.mjs`; `check-layers` 200 files/917 imports/0 violations; alias mapping covered by runtime tests (origin/provider-id prefixes, numeric suffixes, policy allowlist uses alias, original name not callable).

P1 also implemented (previously listed as remaining):
- **Studio Capabilities/Notifications panel + API**: admin-only **Capabilities** page (English nav label, under 安全与合规 after 操作审计; providers/tools/policy state/channels/recent test sends + Send test notification); `GET /api/capabilities[?app=]`, `GET /api/capabilities/notifications`, `POST /api/capabilities/notifications/test` (admin session only; reviewer/auditor/member `403`, no/unknown token `401`, cross-origin `403`; POST needs `Origin` == Studio origin, `X-Console-Tenant` == session tenant, `Content-Type: application/json`, JSON object ≤4,096 bytes; env channels `NOTIFY_WEBHOOK_URL`/`NOTIFY_WEBHOOK_SECRET`, `FEISHU_WEBHOOK_URL`/`FEISHU_WEBHOOK_SECRET`; notification history persisted per tenant in the console CheckpointStore (`studio.capabilities.notifications.v1.<sha256([tenant])>`, newest-first, max 20, fixed fields only, in-memory fallback for unsaved entries/corrupt read; corrupt append fails closed) and best-effort `capabilityNotify` audit event in console `events` (visible in `GET /api/state` + Operations Audit under `发送通知测试`; no URLs/secrets/subjects/text/args/PII); history/audit write failures never fail the notification response; refused/no-op requests write neither; loopback blocked unless `allowPrivateNotify`; DSH absent → native `web` ready + `dsh-plugins` `unavailable` `DSH_UNAVAILABLE`; app scope API-only). Tests: `test/studio-capabilities.test.mjs` (10 tests), `test/studio-capabilities-persist.test.mjs` (persistence/audit, 6 tests).
- **Verified official presets catalog**: `examples/dsh-plugins.json` has 4 manifest-verified presets (`todo`, `time-context`, `tool-jobs`, `timeline`) with probes/markers; 11 docs-only install commands (`tool-web`, `web-fetch-http`, `tool-ask-user`, `plan-mode`, `tool-goal`, `tool-schedule`, `tool-skill`, `session-search`, `auto-review`, `token-meter`, `tool-present` — probe presents a host path, platform-dependent); excluded families fs/bash/pwsh/terminal/cordis/worktree/office-frame; catalog search lists 8 entries (calculator, clock, noatmark, decimal + 4 official presets); 6/8 verify pass (calculator, clock, todo, time-context, tool-jobs, timeline; noatmark/decimal known DSH 0.3 failures); `dsh-app plugins verify examples/dsh-plugins.json` passes; tests `test/official-presets.test.mjs`.
- **Docs/zh + architecture/README/site count updates**: `docs/capabilities.md` + `docs/capabilities.zh-CN.md`, site `capabilities` page, README/README.en/README.zh/llms/SKILL/architecture/studio-package/migration/agent-guide/plugin-catalog/dsh refreshed to 200 files / 917 imports / 61 exports (15 subpaths incl. `/capabilities`) / 461 tarball files / about 813 KiB (832 KB packed); `site/articles/five-layer-architecture(.md/.en).md` updated; this design/plan pair refreshed.

#### Native `web` pack (host-mode/enterprise-controlled fallback; read-only)

- Problem: the SDK has no host-owned web search/fetch for host-mode apps; official `dsh-tool-web`/`dsh-web-fetch-http` require the DSH runtime; keyless community demand (`dsh-free-search`, 2,385 stars).
- Implemented in `src/connectors/web.ts` + `src/capabilities/web-provider.ts`: `webSearch`, `webFetch` (host `BusinessTool`s), `webTools(options)`, `searchWeb`, `fetchWeb`; `nativeWebProvider(options)` exposes them as read-only capability tools (source `native`, `readOnly: true`).
  - Search providers: `duckduckgo` (keyless HTML, default), `brave`, `tavily`, `exa`, `serper`, `custom` (endpoint/method/query/count/result-field paths/map). Host-owned keys via `apiKey`/`apiKeyEnv` (e.g. `BRAVE_SEARCH_API_KEY`/`BRAVE_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`), never passed to the DSH child; extra host headers disallowed for sensitive names.
  - Fetch: host `allow`/`deny` (exact host; leading `.`/`*.` matches domain + subdomains; deny wins), SSRF private/link-local/metadata block (`allowPrivate` test-only opt-in), `redirect: 'error'`, default 20 s / max 60 s timeout, 4 MiB response cap (default = max), content-type allowlist (HTML/plain/Markdown/JSON/XML/CSV), HTML-to-text/Markdown, title/entities/links extraction, no cookies/credentials, fixed User-Agent; read-only, optional `authorize` hook.
  - Bounds/constants: `WEB_MAX_RESULTS=10`, `WEB_QUERY_MAX_CHARS=500`, `WEB_URL_MAX_CHARS=2048`, `WEB_DEFAULT_TIMEOUT_MS=20_000`, `WEB_DEFAULT_SEARCH_TIMEOUT_MS=15_000`, `WEB_DEFAULT_MAX_CHARS=20_000`, `WEB_MAX_CHARS_CAP=60_000`, `WEB_MAX_RESPONSE_BYTES=4 MiB`, `WEB_DEFAULT_SEARCH_BYTES=1 MiB`, `WEB_OUTPUT_MAX_BYTES=63_000`, `WEB_MAX_LINKS=10`.
  - Return bounded structured results (`title`, `url`, `snippet`) and `{ url, title, text, links }`; errors map to fixed codes (`ABORTED` for timeout/abort; `DENIED` for blocked URLs/authorization).
- Official presets remain preferred when the DSH runtime is present (`dsh-tool-web`, `dsh-web-fetch-http` in the catalog); the native pack is the host-mode/enterprise-controlled fallback.
- Tests (`test/capability-web.test.mjs`): DuckDuckGo HTML parse/`uddg` decode; custom/brave/tavily/serper/exa adapters; output bounds; HTML→text/Markdown; SSRF/private/credentials/non-http; allow/deny/allowPrivate; redirect/content-type/oversize; timeout/abort `ABORTED`; authorize-before-network; no key leakage.

#### Native `notify` pack (outbound notifications; no model tools)

- Problem: Studio has inbox/webhook receipts but no outbound notifications/IM channels.
- Implemented in `src/connectors/notify.ts`: `createNotifier({ channels, timeoutMs?, retries?, concurrency?, tenant?, allowHosts?, allowPrivate? })`, `notifyChannel(channelConfig, options?)`, one-shot `notify(event, options)`, `verifyNotifySignature`, `normalizeNotifyEvent`, `notificationId`, `notificationEvents`, `NOTIFY_EVENT_TYPES`, `NOTIFY_ENV_NAMES`; channels `webhook` (HMAC signature headers, stable event ID, unsigned mode without secret) + `feishu` (card/text payloads, optional custom-bot signature, links/notes).
  - Notifier bounds: timeout default 10 s (1–60,000), `retries` 0–3 default 0 (only network errors, timeouts, 429 and 5xx), `concurrency` 1–16 default 4, optional `tenant` (`DENIED` for another tenant), `allowHosts` exact outbound host allowlist (does not bypass private-address block), `allowPrivate` default false; multi-channel sends capture per-channel results/attempts and share one stable event ID.
  - Events from gateway/Studio (`NOTIFY_EVENT_TYPES`: `approval.pending`, `question.pending`, `run.completed`, `run.failed`, `capability.installed`, `system`): `subject` + `text` (≤4 KiB UTF-8); bounded/validated payload; retries with backoff and idempotent dedupe; no secrets/PII in logs; audit/metrics via host integration; optional approval links.
  - Studio admin **Capabilities** page/API is implemented (providers/tools/policy state, channel labels, store-backed per-tenant notification history with in-memory fallback, Send test notification, `capabilityNotify` audit with `发送通知测试` label in Operations Audit; endpoints `GET /api/capabilities`, `GET /api/capabilities/notifications`, `POST /api/capabilities/notifications/test`); there is no durable outbox in P1.
- Tests (`test/capability-notify.test.mjs`): signed webhook headers/verify + unsigned stable IDs; Feishu card/text + custom-bot signature; retries only safe statuses + timeout/abort `ABORTED`; multi-channel partial failures + shared event ID; SSRF/allowHosts/URL/config guards; bounded/validated/deterministic events.

#### Verified official presets catalog (first; implemented)

The official preset catalog is **`examples/dsh-plugins.json`** (all entries `@deepseek-ai/*` pinned at `0.3.0-rc.4`; four manifest-verified presets); catalog search lists 8 entries (calculator, clock, noatmark, decimal + 4 official presets) and `dsh-app plugins verify examples/dsh-plugins.json` passes for all four manifest presets. `tool-present` is docs-only because its probe presents a host path (`/usr/bin/env`) and is platform-dependent (it failed `TOOL_FAILED` on Ubuntu CI while passing on macOS).

Manifest-verified presets (with probes/context markers; `dsh-app plugins install <id>` or `@deepseek-ai/<pkg>@0.3.0-rc.4 --trust`):

| Preset id | Package | Tools | Probe / marker |
| --- | --- | --- | --- |
| `todo` | `@deepseek-ai/dsh-tool-todo` | `todo_write` | probe `todo_write` (1 pending); `allowParallelInProgress: false` |
| `time-context` | `@deepseek-ai/dsh-time-context` | (context only) | `contextIncludes: "Time sampled while preparing turn"`; `timeZone: UTC` |
| `tool-jobs` | `@deepseek-ai/dsh-tool-jobs` | `job_output`, `job_list`, `job_kill` | probe `job_list` → `(no background jobs)` |
| `timeline` | `@deepseek-ai/dsh-timeline` | `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply` | probe `timeline_pull`; `config.allowTodo: true` |

Docs-only official presets in P1 (install commands; not manifest entries until verified with plugin-kit/DSH matrix): `tool-web` (`@deepseek-ai/dsh-tool-web`), `web-fetch-http` (`@deepseek-ai/dsh-web-fetch-http`), `tool-ask-user` (`@deepseek-ai/dsh-tool-ask-user`), `plan-mode` (`@deepseek-ai/dsh-plan-mode`), `tool-goal` (`@deepseek-ai/dsh-tool-goal`), `tool-schedule` (`@deepseek-ai/dsh-tool-schedule`), `tool-skill` (`@deepseek-ai/dsh-tool-skill`), `session-search` (`@deepseek-ai/dsh-experimental-session-search`), `auto-review` (`@deepseek-ai/dsh-experimental-auto-review`), `token-meter` (`@deepseek-ai/dsh-token-meter`) and `tool-present` (`@deepseek-ai/dsh-tool-present`; probe presents a host path — platform-dependent; install and verify on your platform).

- **Exclude from app-runtime presets:** `dsh-tool-fs`, `dsh-tool-fs-search`, `dsh-tool-bash`, `dsh-tool-pwsh`, `dsh-pwsh-sandbox`, `dsh-tool-terminal`, `cordis*`, `worktree*` and `office-frame*` packages. The SDK's DSH child deliberately disables OS tools; host-owned tools and explicit DSH web/desktop setups remain the path.
- Official web presets (`tool-web`, `web-fetch-http`) are preferred when the DSH runtime is present; the native read-only `web` pack is the host-mode/enterprise-controlled fallback.
- Presets are catalog/presets/docs entries, enabled by explicit tenant/app allowlist and pin; they use the same `dshPluginProvider`/warm-worker adoption path (tools `readOnly: false`, allowlisted). The `timeline` preset's `config.allowTodo: true` keeps it composable with `todo`. Skill packs use the existing skill loader/`dsh-app add skill`/`.dsh/skills`; do not bundle third-party skills.
- Official connector bundles (Feishu/WeCom/DingTalk/Tencent Meeting/Notion/Tencent Docs/Linear) are listed in `examples/dsh-connectors.json` (7 DSH 0.3.0-rc.4 bundles; `dsh-app connectors list [term] [--json]`; install at the DSH profile level with `dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4`; not app-runtime presets; host-owned OAuth/permissions; no `dsh-app connectors install` wrapper — remaining optional).

#### Tool-capable DSH plugin adoption (reuse existing install path)

- Reuse `dsh-app plugins install <package[@version]|github:owner/repo[/dir][#sha]|id>` (`--dry-run`, `--trust`, `--options`, `--config`, exact pins in `plugins.json` + `.dsh-plugins`); install scripts stay off.
- Only plugins exposing tools are adopted (`dshPluginProvider({ plugins, timeoutMs?, maxTenants? })`; tools mapped to SDK `BusinessTool`s); UI/skill/context/session/service plugins are catalog/presets/docs only and are **not** adopted as model tools. Skills go through the existing skill loader.
- Default no plugin tool enabled until per-tenant/app allowlist; P1 adopted plugin tools are allowlisted read/allowlisted tools (`readOnly: false`); **write-tool approval for plugin tools is P2**; native web is read-only; notify exposes no model tools.
- Plugin code runs inside the DSH runtime subprocess (warm worker), never in the host; the first declaration keeps its name and native `web` tools keep theirs; **colliding DSH plugin tools get deterministic host aliases** from origin/provider id + original name (`<prefix>_<original>`, `_2` suffix; `originalName`/`origin` on descriptors; policy allowlist/CLI `call` use the alias; `provider.invoke` gets the original name; original colliding name not separately callable); invalid names and unsupported input schemas are still blocked/unexposed; unsupported input schemas are blocked on the provider (`degraded`, `blocked-tools`); DSH absent → provider `unavailable` (`DSH_UNAVAILABLE`).
- Per-tenant warm worker pool (max 16; over capacity `TENANT_BUSY`); probe worker for `describe()`; manifest default `plugins.json`; CLI `capabilities list|tools|call` loads the manifest.
- Flow (implemented CLI):

```sh
npx --no-install dsh-app plugins install <tool-capable-plugin>@<exact-version> --dry-run
npx --no-install dsh-app plugins install <tool-capable-plugin>@<exact-version> --trust
npx --no-install dsh-app capabilities enable <tool1> <tool2> --tenant shop --app returns
npx --no-install dsh-app capabilities call <tool> '{"key":"value"}' --tenant shop --user lin --app returns
```

### P2 — write approval, enterprise policy store/quotas/audit, connectors catalog, HA (implemented)

- **Write-tool approval (implemented):** policy root `approval` (global canonical/alias names; native read-only tools blocked; missing reviewer blocked) + runtime `approval.reviewer`/`reconcile`/`summary`; `requiresApproval: true` write tools; `createApp` approval flow (suspend/approve/reject/reconcile); reviewer must be a different user. Limits: global classification, no built-in idempotency key/transaction for plugin writes, default `reconcile` null, CLI `call` has no approval path.
- **Enterprise policy store/PostgreSQL/quotas/audit (implemented):** `policyStore` (file/memory/PostgreSQL CAS; `postgresHaPool`/Patroni; refresh TTL; fail-closed), per-tenant quotas (per-node in-memory, `maxTenants` eviction), best-effort audit events/sinks (`capability.invoke|deny|error|quota`), Studio persistent history + `capabilityNotify` audit, HA notes. Remaining: plugin install registry/rollback, optional sibling split. Studio policy editor + capability audit view implemented.
- **Official connectors catalog/CLI (implemented):** `examples/dsh-connectors.json` (7 DSH 0.3.0-rc.4 bundles), `dsh-app connectors list [term] [--json]`, fixed `dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4` install command; not app-runtime presets; host-owned OAuth/permissions; no `dsh-app connectors install` wrapper (remaining optional).
- **P3 MCP presets catalog (implemented docs-only):** `examples/mcp-presets.json` (20 unverified presets; review before install; no automatic install/adoption); install/review remains per-preset work.

### P3 — reviewed MCP presets, optional memory only if proven

- **Reviewed MCP presets only:** vision (`modlens`, `dsh-vision-router`, `dsh-vision-toolkit`), browser automation (`browser-skill`), desktop/computer use (official `dsh-cua-mcp` / MCP), image generation, diagram/design/UI, TUI/mobile and provider presets (WorkBuddy/model routing). Do not reimplement these natively; provide pinned MCP/profile presets, trust guidance and `dsh-app add mcp` examples; provider presets only with host-owned, auditable adapters.
- **Optional memory tools only if an official DSH gap is proven:** no native `remember`/`recall`/`forget` in P1/P2; if an official gap is demonstrated, design approval/ACL/citation/revision checks on the existing memory/knowledge seams first.

## 4. What not to build

- DSH UI shell, themes, skins, pets, fun plugins or DSH UI/desktop/TUI surfaces — out of scope; the SDK's UI is Studio/enterprise-web, DSH UI is the harness surface.
- Native `planning` or `memory` packs — planning/goals/todo reuse existing durable/approval/knowledge/memory + official presets; memory tools only P3 if an official gap is proven.
- Adopting UI/skill/context/session/service DSH plugins as model tools — catalog/presets/docs only; only tool-capable plugins are adopted.
- Shell/filesystem/PowerShell/terminal/cordis/worktree tools as app-runtime built-ins or presets — the SDK deliberately disables OS tools in the DSH child; host-owned tools and explicit DSH presets are the supported path.
- Third-party account proxies (WorkBuddy/Claude Code/Codex subscriptions), desktop automation and OS-level computer use as core — document as MCP/plugin presets only.
- A general community plugin marketplace/skill store — DSH/DSH Works already provide discovery; the SDK keeps a curated, verified catalog and plugin-kit verification.
- Third-party code vendored into the SDK tarball — no; reference pinned npm/GitHub packages in the catalog, verified by plugin-kit; vendor only small MIT pieces when required (as enterprise-web already does, with notices).
- A fifth npm package / separate capability service in P1 — no; use the core `./capabilities` subpath + CLI.

## 5. Sequencing and packaging

| Phase | Scope | Why | Estimate |
| --- | --- | --- | --- |
| P0 (done) | Warm DSH plugin harness (persistent subprocess across scripted tool-call runs; ~1.1–1.3 s saved vs per-call) + pre-warmed per-call pool fallback | Proves the worker mechanism behind a stable provider API before building adoption | Spike report |
| P1 (complete) | `./capabilities` contracts/registry/router + native `web` + native `notify` (webhook/Feishu) + tool-capable plugin adoption via warm worker + deterministic host alias mapping for colliding plugin tools + `dsh-app capabilities` CLI + Studio Capabilities/Notifications panel/API (persistent per-tenant history + `capabilityNotify` audit, best effort) + verified official presets catalog (4 manifest-verified + 11 docs-only) + tests/docs/zh/counts/site | Official presets first; native only the proven web fallback + outbound notify; thin tool-capable adoption; local JSON control plane keeps P1 shippable | 3–4 days |
| P2 (implemented + remaining) | Implemented: write-tool approval; enterprise policy store/Postgres/quota/audit; HA notes; Studio history/audit; connectors catalog/CLI; P3 MCP presets catalog. Remaining: memory P3, P3 install/review, plugin install registry/rollback, optional sibling package | Enterprise deployment needs shared control plane, write approval and HA | 2–3 days |
| P3 | Reviewed MCP presets (vision/browser/computer-use/artifacts/providers/TUI/mobile) only; optional memory tools only if official gap proven | Keep the SDK out of native OS/vision/memory implementation; document/preset only | per-preset 0.25–0.5 day |

Packaging:
- **Chosen (P1, implemented):** core public subpath `@yuhangwu97/dsh-app-sdk/capabilities` (exports **60 → 61**, root stays **18**; new `src/capabilities` layer in the 5-layer guard — 200 files/917 imports/0 violations) + `dsh-app capabilities` CLI in core + warm plugin harness (`src/runtime/plugin-worker.ts`/`plugin-worker-core.ts`) at the DSH adapter boundary. No new root runtime export.
- **Rejected for P1:** sibling `@yuhangwu97/dsh-app-capabilities`/packs package or separate capability service (Studio/plugin-kit/client first npm publication is still pending; release friction). Revisit only if the layer outgrows the core subpath later. P1 implementation: `src/capabilities/{index,types,policy,registry,web-provider,dsh-plugin,cli,version}.ts`, `src/connectors/{web,notify}.ts`, `src/runtime/{plugin-worker,plugin-worker-core}.ts` (see [enterprise capability layer design](enterprise-capability-design.md) §11).
- Official DSH presets: `examples/dsh-plugins.json` (4 manifest-verified + 11 docs-only install commands; implemented) + `docs/capabilities.md`/`capabilities.zh-CN.md` and `docs/plugin-catalog.md`; no new runtime exports.

Programmatic API (implemented):

```ts
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { createCapabilityRuntime, nativeWebProvider, dshPluginProvider, webTools, notifyChannel } from '@yuhangwu97/dsh-app-sdk/capabilities'

const runtime = await createCapabilityRuntime({
  web: { search: { provider: 'duckduckgo' }, fetch: { allow: ['docs.example.org'] } }, // native read-only web pack
  plugins: './plugins.json',          // installed DSH plugins; false/omitted disables plugin adoption
  policyFile: './dsh.capabilities.json', // missing = empty policy; native read-only default, all other tools allowlisted
  // optional: authorize: (principal, tool, args) => boolean, providers: [...]
})
const agent = createAgent({ model: 'deepseek', tools: [...runtime.tools] }) // or runtime.toolsFor({ tenant, app })
// nativeWebProvider / dshPluginProvider / webTools / notifyChannel / createNotifier are also exported
```

Official preset flow (DSH runtime; official presets first; `examples/dsh-plugins.json` has 4 manifest-verified presets; other 11 are docs-only install commands):

```sh
npx --no-install dsh-app plugins install todo time-context tool-web web-fetch-http plan-mode tool-goal tool-ask-user
npx --no-install dsh-app capabilities enable web_search web_fetch --tenant shop --app returns
```

Each official preset stays pinned to DSH 0.3.0-rc.4, verified with `dsh-plugin test` and the DSH matrix; app-runtime presets exclude shell/filesystem/PowerShell/terminal/cordis/worktree/office-frame families.

## 6. Decisions

**Decided (A+ scope):**
1. Identity: enterprise agent application SDK + thin DSH capability consumption/governance layer; not another DSH, not a plugin marketplace/runtime replacement.
2. Native packs: only `web` + `notify`; no native `planning`/`memory` packs; planning/memory reuse existing durable/approval/knowledge/memory and official presets; memory tools only later if an official gap is proven.
3. Official presets first: verified official DSH 0.3 catalog (14 presets; §3); fs/bash/pwsh/terminal/cordis/worktree excluded from app-runtime presets; official web presets preferred when DSH runtime is present; native web pack is the host-mode/enterprise-controlled fallback.
4. Plugin adoption: tool-capable DSH plugins only; reuse `dsh-app plugins install`; default plugin tools disabled until per-tenant/app allowlist; plugin code runs in the DSH worker subprocess (`dshPluginProvider`/`createPluginWorker`); collisions use deterministic host aliases (native web keeps names; `<prefix>_<original>`, `_2` suffix; policy allowlist/CLI use the alias; invalid names/unsupported schemas still blocked).
5. Write-tool approval (P2 implemented): policy root `approval` (global classification) + runtime `approval.reviewer`/`reconcile`/`summary`; `requiresApproval: true` write tools; `createApp` approval flow; native web read-only; notify no model tools; limits: global classification, no built-in idempotency key/transaction, default reconcile null, CLI `call` no approval path.
6. Packaging: core subpath `./capabilities` (exports 60 → 61; root 18; new `src/capabilities` layer) + `dsh-app capabilities` CLI (`list|tools|call|enable|disable`); warm plugin harness (`createPluginWorker`) in core at the DSH adapter boundary; no fifth npm package in P1.
7. Control plane: local `dsh.capabilities.json` + plugin/preset pins default; enterprise policy store/PostgreSQL/quota/audit events implemented (per-node quotas, fail-closed, HA notes); remaining: global shared quota limiter, plugin install registry/rollback.
8. DSH absent: native web/notify + host apps ready; DSH preset/plugin capabilities unavailable/omitted with health status; no silent authorization bypass.
9. Errors: P1 reuses existing `DshError` codes (`DENIED`, `NOT_CONFIGURED`, `INVALID_INPUT`/`INVALID_OUTPUT`, `TOOL_FAILED`, `ABORTED`, `TENANT_BUSY`, `RUNTIME_FAILED`); no 27th `CAPABILITY_UNAVAILABLE` code in P1.
10. Worker: `createPluginWorker` warm DSH plugin harness (persistent subprocess across calls; first call ≈1.1–1.3 s, warm calls ≈37–43 ms vs `callPluginTool` ≈1.1–2.0 s; suite: baseline 1565 ms, cold 1344 ms, warm 43 ms, warm2 37 ms) preferred; pre-warmed per-call pool fallback behind the same provider API; FIFO per harness; per-tenant pool max 16.

**Remaining:**
1. Memory tools: build model-facing `remember`/`recall`/`forget` only if an official DSH gap is proven (P3 optional; scope/risks in [Capabilities: Decisions](capabilities.md#decisions-and-remaining-work)).
2. P3 reviewed MCP presets install/review (the metadata snapshot and docs-only list exist; no automatic install or tool adoption).
3. Plugin install registry/rollback deferred to P3 (minimal next step: install-record CAS in existing policy/checkpoint store + `plugins rollback`; no remote registry/automatic upgrades now).
4. Optional future split of the capability layer into a sibling package only if it outgrows the core subpath.

**Decided in this batch:**
- Keep 26 `DshError` codes; no 27th `CAPABILITY_UNAVAILABLE` (states map to existing codes + health; `DSH_UNAVAILABLE` is a health-detail code).
- Memory tools remain P3 optional; the official DSH 0.3.0-rc.4 gap is proven (session persistence/search/skills/metadata/token-meter, but no model-facing curated `remember`/`recall`/`forget`; no `@deepseek-ai/dsh-memory`).
- Plugin install registry/rollback deferred to P3; `plugins.json` pins + `.dsh-plugins/` store remain the source of truth; minimal next step is an install-record with CAS + explicit `plugins rollback <id>`.
- Optional sibling package split deferred to P3/P4; the layer is self-contained for future extraction.
- Official preset promotion investigated: no docs-only candidate qualifies for manifest promotion; manifest stays 4 manifest-verified + 11 docs-only.
