# Capability packs: mainstream DSH plugins, gap analysis, and a build-in plan

Status: **proposal for review — not implemented.** Snapshot date: 2026-12-23.

Sources: the official DSH 0.3.0-rc.4 packages (`@deepseek-ai/dsh`, `@deepseek-ai/dsh-official-bundles`), the DSH Works open registry (`https://dsh.works/awesome-dsh-plugins/market/index.json`, 17,784 npm-market entries; 49,776 filtered entries across 17 functional areas), this repository's catalog, and the plugin-kit demo reports. Star counts are the registry's `sortKeys.stars` (GitHub stars, attention signal only, not quality). DSH has no first-party marketplace yet; discovery is community-driven and noisy (the registry reports filtering 49,064 topic repositories down to 49,776 kept/filtered entries, rejecting 7,559). Treat all community plugin claims as unverified until checked with `dsh-plugin test` and the DSH matrix.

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

## 2. What dsh-app-sdk already covers

| Capability | Current SDK | Gap vs. ecosystem |
| --- | --- | --- |
| Agent/app runtime, tools, approvals, durable workflows | `createAgent`, `createApp`, `workflow({durable})`, `tool({approval})`, `DshError`, testing toolkit | — |
| HTTP/SSE gateway, tenant isolation, mailbox/inbox, audit, quota | `createApp` gateway, `createTenantGateway`, Studio inbox/approval, budget/ledger | — |
| Knowledge/RAG, documents, ingestion, citations | `askKnowledge`, knowledge adapters (memory/Postgres/RAG), evidence checks | — |
| Conversation memory | `createMemory`, context history, retention | No model-facing `remember`/`recall` tools |
| MCP servers/resources, reviewed plugins, skills | `dsh.extensions.json`, `dsh-app add mcp|skill|plugin`, `loadExtensions`, `loadSkill` | No curated skill packs / registry install loop |
| DSH plugin presets | `examples/dsh-plugins.json`: `todo`, `time-context`; plugin catalog + `dsh-app plugins install` + plugin-kit verification | Only 2 official presets; no web/planning/goal/session presets |
| Studio console/workbench/verification | `dsh-app console`, `init enterprise`, `verify`, budget/ledger, model gateway | No Context/Usage inspector; no outbound notifications/IM |
| Web search/fetch | — | Missing (official `dsh-tool-web`; community `dsh-free-search`, `modsearch`) |
| Plan/goal lifecycle | Approvals/durable exist; no `update_plan`/`set_goal` tools, no plan artifact/review UI | Missing (official plan-mode/tool-goal; community planning-with-files/plannotator) |
| Context/usage view | Usage/ledger exist; no context composition view | Missing (community dsh-context/whale-widget/tokenledger) |
| Notifications/channels | Studio inbox + webhook receipts; no outbound notify/IM channel | Missing (official Feishu/WeCom/DingTalk/Notion/Linear/Tencent connectors; community dsh-im) |
| Vision/browser/computer use, TUI/mobile, artifacts/genui | MCP/plugin extension and browser/Go/Python clients only | Not native; should stay MCP/plugin presets, not core |
| Providers | DeepSeek/OpenAI-compatible/host models in model gateway | No provider presets (WorkBuddy/OpenRouter/image gen) |

## 3. Recommended plan: Capability Packs

Build a **first-party capability layer** ("packs") on top of the existing seams, exposed as a new public subpath (`@yuhangwu97/dsh-app-sdk/capabilities`; keep the root at 18 runtime exports; add one exports entry, 60 -> 61; keep the 5-layer guard by putting implementation in `src/connectors/`, `src/knowledge/`, `src/orchestration/` and `src/runtime/` as appropriate; update architecture counts and site docs).

Principles:
1. Host-owned, authorized, auditable: every pack is a set of `BusinessTool`s or Studio panels using the existing `authorize`/`checkAccess`/approval/audit/tenant/citation rules; credentials stay in the host; errors map to `DshError` codes; no secret/prompt/PII leakage.
2. Zero DSH dependency for host-mode packs: they work with host models and do not require the optional DSH runtime. DSH-runtime-specific features are exposed as verified, pinned official presets instead.
3. Offline-testable: cassette/offline fixtures for every pack; no real keys in tests; legal/license checks for any vendored or wrapped upstream code.
4. Not a bundle of third-party code: do not vendor community plugins into the SDK tarball. Bundle **capabilities**; reference community plugins in the catalog/presets, verified with plugin-kit.
5. Trust boundary: network tools use host allow/deny lists, `redirect: 'error'`, bounded responses, SSRF checks, response caps; shell/filesystem/desktop tools are **not** built in (SDK's DSH child deliberately disables OS tools; host-owned tools only).

### P1 — Web pack (`webSearch`, `webFetch`) — highest priority

- Problem: no web search/fetch in SDK; official `dsh-tool-web` needs the DSH runtime; community `dsh-free-search` (2,385 stars) is keyless DuckDuckGo, `dsh-tool-web`/`web-fetch-http` are official.
- Build: `src/connectors/web.ts` exporting `webSearch`, `webFetch` (host `BusinessTool`s) and a `webTools(options)` helper:
  - Search providers: `duckduckgo` (keyless HTML), `brave`, `tavily`, `exa`, `serper`, custom `{ endpoint, apiKey }` OpenAI-compatible/search API; provider adapters small and configurable; host-owned keys in env or `createApp` context, never passed to DSH child.
  - Fetch: URL allow/deny (`allow`/`deny` host list), HTTPS/loopback policy matching existing connectors, `redirect: 'error'`, private/link-local/metadata IP blocking (SSRF), 30s timeout, 4 MiB cap, content-type allowlist, HTML-to-text, title/links extraction, citations; no cookies/credentials; optional `fetch` approval? (read-only, no side effect; audit anyway).
  - Web search returns bounded structured results (`title`, `url`, `snippet`); web fetch returns `{ url, title, text, links }` bounded; optional cache per run.
  - Presets: official `dsh-tool-web`/`dsh-web-fetch-http` (DSH runtime) in the official preset catalog; `dsh-free-search`/`modsearch` remain catalog entries.
  - Tests: loopback mock search/fetch server; SSRF/redirect/oversize/content-type/timeouts; no key leakage; cassette/offline; multi-tenant scoping; docs/zh.
- Effort: ~1–1.5 days with tests/docs.

### P2 — Planning & Goals pack (`planningTools`)

- Problem: official `dsh-plan-mode`, `dsh-tool-goal`, `dsh-goal`, `dsh-tool-todo` and community `dsh-planning-with-files` (28,728 stars), `@plannotator/dsh` (17,713), `dsh-timeline`; SDK has durable/approval/checkpoint but no plan/goal artifact or human plan review.
- Build: `src/orchestration/planning.ts` on top of `CheckpointStore`, `workflow({durable})`, `approvalCheckpoint`/tool approval:
  - Tools: `update_plan` (bounded steps: pending/in_progress/done + notes), `read_plan`, `set_goal`/`get_goal`/`complete_goal` (host-owned goal record keyed by tenant/user/run, bounded, CAS).
  - Plan artifact persisted in the checkpoint store (`plan.v1.*`, per-member namespace, CAS/expiry); a plan approval gate: `require_plan_approval` with reviewer (`approve/reject/reconcile`) and user-reviewed exit — map to existing review/approval flow, no new durable engine.
  - Studio: plan review panel in the approval inbox (plan diff, approve/reject, audit trail); session/plan timeline export.
  - Official presets: `dsh-tool-todo` (already), `dsh-tool-goal`/`dsh-plan-mode` as verified official presets for DSH runtime (verify with plugin-kit/DSH 0.3).
  - Tests: durable plan/gate resume, CAS, multi-tenant, approval order (authorize before predicate), reviewer separation, offline fixtures.
- Effort: ~1–1.5 days.

### P3 — Context & Usage inspector (Studio)

- Problem: community `dsh-context` (5,717 stars), `dsh-whale-widget` (7,715), `dsh-plugin-cost-meter` (3,616), `dsh-tokenledger` (1,771); SDK tracks usage/modelCalls/ledger but no context composition view.
- Build: Studio "Context" tab, no new model tools: `/api/usage` or extend Studio run/ledger endpoints with per-run context composition (system/persona, skills, tool schema names, knowledge evidence refs, history turns, tool results), token usage and cost; data from existing run receipts/usage/ledger/audit, bounded and tenant-scoped; optional DSH `dsh-token-meter` preset parity.
- Tests: usage accounting, tenant isolation, no leaked prompts/private text (counts/sizes only), UI check.
- Effort: ~0.5–1 day.

### P4 — Memory pack (`memoryTools`)

- Problem: community `memos-local-plugin` (12,686), `dsh-context`, `memsearch-dsh` (3,100), `dsh-deja` (1,971), `dsh-mnemon` (1,307); SDK has memory/knowledge but no model-facing remember/recall tools or tiers.
- Build: `src/knowledge/memory-tools.ts` on top of knowledge/memory adapters:
  - Tools: `remember` (write, requires approval or host authorize; namespace + readers/ACL + source ref), `recall`/`search_memory` (tenant/reader-filtered, bounded, citations), `forget` (approval + audit).
  - Three tiers: run memory (existing conversation memory), searchable docs (knowledge store), supervised memory (approved writes). Optional JSON/Markdown export/import.
  - Keep knowledge evidence/revision checks; no automatic writes without approval.
- Tests: ACL/tenant isolation, approval for writes/forget, citations/revisions, conflict/duplicate handling, offline.
- Effort: ~1–1.5 days.

### P5 — Notify & Feishu pack, plus official connector bridge

- Problem: official connectors `dsh-feishu`, `dsh-wecom`, `dsh-dingtalk`, `dsh-tencent-meeting`, `dsh-notion`, `dsh-tencent-docs`, `dsh-linear`; community `dsh-im` (4,180), `dsh-pocket`, `dsh-notify-me`, `dsh-deepcanary`; SDK has Studio inbox/webhook receipts but no outbound notifications or IM channels.
- Build:
  - `src/connectors/notify.ts`: host-owned notification channel adapter — generic webhook (HMAC-signed), Feishu bot (tenant webhook + signed secret; optional), WeCom/DingTalk outgoing webhook; events from gateway/Studio: approval pending, user question, run failed/completed; bounded payload, retry with backoff (idempotent dedupe), no secrets/PII in logs; Studio notification center + links back to inbox; optional approval links.
  - Official connector bridge: document/install helper for DSH connector bundles (`dsh-app plugins install`? connectors are DSH bundles; add verified presets / `dsh-app connectors` helper or docs) — run only in DSH runtime, host-owned credentials/OAuth; SDK-native connectors stay read-only OpenAPI/Gitea/Feishu docs/Postgres.
  - Tests: webhook signing/verification/dedupe/retry, Feishu payload shape via loopback, no secret leakage, offline.
- Effort: ~1.5 days.

### P6 — Official DSH preset catalogue + verified skills/packs

- Add a verified official preset catalog (new `examples/dsh-official-plugins.json` or extend `examples/dsh-plugins.json`) with safe, DSH 0.3-checked presets:
  - `dsh-tool-web`, `dsh-web-fetch-http`, `dsh-tool-ask-user`, `dsh-plan-mode`, `dsh-tool-goal`, `dsh-tool-schedule`, `dsh-tool-jobs`, `dsh-timeline`, `dsh-tool-skill`, `dsh-experimental-session-search`, `dsh-experimental-auto-review`, `dsh-token-meter`, `dsh-tool-present`.
  - Do **not** include shell/filesystem/PowerShell/terminal/cordis/worktree tools in app-runtime presets: DSH child for app hosts deliberately disables built-in OS tools; host-owned tools are the app path. Document that DSH web/desktop users can enable those separately.
  - Add `dsh-app plugins install` docs/examples; verifies with plugin-kit (manifest/probe) and DSH 0.3 matrix.
  - Skills: curated skill packs (`office`, `planning`, `design`) installed via `dsh-app add skill` / `.dsh/skills`; skill registry search (DSH Works) already via `plugins search --dshworks`; do not bundle third-party skills.
- Effort: ~0.5–1 day.

### P7 — MCP presets for vision, browser, computer use, artifacts, providers (later)

- Vision (`modlens`, `dsh-vision-router`, `dsh-vision-toolkit`), browser automation (`browser-skill`), desktop/computer use (`dsh-windows-mcp`, `dsh-computer-use-win`, official `dsh-cua-mcp`), image generation (`dsh-image-gen`), diagram/design/UI (`drawio`, `dsh-genui`, `archify`, `dsh-guizang-design`), TUI/mobile (`dsh-tui`, `dsh-mobile`, `dsh-pocket`, `dsh-zen-remote`), provider presets (`WorkBuddy`, model routing).
- Do **not** reimplement these natively. Provide (a) reviewed MCP/profile presets in the catalog with pinned versions and `dsh-app add mcp` examples, (b) optional trust guidance, (c) for artifacts/UI, SDK gateway artifact events + Studio viewer later if needed, (d) provider presets in model gateway (e.g. OpenRouter, local OpenAI-compatible, WorkBuddy) only when a host-owned, auditable adapter exists.
- Effort: per-preset ~0.25–0.5 day; vision/browser/computer use are best kept as documented presets and an MCP bridge, not core code.

## 4. What not to build

- DSH UI shell, themes, skins, pets, fun plugins — out of scope; the SDK's UI is Studio/enterprise-web, DSH UI is the harness surface.
- Shell/filesystem/PowerShell/terminal/cordis/worktree tools as app-runtime built-ins — the SDK deliberately disables OS tools in the DSH child; host-owned tools and explicit DSH presets are the supported path.
- Third-party account proxies (WorkBuddy/Claude Code/Codex subscriptions), desktop automation and OS-level computer use as core — document as MCP/plugin presets only.
- A general community plugin marketplace/skill store — DSH already has plugin markets and DSH Works; the SDK should keep a curated, verified catalog and plugin-kit verification instead.
- Third-party code vendored into the SDK tarball — no; reference pinned npm/GitHub packages in the catalog, verified by plugin-kit; vendor only small MIT pieces when required (as enterprise-web already does, with notices).

## 5. Sequencing and packaging proposal

| Phase | Pack | Why first | Estimate |
| --- | --- | --- | --- |
| 1 | Web pack (`webSearch`, `webFetch`) | Missing capability, official + keyless community plugin demand, fits host security/KB citations; unlocks zero-key web agents | 1–1.5 days |
| 1 | Planning & Goals pack (`planningTools`) | SDK differentiator (durable + approvals) meets official plan/goal + community planning demand; plan review in Studio | 1–1.5 days |
| 1 | Context & Usage inspector (Studio) | Existing usage/ledger data; closes top community `dsh-context`/`whale-widget` gap cheaply | 0.5–1 day |
| 2 | Memory pack (`memoryTools`) | Knowledge/memory seams exist; community memory is large; writes need approval/ACL | 1–1.5 days |
| 2 | Notify & Feishu pack + official connector bridge | Studio inbox exists; official connectors + IM channels are high interest; start with Feishu + generic webhook | 1.5 days |
| 2 | Official DSH presets + skill packs | Cheap, verified presets extend the existing catalog; official connectors bridged only | 0.5–1 day |
| 3 | MCP presets: vision/browser/computer use/artifacts/providers | Keep as reviewed presets/adapters; do not build natively | per-preset 0.25–0.5 day |

Packaging options:
- **Recommended first:** new public subpath `@yuhangwu97/dsh-app-sdk/capabilities` (exports 60 -> 61, root stays 18; layers unchanged; one entry in package.json; tools exported as `webSearch`, `webFetch`, `webTools`, `planningTools`, `memoryTools`, `notifyChannel`).
- Later if packs grow: split into `@yuhangwu97/dsh-app-packs` (sibling package pattern like Studio/plugin-kit); do not do it in the first cut.
- Official DSH presets: `examples/dsh-official-plugins.json` (or extend `examples/dsh-plugins.json`) + docs; no new runtime exports.

Illustrative API (not implemented):

```ts
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { webTools, planningTools, memoryTools } from '@yuhangwu97/dsh-app-sdk/capabilities'

const agent = createAgent({
  model: 'deepseek',
  tools: [
    ...webTools({ search: { provider: 'duckduckgo' }, fetch: { allow: ['docs.example.org'] } }),
    ...planningTools({ store, requirePlanApproval: true }),
    ...memoryTools({ knowledge }),
  ],
})
```

Official preset flow (DSH runtime):

```sh
npx --no-install dsh-app plugins install todo time-context plan-mode tool-goal tool-web
```

Each official preset stays pinned to DSH 0.3.0-rc.4, verified with `dsh-plugin test` and the DSH matrix; app-runtime presets exclude shell/filesystem/PowerShell/terminal tools.

## 6. Open decisions for the user

1. Confirm priority order: Web -> Planning/Goals -> Context/Usage -> Memory -> Notify/Feishu -> official presets -> MCP presets (vision/browser/artifacts).
2. Packaging: new `./capabilities` subpath in core (recommended first) vs separate `@yuhangwu97/dsh-app-packs` package later.
3. Official connectors: install/verify docs + preset catalog only (recommended), vs an SDK helper that wraps DSH connector bundles.
4. Web search providers: start with keyless DuckDuckGo + configurable search API (Brave/Tavily/Exa/Serper) — confirm the default and whether any provider key is expected in the first cut.
5. Notify: Feishu bot webhook + generic signed webhook first; WeCom/DingTalk/Notion/Linear/Tencent connectors via official DSH bundles later.
6. Vision/browser/computer use/artifacts/TUI/mobile: keep as reviewed MCP/plugin presets and docs only (no native implementation); confirm.
