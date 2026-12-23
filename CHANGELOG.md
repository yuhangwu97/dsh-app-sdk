# Changelog

All notable changes to **DSH App SDK** (`@yuhangwu97/dsh-app-sdk`) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to Semantic Versioning starting with [`v0.1.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0).

## [Unreleased]

### Added

- **Cassette recording from real models:** `cassetteModel`/`recordModel` `upstream` now accepts `'deepseek'`, `'deepseek-<name>'` (DeepSeek shorthand, reads `DEEPSEEK_API_KEY`) and a non-host provider `Model` — DeepSeek `{ apiKey, name?, protocol?: 'deepseek' }` or OpenAI-compatible `{ protocol: 'openai', baseURL, name, apiKey?, contextWindow?, maxTokens? }` — in addition to `HostModel`/`HostStep`; `CassetteUpstream` is exported as a type from `@yuhangwu97/dsh-app-sdk/testing`. Record once with a real model, then replay offline and keyless with `replayModel(file)` or default `cassetteModel(file)`. Only model outputs are stored (`{ text }`, `{ tool, args }`, optional `usage`; never prompts, tool results, keys or environment values); cassettes are host models, so host-mode agents only (no DSH plugins; `createAgent` rejects host models with plugins as `INVALID_INPUT`). Errors: invalid/scripted/unknown upstream `INVALID_INPUT`; missing DeepSeek key `NOT_CONFIGURED` when constructing for `record`/`auto` (never on replay); abort `ABORTED`; provider/network failure `MODEL_UNAVAILABLE` with a fixed message; malformed or oversized (>4 MiB) provider response `INVALID_OUTPUT`. Recording maps Anthropic (`input_tokens`/`output_tokens`/cache reads and writes) and OpenAI (`prompt_tokens`/`completion_tokens`/`total_tokens`/`cached_tokens`) usage into the cassette's four counters. Tests in `test/cassette-real-upstream.test.mjs`; documented in `docs/testing.md`.
- **Hot reload in `dsh-app dev`:** with a local entry module (`dsh-app dev ./debug.mjs`), the CLI watches the module (directory watch filtered by basename, so rename-on-save editors work; 100 ms debounce) and re-imports it with a cache-busting query, swapping its default-export target in place without restarting the inspector — `origin`, port and page token stay the same. Reload notices and warnings go to stderr (`[dsh-app dev] reloaded <file>`, `[dsh-app dev] reload failed; keeping previous target (<code>)`, watcher error notice); a failed reload keeps the previous working target; only the entry module reloads (static imports stay cached in Node's module graph); offline mode without a module starts no watcher and is unchanged; `close()` stops the watcher and HTTP server. Tests in `test/dev-reload.test.mjs`; documented in `docs/dev-tools.md`/`docs/dev-tools.en.md`.

- **New tooling exports and type additions:** `updateRawExtensionConfig`, `EXTENSION_CONFIG_LOCK_WAIT_MS` (`2_000`) and `EXTENSION_CONFIG_LOCK_STALE_MS` (`30_000`) are exported from `src/tooling/extensions-file.ts` for serialized `dsh.extensions.json` updates; `PLUGIN_FILE_MAX_BYTES` (`4 MiB`) is exported from `/tooling` via plugin verification. `StudioBudgetRef` gains optional `user` (members can be addressed explicitly; omitted resolves a unique matching row), and `DebugTarget` gains optional top-level `close` (a target's `app.close` is detected too).

### Changed

- **DSH 0.3 runtime:** the pinned optional `@deepseek-ai/*` DSH packages (`dsh-app-boot`, `dsh-credentials`, `dsh-llm-pi-ai`, `dsh-plugin-market-index`, `dsh-sdk-client`, `dsh-tool-web`, `dsh-tools`, `dsh-web-fetch-http`) were upgraded from `0.2.2-rc.5` to `0.3.0-rc.4` (npm `latest` and `next` at the time of this upgrade), with `package-lock.json` regenerated; the `dsh-v0.3.0-rc.4` upstream tag exists on `deepseek-ai/deepseek-harness` (verified with `git ls-remote`). Official DSH example plugin presets in `examples/dsh-plugins.json` (`@deepseek-ai/dsh-tool-todo`, `@deepseek-ai/dsh-time-context`) and the shipped `examples/templates/business.mjs` todo loader are pinned to `0.3.0-rc.4`. DSH 0.3's engine range is `^24.22.3 || >=26.13.1` (Node 25 is unsupported; Node 22+ still works for core/host-only use): `src/tooling/plugins/verify.ts` updates `DSH_NODE_MINIMUM` and `nodeSupportsDsh()` accordingly, so `dsh-app doctor` and plugin reports now emit `dshNodeMinimum: '^24.22.3 || >=26.13.1'` and warn when Node is outside that range (on Node 26.12.0 the optional DSH 0.3 subtree is skipped by npm, so doctor no longer claims DSH support there). No other `src/**` compatibility fixes were needed for DSH 0.3.0-rc.4; the DSH-facing tests pass unchanged (test assertions were updated for the new engine range, and `test/connectors.test.mjs` now strips DSH 0.3's injected `<system-reminder>` runtime-context block before asserting the connector's projected fields). `docs/dsh.md` upstream links and todo install/options/`loadDshPlugin` samples, `docs/ecosystem.md`/`docs/ecosystem.zh-CN.md` and `docs/plugin-catalog.md` current links now use `0.3.0-rc.4`; the [DSH compatibility matrix](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/.github/workflows/dsh-matrix.yml) `dsh-pinned` job now runs against the pinned `0.3.0-rc.4` lockfile and `dsh-next` resolves the `next` dist-tag (currently the same `0.3.0-rc.4`, report-only); `no-dsh` and `node22` jobs are unchanged. Historical [live model evaluation](docs/live-evaluation.md) runs remain recorded against `0.2.2-rc.5`, and the vendored `studio/enterprise-web` attribution stays at DeepSeek Harness `0.2.2-rc.5` (those adapted MIT UI sources were vendored from that release).
- **Plugin-kit demo artifacts regenerated for DSH 0.3.0-rc.4:** `examples/plugin-kit/reports/calculator.json` and `reports/clock.json` now record `client`/`runtime` `0.3.0-rc.4`, `node: v24.24.0` and `dshNodeMinimum: '^24.22.3 || >=26.13.1'` with `ok: true` (generated on Node 24.24.0 from the fixed lockfile); `matrix.html` now shows `SDK 0.12.0 · DSH 0.3.0-rc.4`; `badges/*.svg` are unchanged (no version fields); `examples/plugin-kit/README.md` needed no change; `docs/plugin-kit.md` reports the `0.3.0-rc.4` report example and matrix description.
- **Docs for DSH 0.3:** `README.en.md`/`README.zh-CN.md` (Node.js requirements), `README.md`, `llms.txt`, `docs/agent-guide.md`, `skills/dsh-app-sdk/SKILL.md`, `docs/plugin-compatibility.md`, `docs/plugin-development.md`, `docs/studio-package.md` and `examples/README.md` now state the pinned DSH `0.3.0-rc.4` release, the pinned official plugin presets and demo reports; `docs/dsh.md` adds a "DSH versions and compatibility matrix" section. The Node.js requirement sweep replaces `Node.js 24.9+`/`>=24.9.0` across READMEs, llms, ~78 docs, SKILL, `examples/README.md` and `examples/templates/*.md`, `examples/plugin-kit/README.md`, `plugin-kit/README.md`, site content/articles and site UI copy (`site/{layout,docs,pilots,deployment,batch,templates,connect}.mjs`, `site/assets/{starter,flow-export}.js`), `SECURITY.md`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/bug_report.yml` and `.github/PULL_REQUEST_TEMPLATE.md` with the DSH 0.3 range `^24.22.3 || >=26.13.1` (Node 25 unsupported; Node 26.12.0 below the range) while keeping Node.js 22+ core/host support. `docs/plugin-catalog.md` records the catalog status under DSH `0.3.0-rc.4`: `calculator`, `clock`, `todo`, `time-context` pass; `noatmark` passes a direct manifest verify but its bundle install fails discovery; `decimal` fails `RUNTIME_FAILED`; the last full six-plugin verification was on `0.2.2-rc.5` (see [Known gaps](#known-gaps)).
- **`./internal/*.js` wildcard export replaced by an explicit Studio bridge whitelist (security hardening):** root `package.json` `exports` now enumerates 44 `./internal/<path>.js` entries used by Studio's compiled imports instead of the `./internal/*.js` wildcard — 60 `exports` entries total (root + 14 subpaths + `./package.json` + 44 explicit internal entries). Arbitrary core internals (for example `./internal/runtime/runner.js`) are no longer reachable through package exports (`ERR_PACKAGE_PATH_NOT_EXPORTED`); the internal bridge remains non-public API for Studio. `scripts/fix-studio-dts.mjs` fails if a rewrite target or Studio internal import is not whitelisted; `scripts/audit-surface.mjs` rejects wildcard `./internal/*` entries and now reports `subpaths: 60`; `test/subpath-exports.test.mjs` asserts the whitelist exactly covers Studio imports, stays tight (no stale entries), and unlisted internals fail to import. Public root/subpath surface and the 18 runtime exports are unchanged.
- **Enterprise workbench no longer deep-imports DSH client UI sources:** `studio/enterprise-web/` vendors small, locally adapted MIT pieces (`AppFrame.tsx`, `DocumentTitle.tsx`, `columns.ts`, `AppFrame.module.css`, `HeroShell.module.css`, `control-row-layout.ts`, `message-clock.ts`; `frame-types.ts` is a hand-written local projection) from DeepSeek Harness 0.2.2-rc.5 client UI packages. Each adapted file carries a header naming its upstream source and license; attribution and the MIT text live in `studio/enterprise-web/THIRD_PARTY_NOTICES.md`, and `NOTICE.txt` (updated; React/React DOM/Scheduler, linked from the workbench UI) remains. The workbench build depends only on esbuild, React and React DOM (no `@deepseek-ai/*` dependencies or deep imports). `test/enterprise-web-imports.test.mjs` guards against quoted `@deepseek-ai/*` specifiers, verifies MIT attribution/notice coverage, and builds the self-contained bundle. Both notice files ship inside Studio's `enterprise-web` directory.
- **Repository media payload reduced:** 74 tour assets under `site/assets/tour/**` (MP4/GIF) were re-encoded in place with the same filenames, dimensions and durations. 66.2 MiB → 24.9 MiB (about 41 MiB / 62% smaller); `site/assets` total is 69M → 27M (`du`). Walkthroughs are unchanged while clone and site download payloads shrink.
- **README.md tightened into a ~10 KB quick-read landing:** 15.3 KB → 10.0 KB (9,984 bytes). Keeps one-line positioning, the 4-package table, SDK+Studio/plugin-kit/client install commands, the five-line `createAgent` snippet, a compact "What you get" feature/docs table and doc links; package CLI tables, migration story and long-form detail remain in README.en.md, README.zh-CN.md and `docs/`. The P2 facts were added to the long-form READMEs without removing detail.
- **Docs and site articles updated for P2:** explicit internal-whitelist wording and new counts (60 `exports` entries, 44 internal entries, no wildcard) in README.en.md, README.zh-CN.md, `llms.txt`, `docs/agent-guide.md`, `docs/architecture.md`, `docs/studio-package.md`, `docs/migration-0.12-to-1.0.md`, `skills/dsh-app-sdk/SKILL.md` and both five-layer architecture articles; real-model cassette recording in `docs/testing.md`, `docs/agent-api.md`, `docs/agent-guide.md`, SKILL, `llms.txt` and READMEs; dev hot reload in `docs/dev-tools.md`/`docs/dev-tools.en.md`, `docs/agent-guide.md`, SKILL, `llms.txt` and READMEs; enterprise workbench notices in `docs/studio-package.md`, `docs/architecture.md` and `docs/workspace.md`/`docs/workspace.zh-CN.md`.

- **Hardening docs:** documented the audit findings above in `docs/tool-approval(.en).md`, `docs/inbox(.en).md`, `docs/chat-ui(.en).md`, `docs/refund(.en).md`, `docs/app-presets(.en).md`, `docs/webhooks(.md/.zh-CN.md)`, `docs/sso(.md/.zh-CN.md)`, `docs/shared-sso.zh-CN.md`, `docs/studio(.md/.zh-CN.md)`, `docs/publishing(.md/.zh-CN.md)`, `docs/light-client(.md/.en.md)`, `docs/client-compatibility.md`, `docs/http.md` and `docs/runtime-events.en.md`.

- **Chinese companions for the key guides:** added `docs/errors.zh-CN.md`, `docs/testing.zh-CN.md`, `docs/plugin-kit.zh-CN.md`, `docs/studio-package.zh-CN.md` and `docs/agent-guide.zh-CN.md` as faithful Chinese companions of the current English docs (DSH `0.3.0-rc.4` pins, Node `^24.22.3 || >=26.13.1` / Node 22+ host, 60 `exports` entries with 44 explicit internal entries, P2 and audit-hardening behaviour). Wired the five ids into `localizedDocs` in `site/content.mjs`, added "中文说明" links in the English docs, and pointed `README.zh-CN.md` and related zh guides at the new Chinese versions.

- **Hardening round-3 docs:** documented serialized `dsh.extensions.json` writes (`<config>.lock` and merge behaviour) in `docs/app-extensions(.en).md`, `docs/mcp.md`, `docs/community.md`, `docs/plugin-development.md` and `docs/dsh.md`; the refined `dsh-app migrate --await` rules in `docs/migration-0.12-to-1.0.md`; global `--json`/`--markdown` handling before a literal `--`; bounded plugin manifest/report reads in `docs/plugin-kit.md`/`docs/plugin-kit.zh-CN.md` and `docs/plugin-compatibility.md`/`.zh-CN.md`; dev-reload close and `handle.close()` behaviour in `docs/dev-tools.md`/`.en.md`, `docs/agent-guide.md`/`.zh-CN.md`, SKILL and `llms.txt`; the per-member recovery/budget/ledger v2 namespaces in `docs/recovery.md`/`.zh-CN.md`, `docs/studio-budget.zh-CN.md`, `docs/model-ledger.zh-CN.md` and `docs/sdk-rollout.md`; and the expanded `check-layers`, `check-release` wildcard and site lab-page checks in `docs/architecture.md` and `docs/distribution.md`.

### Fixed

- **Tool approval authorization order without an approvals host:** `invokeWithoutApprovals` now runs `prepare` → `authorize` (`policy.check`) → `checkAccess` → the `required` predicate → `checkAccess` again → direct execution. An unauthorized caller (`DENIED`) or revoked access (`checkAccess` throws) is rejected before the predicate runs, so host predicates and their side effects never run and the caller never gets `NOT_CONFIGURED`; a `required: true` tool also returns `DENIED` for unauthorized callers. For authorized callers `required: true` still fails closed with `NOT_CONFIGURED('approval')`; invalid input, a throwing predicate or a non-boolean predicate still fail with `INVALID_INPUT`; access revoked by the predicate is blocked by the second `checkAccess` before any write. Documented in `docs/tool-approval.md`/`docs/tool-approval.en.md`.
- **Office inbox automatic approval IDs cover the full request:** an automatically generated approval ID is now derived from the summary, tool name and full canonical input (recursively sorted keys). An identical retry returns the original order; a different tool, summary or input never shares an order (a hash-ID collision returns `409 REVISION_CONFLICT`), and an explicit `requestId` keeps its caller-supplied semantics. Documented in `docs/inbox.md`/`docs/inbox.en.md`.
- **Conversation send/answer acknowledgements read the current stored row:** `conversations` acknowledgement reloads the stored turn and runs per-turn `authorize` against the complete persisted turn (question, cards, citations), reloading again after the check so a concurrent finish returns the latest row; a `send` response may still be `running` while the agent finishes, and clients keep polling with `read(thread)`. Documented in `docs/chat-ui.md`/`docs/chat-ui.en.md` and `docs/refund.md`/`docs/refund.en.md`.
- **`await app.close()` closes idle and active connections:** `app.close()` now stops accepting new connections and closes idle and active sockets, including in-flight streams, so keep-alive clients cannot hang shutdown on a listening `DshApp`. Documented in `docs/app-presets.md`/`docs/app-presets.en.md`.
- **Studio webhook idempotency:** inbound webhook handling verifies the signature before input parsing/event claiming (the HTTP handler reads the body under the request deadline first), claims the source event ID as `running`, rejects a duplicate in flight with `409 REVISION_CONFLICT`, marks failed attempts retryable (claim expires after 610 seconds, as does a running claim whose worker died), and persists the completed `{ requestId, revision }` outcome for 24 hours in the per-source store `studio.webhooks.v2.*` (up to 512 records, expired rows pruned, oldest non-running record evicted, running never evicted). A duplicate completed event with a fresh valid signature returns the stored HTTP 200 without re-executing the app, even after 610 seconds; durable business deduplication still covers longer windows. Response table and semantics updated in `docs/webhooks.md`/`docs/webhooks.zh-CN.md`.
- **SSO pending-login limits and handles:** pending sign-ins are bounded per socket peer (32; the oldest same-source entry is evicted) and globally (1,024 in memory; oldest pending entry evicted, expired rows pruned on read; shared store: 16 source buckets × 64 with per-source 32 and oldest evicted) instead of returning 429. Login handles are 44 characters with a source-bucket prefix; old 43-character pending login cookies no longer resolve, so pending sign-ins restart after the upgrade. The source address is the socket peer (`X-Forwarded-For` is not trusted), so reverse proxies must preserve the client IP estimate or all clients share the proxy source. Documented in `docs/sso.md`/`docs/sso.zh-CN.md`/`docs/shared-sso.zh-CN.md`.
- **Request body read deadlines:** console `body()` and published `readRaw()`/`readInput()` now bind the request deadline/`AbortSignal`; slow or trickled bodies fail with `504 ABORTED` and `Connection: close`, oversized published bodies still return `413` (console bodies return `400 INVALID_INPUT`), and published webhooks still read the body before signature verification. Documented in `docs/publishing.md`/`docs/publishing.zh-CN.md`, `docs/webhooks.md`/`docs/webhooks.zh-CN.md` and `docs/studio.md`/`docs/studio.zh-CN.md`.
- **Go/Python SSE strict protocol parity:** non-composed clients (`run`, `chat`, `team`, `search`, `ask`, `sync`) now match the browser/JS parser: the stream opens with `status` → `{"status":"processing"}`, heartbeats must carry `{}`, exactly one terminal `response` (or `error` after processing) is allowed, and after `response` only comments/blank lines may appear until a clean EOF. Extra frames, stray or unknown fields, duplicate `event`/`data` fields, data without an event, a wrong first status, a heartbeat with fields, or an unterminated tail fail with `INVALID_RESPONSE`; EOF before the terminal frame fails with `INCOMPLETE_STREAM`; a terminal `error` resolves immediately with its allowlisted code without draining the tail; `progress` is composed-app only; abort, timeout, size-limit and privacy behaviour are unchanged. Go and Python previously returned on the first `response` frame without validating processing or the tail. Documented in `docs/light-client.md`/`docs/light-client.en.md`, `docs/client-compatibility.md` and `docs/http.md`.
- **README offline template command pin:** the quickstart `dsh-app init replenishment` example now pins `@yuhangwu97/dsh-app-sdk@0.12.0` (previously `0.11.0`).

- **Concurrent `dsh.extensions.json` writes:** `add skill`, `add mcp`, `add plugin --trust --config` and community `plugins install --config` now serialize config writes on an exclusive `<config>.lock` file (`open` with `wx`, mode `0600`; 20 ms backoff; about 2 seconds wait timeout → fixed `INVALID_INPUT` with a retry hint; a lock older than 30 seconds or a non-regular lock is cleaned). Slow work (the new Skill load, MCP probe or plugin install) happens before the lock; inside the lock the CLI re-reads the latest config, validates duplicates and others' entries, and saves atomically, so concurrent additions no longer lose entries and plugin registration merges config changes made during the install (duplicate IDs/source/tools still fail with `INVALID_INPUT`). Documented in `docs/app-extensions(.en).md`, `docs/mcp.md`, `docs/community.md`, `docs/plugin-development.md` and `docs/dsh.md`.
- **`dsh-app migrate --await` scope analysis:** non-null chains `createApp(x)!.then/.catch/.finally` no longer get an inserted `await` (a non-null member call such as `createApp(x)!.run(...)` still becomes `(await createApp(x))!.run(...)`), and calls inside non-async scopes are left unchanged (function declarations/expressions, class/object methods, getters/setters, block/expression arrows, class field initializers and static blocks). Top-level calls and calls whose innermost enclosing scope is async (including `static async`, async expression arrows, sync functions containing nested async, and TypeScript return types) are still rewritten. Documented in `docs/migration-0.12-to-1.0.md`.
- **CLI global flags stop at a literal `--`:** `dsh-app` strips global `--json`/`--markdown` only before a literal `--`; arguments after `--` pass through verbatim, so `dsh-app add mcp <cmd> ... -- --json` stores `--json` in the MCP server args, while trailing global flags before `--` (for example `dsh-app plugins verify file.json --json`) still work. Documented in `docs/mcp.md`, `docs/app-extensions(.en).md` and `docs/dsh.md`.
- **Bounded plugin manifest/report reads:** manifest and report reads accept only regular files up to 4 MiB and never follow symlinks (`O_NOFOLLOW`); a symlink, directory, missing or oversized file fails with a fixed `INVALID_INPUT` (label without path), while malformed JSON in the CLI still returns `INVALID_MANIFEST` and `readPluginReport` reports `INVALID_INPUT` (`Invalid plugin report`). `PLUGIN_FILE_MAX_BYTES` is exported as 4 MiB. Documented in `docs/plugin-kit.md`/`.zh-CN.md`, `docs/plugin-compatibility.md`/`.zh-CN.md`, `docs/plugin-development.md` and `docs/dsh.md`.
- **Dev hot reload cleanup:** on a successful reload the previous target's app is closed best-effort (a target top-level `close` or `app.close`; a synchronous throw or Promise rejection is ignored and never blocks reload or the server); `handle.close()` is idempotent and closes the current target's app (fixed and offline targets too); targets without `close` are unchanged. Query-busted entry modules and static imports cannot be evicted by Node, so long sessions should restart the debugger. Documented in `docs/dev-tools.md`/`.en.md`, `docs/agent-guide.md`/`.zh-CN.md`, SKILL and `llms.txt`.
- **Per-member Studio recovery and budget namespaces:** recovery checkpoints are keyed by `console.recovery.v2.` + sha256([tenant, user, app, requestId]), scoped per member (scope checks unchanged); budget claims use `console.budget.run.v2.` + sha256([tenant, user, app, requestId]); ledger charge IDs include the member (`studio.<requestId>.<revision>.<sha256([tenant, user, app, requestId, revision, nodeId])>`); `StudioBudgetRef` gains optional `user` (omitted resolves a unique matching row; ambiguity fails with `REVISION_CONFLICT`). Old pending `console.recovery.v1.*` rows, v1 budget claims and user-less ledger entries are unreachable after upgrading: restart pending checkpointed or in-flight model runs (resume returns `409 REVISION_CONFLICT` until a fresh start) and delete legacy keys after draining. Documented in `docs/recovery.md`/`.zh-CN.md`, `docs/studio-budget.zh-CN.md`, `docs/model-ledger.zh-CN.md` and `docs/sdk-rollout.md`.
- **Layer-guard dynamic specifier coverage:** `scripts/check-layers.mjs` now also recognizes CommonJS `require()`, `createRequire(...)()`, `import = require()`, and dynamic template/computed, string-concatenation, conditional and `const`-resolved specifiers; unresolved dynamic specifiers fail with reason `dynamic` except in the allowlist (`runtime/dsh-adapter/**`, `tooling/debug.ts`). Counts remain 180 files / 825 internal imports / 0 violations. Documented in `docs/architecture.md` (English ADR and Chinese overview).
- **Release wildcard export validation:** `scripts/check-release.py` now validates wildcard export entries against concrete payload files and matching `import`/`types` targets (core currently uses only explicit exports). Documented in `docs/distribution.md`.
- **Site lab page validation:** `site/check.mjs` now validates the generated online market/knowledge lab pages in link/anchor checks, ignoring only the embedded `<script id="data" type="application/json">` payload; the site check baseline is 263 HTML pages / 44,752 local references.

### Known gaps

- Two community catalog entries need upstream DSH 0.3 releases: `@qqiqiq/dsh-calculator@1.2.0` (and `1.2.1`; catalog id `decimal`) fails with `RUNTIME_FAILED` under `0.3.0-rc.4` — its `system-prompt/assemble` listener needs an upstream fix; `noatmark-dsh-plugin@0.1.0` (`noatmark`) passes a direct manifest verify (`sanitize_csv`) but its bundle install (`--trust`, using its `dsh.bundle.patch`) fails discovery with `PLUGIN_CAPABILITY_MISSING`. Under `0.3.0-rc.4`, `calculator`, `clock`, `todo` and `time-context` pass the documented install+verify flow, and `noatmark` passes direct verify; the last full six-plugin verification was on DSH `0.2.2-rc.5`.
- Historical [live model evaluation](docs/live-evaluation.md) runs and the vendored `studio/enterprise-web` attribution remain at DSH `0.2.2-rc.5`; they were not re-run or re-vendored in this upgrade.
- The DSH compatibility matrix `dsh-next` job resolves the `next` dist-tag (currently the same `0.3.0-rc.4` as the pinned lockfile), so until the next DSH prerelease is published it does not exercise a different version; it stays report-only.

---


## [0.12.0] - 2026-12-22

### Added

- `createAgent({ instructions })` sets host-owned instructions (up to 16,000 characters) before Skills and the user request; `instructions` disables `publicText` and is included in `snapshotAgent`. [Agent guide](docs/agent-guide.md)
- `createAgent` accepts `model: 'deepseek'` or `'deepseek-<name>'` as shorthand for the host `DEEPSEEK_API_KEY`, and defaults to DeepSeek when `model` is omitted (a missing key raises `NOT_CONFIGURED` on run). [Agent guide](docs/agent-guide.md)
- `agent.run(input, who?, signal?)` accepts an optional principal and defaults to `{ tenant: 'local', user: 'local' }`.
- `agent.stream(input, { who?, signal? })` yields `run.start`, runtime progress events, `usage`, `run.finish` or `run.error`; `agent.generate(input, { output, who?, signal? })` returns parsed structured `data` and raises `INVALID_OUTPUT` without retrying tools.
- `dsh-app add plugin <package[@version]|github:owner/repo[/dir][#sha]> --dry-run|--trust [--index] [--options]` previews or installs a pinned community plugin and probes its tools. [Community plugins](docs/community.md)
- `dsh.extensions.json` extension config (`version: 1`, `skills`, `plugins`, `manifests`, `mcp`) accepted by `loadExtensions(path)`, `createAgent({ extensions })` and `createApp({ extensions })`; `mcp` entries become `BusinessTool[]` through `@modelcontextprotocol/client` (moved to `dependencies`). `dsh-app add skill <path>` and `dsh-app add mcp <url|command> [--id] [--tools]` validate one entry and atomically update the config. [Extensions](docs/app-extensions.en.md)
- `dsh-app migrate [dir] [--write] [--await]` import codemod backed by the frozen symbol→subpath map in `src/tooling/migrate-map.ts` (`src/tooling/migrate.ts`, `scripts/migrate.mjs`): splits root imports/re-exports onto subpaths, preserves aliases and type-only imports, rewrites pending `createApp(...)` calls with `--await`, and rejects unsafe directories. Dry-run by default; `--write` is atomic. [Migration 0.12 → 1.0](docs/migration-0.12-to-1.0.md)
- `test/public-api.test.mjs` with `test/public-api.snapshot.mjs`, `test/dts-exports.mjs` and `scripts/audit-surface.mjs` pins the 18-symbol root runtime surface (including `DshError`) plus curated root types, checks every moved runtime value and type remains on its subpath, and gates against drift (`npm run audit:surface` reports root export count, subpaths, `npm pack` files/size and root import time). `test/migrate.test.mjs` covers import splitting, aliases, type imports, `--write`, `--await`, idempotence and unsafe-directory rejection.
- Unified `DshError` error model: one class shared by host runtime, HTTP/SSE gateway and browser client, with `DshErrorCode` covering the 20 SDK codes plus the HTTP-only codes `UNAUTHORIZED`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `BODY_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` and `TIMEOUT` (`Code` remains a type alias). Every error carries default `hint`, `docUrl`, `retryable` and HTTP `status` (plus optional `requestId` and `cause`), overridable via constructor options; `AppError` is an alias of `DshError`, and `ClientError` extends it. `DSH_ERROR_CODES`, `DSH_ERROR_DEFAULTS` and `isDshErrorCode()` are exported from `/contracts`. Root runtime exports are now 18 (adds `DshError`). [Errors](docs/errors.md)
- Offline testing toolkit: `@yuhangwu97/dsh-app-sdk/testing` adds `cassetteModel(file, { mode, upstream })` (default `mode: 'replay'`; `'record'` captures concrete host-model steps, `'auto'` replays an existing file or records), `recordModel(file, upstream)`, `replayModel(file)` and `expectToolCall(name)` (returns `(result) => void` and throws `MISSING_RECEIPT` when the receipt is absent). Cassettes are strict JSON (`{ version: 1, steps: [{ text } | { tool, args }] }`, at most 1 MiB and 10,000 steps), store only model outputs (no prompts, tool results or keys) and are written atomically with mode `0600`. `dsh-app test [pattern] [--json]` discovers `**/*.agent.test.{mjs,js,ts}` (a relative-path substring or simple glob pattern; `node_modules`, `dist`, `.git` and hidden entries skipped) and runs them with Node's test runner; test output streams to stderr and stdout carries one JSON summary (`{ files, ok, pattern?, hint? }`). [Testing](docs/testing.md)
- CI DSH compatibility matrix: `.github/workflows/dsh-matrix.yml` runs nightly (03:17 UTC) and on `workflow_dispatch` with four SHA-pinned jobs: `dsh-pinned` (doctor output plus DSH-facing tests against the pinned optional dependencies), `dsh-next` (installs the `next` DSH prerelease into an isolated prefix, report-only with `continue-on-error`, and opens, comments on or closes one tracking issue), `no-dsh` (builds, removes `node_modules/@deepseek-ai`, then runs the DSH-independent test subset and a host-model `createAgent` smoke test), and `node22` (Node.js 22 host support: doctor without optional DSH reports `dshInstalled:false`, `profile:'host'`, `nodeSupportsDsh:false` and a warning; runs the DSH-independent test subset on Node 22). [Workflow](.github/workflows/dsh-matrix.yml)
- Layer gates in `scripts/check-layers.mjs`: `src/index.ts` may not import `tooling/**` or `knowledge/adapters/postgres*`, and `@deepseek-ai/*` bare imports are allowed only from `src/runtime/dsh-adapter/**` and `src/native.ts`; the rules have self-tests in `test/layers.test.mjs`.
- AI-first developer docs: English-first [README](README.md) with a five-line `createAgent` quickstart and scenario cards, [llms.txt](llms.txt), [agent guide](docs/agent-guide.md) (`AGENTS.md` snippet), [examples index](examples/README.md) and the [`dsh-app-sdk` Agent Skill](skills/dsh-app-sdk/SKILL.md). The core npm tarball now also ships `skills/dsh-app-sdk/SKILL.md` (all its doc links use absolute GitHub URLs); the unused `@types/js-yaml` devDependency was removed from the root and Studio package manifests.
- **New `@yuhangwu97/dsh-app-studio` package (0.12.0):** Studio is split out of core. All `console/**` and `enterprise/**` exports (including `createEnterpriseConsole`, `createConsoleHandler`, `createMultiTenantConsoleHandler`, `createPublishedAppHandler`, `createEnterpriseSessions`, `createEnterpriseSso`/`createSharedEnterpriseSso`, `provisionEnterpriseTenant`, `createModelGateway`, `createStudioBudget`, `withStudioDispatch`, `createModelLedger`/`createPostgresModelLedger`/`createModelCostHandler`, `createSupplierStatement`, `createStudioQueue`, `createStudioScheduler`, `signStudioWebhook`/`verifyStudioWebhook`, `studioMetrics`, `createStudioConnectors`, `designConnector`, `parseStudioConnectorSettings`, `parseStudioKnowledgeSettings`, `createLibraryVectors`, `packStudioTemplate`/`parseStudioTemplate`, `verifyEnterprise`, `verifyProduction`, `enterpriseReportHtml`/`parseEnterpriseReport`, `checkKnowledgeReadiness`, `diagnoseExternalKnowledge`, `checkDirectory`/`checkExternalKnowledge`, `checkLiveModel`, `checkBilling`, `checkRestore`/`checkSustainedLoad`, `restoreSchema`/`sustainedLoadSchema`, `productionSchema`, and their types) now live in `studio/` and are exported from the Studio package root (`@yuhangwu97/dsh-app-studio`). The package also ships `dist`, `console` and `enterprise-web`, exports `./package.json`, and declares an exact `@yuhangwu97/dsh-app-sdk@0.12.0` dependency. Core `@yuhangwu97/dsh-app-sdk/tooling` no longer exports these symbols; it keeps plugin catalog/search/install/call/batch, pilots, the local debugger and `add`/`migrate`/`test` helpers. [Studio package](docs/studio-package.md) · [Migration](docs/migration-0.12-to-1.0.md#studio-package-migration)
- Core exports `./internal/*.js` (a sibling-package bridge for Studio's compiled imports; **not public API**) and `./package.json`, and `dsh-app migrate` now maps Studio symbols from 0.12 root imports and from core `/tooling` imports to `@yuhangwu97/dsh-app-studio` (mixed imports are split; core root and core `/tooling` symbols are unchanged).
- **Unified `workflow({ durable })` builder:** `workflow()` keeps its in-process API and now accepts named `.step(name, fn, options?)` (name ignored on plain workflows); `.approval(...)` on a plain workflow throws `NOT_CONFIGURED` with hint `approval requires workflow({ durable })`. `workflow({ durable: { name, version, store, authorize?, authorizePending? } })` returns a durable-capable fluent builder: `.step(fn)` auto-names `step_<n>` or `.step(name, fn, { idempotent?, reconcileOnError?, readReceipt? })`, `.parallel(tasks, { concurrency?, name?, idempotent? })` and `.branch(test, onTrue, onFalse, { name?, idempotent? })` as composite steps (`parallel_<n>` / `branch_<n>`, `idempotent` default `false`), `.approval(name, authorize)` gates whose predicate gets `{ name, version, runId, owner, reviewer, decision, step }`, `.run(input, who, signal?)` (auto UUID run id; returns `{ runId, status, step, attempt, retryable?, output? }`, `output` only when completed), `.start(runId, input, owner, signal?)`, and `.resume/.review/.retry/.reconcile/.status/.result` with `durableWorkflow` signatures. Default durable `authorize` allows only `owner.tenant === 'local'`. Durable semantics delegate to `durableWorkflow` (CAS claims, plan hashes, no auto-retry, `readReceipt`/`reconcile`); `durableWorkflow` and `dag` remain exported from `/orchestration` as low-level/advanced APIs, root exports stay at 18, and existing `workflow()` code is unchanged. New types `DurableWorkflowBuilder`, `DurableConfig`, `DurableRunResult`, `DurableStepOptions`, `DurableApprovalReview`, `DurableParallelOptions` and `DurableBranchOptions` are exported from `/orchestration`. [Workflows](docs/workflow.md) · [Durable workflows](docs/durable.md)
- **Conditional tool approval and aliases:** `approval.required` may be a predicate `(input) => boolean | Promise<boolean>` (default `true`, evaluated on the parsed snapshot only on initial invoke; throws/non-boolean → `INVALID_INPUT`). When it returns `false`, an approvals-enabled tool executes directly after `authorize`/`checkAccess` (no durable record or suspension; output validated ≤64 KiB; counted as a completed receipt for `requiredTools`) with deterministic `idempotencyKey = sha256(JSON.stringify([tenant, scope, tool, canonicalArgs]))` (canonical args recursively key-sorted; scope = `approvals.name` or tool name without approvals) and a UUIDv4-shaped `runId` from `['direct-run', tenant, scope, tool, canonicalArgs]`. Without an approvals scope, `required: false` also executes directly after authorization/access checks and output validation; `required: true` fails with `NOT_CONFIGURED` (`approval`). `summary` is the canonical approval text and `message` stays as an alias (exactly one, non-blank string/function, ≤2,048 chars); receipt lookup accepts exactly one of top-level `readReceipt`, `approval.reconcile` or top-level `reconcile` (top-level keys without `approval` are rejected; `readReceipt` inside `approval` is rejected). `examples/tool-approval.mjs` adds `auto`. The legacy planner fallback is removed: a custom `approvals.router.plan` without an explicit `planRoute` now fails with `INVALID_INPUT` (no implicit `replenishStock` trigger; the built-in replenishment preset binds its own route), and `src/orchestration/legacy-approval.ts` is deleted. [Tool approval](docs/tool-approval.en.md)
- **Node.js 22 host support:** `engines.node` is now `>=22` in `package.json` and `studio/package.json`. Core/host/no-DSH use (including the host model protocol) supports Node.js 22+; the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) requires Node.js 24.9+ and is recommended. On Node.js 22, npm skips the optional DSH packages with `EBADENGINE`. `dsh-app doctor --json` (and the shared environment fields in `plugins inspect`/`verify`/`report` JSON) reports `nodeMinimum: '>=22'`, `dshNodeMinimum: '>=24.9.0'`, `nodeSupportsDsh` and `warnings` when Node is below 24.9; `doctor` now works without optional DSH (`dshInstalled: false`, `client: null`, `runtime: null`, `profile: 'host'`, warnings) and CI adds a `node22` job.
- **New `@yuhangwu97/dsh-app-plugin-kit` package (0.12.0):** plugin-author and CI companion package `plugin-kit/` with the `dsh-plugin` CLI and programmatic API, built on the same verification engine as `dsh-app plugins verify|report`:
  - `dsh-plugin test <manifest.json | --profile <dir>> [--json] [--report <file>]` validates the manifest (or an installed `sdk-minimal` profile), loads each plugin in a local DSH child, runs declared probes and the combined set, prints a `PASS`/`FAIL` summary (or the report JSON with `--json`), writes `--report` atomically (mode `0644`) even on failure, and exits `1` unless the report is ok.
  - `dsh-plugin report <manifest.json | --profile <dir>> [--json | --markdown] [--output <file>]` prints the `schemaVersion: 1` report as pretty JSON (default), compact JSON or Markdown; `--output` writes atomically instead of printing; exits `1` unless ok.
  - `dsh-plugin badge <report.json> [--label <text>] [--output <file>]` renders a deterministic shields-style SVG (`verified` green or `not verified` red, XML-escaped, default label `dsh-app-sdk`).
  - `dsh-plugin matrix <report.json... | --dir <dir>> [--output <file>]` renders a self-contained, escaped, deterministic HTML matrix (plugin × DSH version × SDK version; inline CSS only, no scripts/links/external resources; `--dir` reads every `*.json` that is a `schemaVersion: 1` report).
  - Report schema: `schemaVersion: 1` + environment (`sdk`, `node`, `platform`, `arch`, `client`, `runtime`, `nodeMinimum: '>=22'`, `dshNodeMinimum: '>=24.9.0'`, `nodeSupportsDsh`, optional `warnings`), `profile: 'sdk-minimal'`, `ok`, `plugins[]` (`index`, `id`, `package`, `version`, `ok`, `code`, `toolCount?`, `verifiedTools?`, `contextChecks?`; malformed row `{index, ok:false, code:'INVALID_MANIFEST'}`) and `combined`; codes `PASS`, `INVALID_MANIFEST`, `SKIPPED_INVALID_MANIFEST`, `INVALID_INPUT`, `PLUGIN_CAPABILITY_MISSING`, `UNEXPECTED_TOOL`, `MISSING_RECEIPT`, `CHECK_FAILED`. Errors are JSON on stderr (`{"ok":false,"code":"...","message":"..."}`), exit codes `0`/`1`.
  - Programmatic API (`@yuhangwu97/dsh-app-plugin-kit`): `runTests` (alias `makeReport`), `renderBadgeSvg`, `renderMatrixHtml`, plus re-exported `parsePluginReport`, `pluginEnvironment`, `pluginReport`, `pluginReportMarkdown`, `readPluginReport`, `verifyPluginEntries`, `verifyPluginManifest` and report types.
  - Package contract: `plugin-kit/` 0.12.0, `bin.dsh-plugin` → `dist/cli.js`, exports `.` + `./package.json`, files `dist`/`README.md`/`LICENSE`, `engines.node >=22`, exact `@yuhangwu97/dsh-app-sdk@0.12.0` dependency; badge/matrix only read JSON (Node.js 22+), `test`/`report` run the DSH-backed runtime (Node.js 24.9+ and optional DSH packages). Root `npm run build` includes `build:plugin-kit` (`npm run build:core && build:studio && build:plugin-kit && build:web`) and root devDependencies link `plugin-kit` via `file:./plugin-kit`. [Plugin kit](docs/plugin-kit.md) · [Plugin compatibility](docs/plugin-compatibility.md)
- **Core plugin verification/report helpers:** extracted from `src/tooling/cli.ts` into `src/tooling/plugins/verify.ts` and exported from `@yuhangwu97/dsh-app-sdk/tooling` as `verifyPluginEntries`, `verifyPluginManifest`, `checkPluginEntries`, `pluginReport`, `pluginReportMarkdown`, `pluginEnvironment`, `nodeSupport`, `nodeSupportsDsh`, `resolvePluginManifestInput`, `resolvePluginReportInput`, `parsePluginReport`, `readPluginReport`, `NODE_MINIMUM`, `DSH_NODE_MINIMUM` and the `NodeSupport`, `PluginEnvironment`, `PluginCheck`, `PluginCheckRow`, `PluginVerifyResult`, `PluginReportRow`, `PluginReport` and input types. `dsh-app plugins verify|report` keep their existing JSON/Markdown output and `--profile` support and now call the shared helpers; plugin-kit depends on the same core version.
- **Plugin-kit demos:** `examples/plugin-kit/` adds `calculator.json` (`dsh-plugin-calculator@0.2.1`, `evaluate_expression` probe `17*23` → `17*23 = 391`) and `clock.json` (`dsh-message-datetime@0.1.3`, context-only), with generated `reports/calculator.json`, `reports/clock.json`, `badges/calculator.svg`, `badges/clock.svg` and `matrix.html`, plus `README.md` regeneration/interactive commands and `test/plugin-kit.test.mjs`.
- **Four-package release and CI:** `npm run build` builds core, Studio, plugin-kit and the workbench; `.github/workflows/sdk.yml` builds plugin-kit explicitly; `.github/workflows/publish.yml` packs/releases `@yuhangwu97/dsh-app-sdk`, `@yuhangwu97/dsh-app-studio`, `@yuhangwu97/dsh-app-plugin-kit` and `@yuhangwu97/dsh-app-client` with SHA-256 sums, release-note checks for all four packages, version/dependency alignment checks for plugin-kit and a **two-phase npm publication**: core and client (`dsh-app-sdk`, `dsh-app-client`) first, then the dependents (`dsh-app-studio`, `dsh-app-plugin-kit`) only after the exact core version is verified visible on the registry, each with provenance and registry read-back; `scripts/check-release.py` adds plugin-kit as the fourth strict npm archive (payload `dist`/`README.md`/`LICENSE`/`package.json`, required `dist/index.js`, `dist/index.d.ts`, `dist/cli.js`, `dsh-plugin` bin, exact core dependency, export/import checks and lockfile entry). Ops prerequisite: configure npm trusted publishers for all four packages, including `@yuhangwu97/dsh-app-plugin-kit`.

- **Extension loading, MCP and plugin-registration fixes:**
  - `createAgent({ extensions })` no longer caches a failed load: a transient extension/plugin/MCP failure is retried on the next `ready()`/`run()`/`stream()`/`generate()` call, while a successful load is cached (concurrent callers share one attempt and the same rejection).
  - `createApp` non-preset composed configs accept `extensions` (same value as `createAgent`: options or a `dsh.extensions.json` path; presets already supported it, and single-operation `mode` configs still reject it as an unknown field). Extensions load before compose and merge like `createAgent`: extension tools are callable in `run`/`generate`/`stream` and may be listed in `requiredTools`, extension skills add prompt instructions (so `publicText` must stay off), duplicate tool/plugin/skill names and missing plugin capabilities fail with `INVALID_INPUT`, approval-capable extension tools still require `approvals`, and an extension load failure rejects `createApp` before any runtime is built.
  - `dsh-app add plugin <selector> --trust [--config <file>]` (also `--config=file`, and accepted by community `plugins install <selector>`) optionally registers the pinned plugin in the extension config's `plugins[]` after a successful install: entry `{ id, source, trust: true, version, tools, config?, contextIncludes? }` with `source` a relative POSIX path from the config directory to `.dsh-plugins/<sha256(selector)>/node_modules/<package>`. It preserves existing keys, writes `{ version: 1, plugins: [...] }` when the config is missing, is idempotent for the same selector, validates only (writes nothing) on `--dry-run --config`, and fails closed without writing on duplicate plugin id/source/tool (against `plugins`, `mcp` and manifest tools), invalid existing config or reserved IDs; the result adds `extensions` and a `next` (`createAgent({ extensions: '<path>' })`) hint. If the install succeeds but the config write fails, the plugin stays installed in `plugins.json` and the CLI reports `INVALID_INPUT` with a clear message.
  - `dsh-app add mcp` rejects cross-server local tool-name collisions and invalid existing configs before writing, leaving the file untouched. MCP `cwd` in `dsh.extensions.json` resolves relative to the config file directory; MCP connections and tool calls honor `AbortSignal` (returning `ABORTED` when cancelled); and the MCP SDK is imported lazily only when an MCP extension is actually loaded, so importing the SDK root/agent does not load MCP transports.

### Changed

- **Root import change (breaking):** the root entrypoint now exposes 18 canonical runtime values (`AppError`, `askKnowledge`, `createAgent`, `createAgentTeam`, `createApp`, `createMemory`, `DshError`, `identity`, `loadDshPlugin`, `loadExtensions`, `loadSkill`, `markdownKnowledge`, `mcpTool`, `memoryCheckpointStore`, `textKnowledge`, `tool`, `workflow`, `z`; `AppError` is an alias of `DshError`) plus curated types; root runtime exports drop from 171 to 18 (17 retained from the old root plus the new `DshError`). Tooling (70 values) and PostgreSQL (9 values) moved to `/tooling` and `/postgres` earlier in the 0.12 line; the remaining 75 values moved to their layer subpaths (`/runtime`, `/orchestration`, `/knowledge`, `/connectors`, `/governance`, `/gateway`); moved types also resolve through `/contracts`, `/app` and `/testing`. Test, example and script imports were rewritten; see the full mapping table and `dsh-app migrate` in [Migration 0.12 → 1.0](docs/migration-0.12-to-1.0.md). [Architecture](docs/architecture.md)
- **`createApp` is now async and unified:** `await createApp(config)` accepts single-operation, composed and integrated/preset configs (including `extensions`) and returns one `DshApp` with `handler`, `run`, `generate`, `stream`, `streamText`, `approvalStatus`, `resume`, `listen` and `close`. `app.generate` takes positional `(session, input, { output, ... })`; single-operation apps raise `NOT_CONFIGURED` for `generate`/`stream`/`resume`. Examples, tests and `test/consumer.ts` were migrated.
- Consolidated `@deepseek-ai/*` imports/resolves into `src/runtime/dsh-adapter/**`; `scripts/check-layers.mjs` now allows `@deepseek-ai/*` bare imports only from `src/runtime/dsh-adapter/**` and `src/native.ts`, with updated self-tests.
- Moved the shared structured-output helpers (`outputFormat`, `parseOutput`) to the runtime layer (`src/runtime/structured.ts`); `src/gateway/structured.ts` re-exports them.
- [SECURITY.md](SECURITY.md) lists `0.12.0` as the current supported release for the four packages (`@yuhangwu97/dsh-app-sdk`, `@yuhangwu97/dsh-app-studio`, `@yuhangwu97/dsh-app-plugin-kit`, `@yuhangwu97/dsh-app-client`), marks `0.11.0` and earlier as superseded, and documents the plugin-verification trust boundary; replaces the historical `0.1.0-dev.11` preview.
- CI: `sdk.yml` adds a `clients` job (Go, Python and browser/client contracts via `scripts/clients.mjs`), a console JavaScript syntax check, `audit-surface.mjs` output in the job summary, and a concurrency group that cancels superseded runs. `publish.yml` triggers on numbered `vMAJOR.MINOR.PATCH` tags instead of only `v0.11.0`, keeping the tag/version equality check.
- `examples/README.md` indexes examples by category with their offline or network/key requirements.
- **Core npm package slimming:** the `@yuhangwu97/dsh-app-sdk` tarball now ships only `dist`, `examples/templates`, `examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/course.mjs`, `skills/dsh-app-sdk/SKILL.md`, `README.md`, `LICENSE` and `llms.txt`; `docs/`, `apps/`, other examples, other `skills/` files and the employee workbench are no longer included. README, README.en.md, `llms.txt` and the shipped SKILL use absolute GitHub URLs so they work from npm; Studio ships `console/` and `enterprise-web/` in `@yuhangwu97/dsh-app-studio`.
- **CLI requires Studio for five commands:** `dsh-app console --demo|--studio`, `dsh-app verify --enterprise`, `dsh-app verify --production`, `dsh-app diagnose knowledge|knowledge-access` and `dsh-app init enterprise` now dynamically load `@yuhangwu97/dsh-app-studio` and fail with `NOT_CONFIGURED` plus an install hint when it is missing. `doctor`, `dev`, `test`, `migrate`, `add ...`, `plugins ...`, `pilot` and the other `init` templates need only core. [Studio package](docs/studio-package.md#cli-commands-that-require-studio)
- **Version bump and release:** repository version is `0.12.0` (`package.json`, `package-lock.json`, `studio/package.json`, `plugin-kit/package.json`, `clients/browser/package.json`, `clients/python/pyproject.toml` and the OpenAPI JSON files in `docs/`). `0.12.0` is the current release for all four packages: `@yuhangwu97/dsh-app-sdk`, `@yuhangwu97/dsh-app-studio`, `@yuhangwu97/dsh-app-plugin-kit` and `@yuhangwu97/dsh-app-client`. The core is published on npm; the three companion packages are available from the matching GitHub Release pending first npm publication. `0.11.0` remains available as a superseded release; see [Migration 0.12 → 1.0](docs/migration-0.12-to-1.0.md).

---

## [0.11.0] - 2026-12-20

This release rolls up all changes developed for v0.9.0, v0.10.0, and v0.11.0. **Upgrade** the Node.js 24.9+ gateway with `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.11.0`. Frontends can install the [standalone browser client v0.11.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.11.0/yuhangwu97-dsh-app-client-0.11.0.tgz) or keep the SDK’s `/client` import. [Client installation](docs/client-compatibility.md#choose-a-runtime)

**Upgrade** Go and Python task clients with the gateway from the same `v0.11.0` commit and mount `POST /v1/tasks` explicitly.

**Studio upgrade** Pause submissions, drain the old queue with the previous workers, and reconcile unresolved jobs before upgrading. Old queue bindings and workflow checkpoints may no longer validate. For a failed or uncertain dispatch, reconcile the original request ID against the run, downstream receipt and provider bill. Do not resubmit the request. [Rollout checklist](docs/sdk-rollout.md)

**升级说明**　本版本汇总发布 v0.9.0–v0.11.0 全部企业级能力：企业模型网关与动态供应商管理、模型盲评与智能备用路由、版本化 Prompt 与回归评测、应用可观测中心、可视化 OpenAPI / HTTP 连接器与原子回滚、多宿主审批协调、模型成本与外部回执对账，以及 Go / Python 后台任务、多语言会话表单卡片与审批待办客户端。升级前请先排空并核对旧 Studio 队列。

### Added

- Coordinate multi-host approvals, reconcile model costs, and verify external receipts across TypeScript, Go, and Python clients.
- Visually design OpenAPI and HTTP actions, publish scoped connector lists with atomic version rollback, and expose approved writes, receipts, and DSH catalog APIs.

- Manage named, versioned Prompts and apply a selected version to an Agent draft. Use the existing app canary, promotion and rollback workflow to release the change. [Prompt management](docs/prompt-center.zh-CN.md)
- Compare Prompt versions with a fixed de-identified dataset and deterministic scoring rules. Each batch requires manual confirmation or an explicit authorized API request. Regression and blind evaluation share a history of the latest 20 batches. Release decisions stay in the manual publishing workflow. [Prompt regression evaluation](docs/regressions.zh-CN.md)
- Inspect individual runs and model and tool node receipts in the App Observability Center. Review latency and usage, check cost estimates against applicable rates, and compare run metrics by published version. Gaps in historical data are marked. [App observability](docs/app-observability.zh-CN.md)
- The Studio model evaluation center runs the same samples across routes, supports blind scoring, and compares quality and cost. [Model evaluation](docs/model-evaluation.zh-CN.md)
- Smart routing supports configurable fallback routes per app.
- Set `approvals.router.planRoute` to declare the planning trigger and keep target actions private to the host. Legacy replenishment routers that only supply `plan` keep the implicit `replenishStock` trigger. [Approval router guide](docs/tool-approval.md#由宿主规划待审批操作)
- Go and Python (`Client` and `AsyncDshClient`) can submit, check, cancel, and read background task results. Save the original `taskId` before submitting and use it to check status after a disconnect. [Task client guide](docs/task-client.en.md#go-and-python-http-clients)
- Run an agent in-process with a trusted host model adapter using `protocol: 'host'`. The SDK dispatches registered tools and records their receipts. [Host runtime](docs/host-runtime.md)
- Go and Python clients support all six conversation actions (`list`, `read`, `send`, `answer`, `cancel`, `review`), dynamic forms and opt-in business cards. [Conversation clients](docs/client-compatibility.md#conversations-and-cards)
- Inbox writes can use `expectedRevision` to target the snapshot shown to the reviewer. Go and Python can reload the original approval and reconcile an uncertain dispatch. [Approval inbox](docs/inbox.en.md)
- Bind versioned knowledge sources to specific applications. Recheck protected evidence before delivering synchronous answers and when restoring conversation or task results. [Application knowledge sources](docs/app-presets.md#引用已授权的知识源和模型)
- Studio can reserve budget per model node and reconcile actual charges. Shared OIDC state supports login and session revocation across replicas. [Studio budgets](docs/studio-budget.zh-CN.md) · [Shared identity](docs/shared-sso.zh-CN.md)
- The enterprise model gateway adds native non-streaming text routes for Claude (`anthropic`) and Gemini (`gemini`), and a fixed Zhipu (`zhipu`) preset. Qwen uses only the OpenAI-compatible `openai` route. [Enterprise model gateway](docs/model-gateway.md)
- Tenant administrators can enable or disable registered routes, assign an allowed route per app or let the app inherit the tenant default. Changes use the current console `version` and record the actor and affected app or route in the audit log. [Model routing and cost](docs/model-center.md#instanceapply)
- When the deployment operator enables model management, tenant administrators can maintain dynamic vendors and models, rotate upstream API keys and probe enabled dynamic routes. [Enterprise model management](docs/model-center.md#enable-model-management) · [企业模型管理](docs/model-center.zh-CN.md#启用模型管理)
- Estimate model costs from manual token inputs or comparable usage records at current route rates, review recent probe history, and preview affected apps and republishing reminders before applying route changes. [Model management candidate features](docs/model-center.md#v090-candidate-features) · [模型管理候选功能](docs/model-center.zh-CN.md#v090-候选功能)

### Changed

- Dify and RAGFlow adapters can use optional `reloadPassages` to revalidate all evidence by passage ID. Omit it to replay the original search where the query is available. [RAG adapter guide](docs/rag.md#reload-evidence-by-id)
- Plugin-free `createAgent().run()` checks the full tool inventory before forwarding the first model request, saving a separate Harness probe. It still waits for any already-started `ready()` probe. [Load guide](docs/app-load.md#本机采样记录)
- Studio queue jobs bind to the effective release and, for flows using a registered model route, to that route and its version at submission. Affected jobs cannot dispatch under a changed binding. Route changes also invalidate affected workflow checkpoints. [Queue](docs/queue.md) · [Model routing and cost](docs/model-center.md#instanceapply)
- `createAgent()` with `protocol: 'host'` rechecks configured access before returning a result, within the run deadline. [Agent API](docs/agent-api.md)
- `/v1/conversations` request bodies and serialized conversation snapshots are each limited to 512 KiB. [Conversation HTTP contract](docs/conversations.openapi.json)

---

## [0.8.0] - 2026-12-19

**Upgrade** the Node.js 24.9+ gateway with `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.8.0`. Frontends can install the [standalone browser client v0.8.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0/yuhangwu97-dsh-app-client-0.8.0.tgz) or keep the SDK’s `/client` import. Existing synchronous `createApp` calls, HTTP v1, and v0.7.0 `office` presets remain compatible.

**升级说明**　新增连接器路径/字段映射（`defineConnector` 与 `dsh-app add business`）、六大业务领域模板与 `features` 组合、目录员工身份与角色核验、两级审批智能库存补货（`dsh-app init replenishment`）以及 React / Vue 审批待办中心（Inbox）。

### Added

- [Connector mappings](docs/connector-mapping.en.md) adapt existing service paths and fields with `defineConnector` and the `dsh-app add business` CLI.
- [Domain templates](docs/business-templates.en.md) scaffold HR, finance, inventory, procurement, sales and service agents. Combine domains in `createApp` using `features`.
- [Office identity](docs/office-identity.en.md) binds employee identifiers and verifies roles and resource access against the current directory.
- [Replenishment](docs/replenishment.en.md) connects warehouse transfers, quotes, budgets, two-stage purchase approval and receipt recovery in one example.
- [Approval inbox](docs/inbox.en.md) adds reviewer and applicant views for React and Vue.

### Fixed

- Exposed office identity and inbox types through SDK layer entrypoints (`@yuhangwu97/dsh-app-sdk/contracts`, `/governance`, `/gateway`).

## [0.7.0] - 2026-12-19

**Upgrade** the Node.js 24.9+ gateway with `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.7.0`. Frontends can install the [standalone browser client v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.7.0/yuhangwu97-dsh-app-client-0.7.0.tgz) or keep the SDK’s `/client` import. The new business integrations run on the server. Existing synchronous `createApp` calls and HTTP v1 remain compatible.

**升级说明**　通过 [办公智能体](docs/business.md) 将人事、财务、库存、采购、销售和工单接入同一个应用。新增 8 个查询和 7 个需要另一人审批的写操作。既有知识检索、记忆、扩展、长任务、会话恢复和 React / Vue 聊天组件可按需复用。示例使用本机模拟服务，正式接入时由宿主提供身份、授权、业务校验和持久化回执。

### Added

- The `office` preset and `business` option connect 8 queries and 7 approval-backed writes across HR, finance, inventory, procurement, sales and support in one `createApp` call.
- Choose a shared gateway or adapt existing services with `businessTools` and `businessHttp`. Select operations explicitly, return only authorized fields and reconcile lost replies with the original idempotency key.
- Inspect contracts with `dsh-app business inventory --json` or `listBusinessOperations`. Generate a runnable project with `dsh-app init office ./travel-agent`. Try the [department approvals and after-sales examples](docs/business.en.md) with synthetic data.

## [0.6.0] - 2026-12-19

**Upgrade** the Node.js 24.9+ gateway with `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.6.0`. Use the [standalone browser client v0.6.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.6.0/yuhangwu97-dsh-app-client-0.6.0.tgz) or keep the SDK’s `/client` import. Enable `conversations` on the gateway and `persist` with a stable `thread` on the chat component. Existing synchronous `createApp` calls and HTTP v1 remain compatible. The Go module stays at v0.4.0 and Python v0.6.0 is available from source only.

**升级说明**　主包和轻量客户端配套使用 v0.6.0。[订单退款示例](docs/refund.md)将统一预设入口、主动追问与动态表单、会话恢复、审批回执和 OpenAPI 生成的 React / Vue 组件串在一起。受保护的历史记录需逐轮复验权限。跨进程恢复依赖持久化存储，写入响应丢失时应按原单核对回执。

### Added

- Preset applications can share extensions, storage, tasks, conversations and a Node handler with coordinated shutdown.
- Foreground tools and optional Harness questions can request validated input. React and Vue support forms and host-managed file references.
- Added opt-in conversation history, recent threads, reattachment after reload and cancellation through `POST /v1/conversations`.
- Owner reads follow tool approvals and task receipts. A separate reviewer can approve, reject or reconcile the original request.
- `dsh-app add openapi --ui` generates typed React and Vue cards, tables and confirmation forms. The [refund example](docs/refund.en.md) connects all five additions with a simulated ledger.

## [0.5.0] - 2026-12-19

**Upgrade** the Node.js server with `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.5.0`. Frontends can install `@yuhangwu97/dsh-app-client@0.5.0` independently. Existing synchronous `createApp` calls, HTTP v1 and SDK subpath imports remain compatible. Go keeps its v0.4.0 module tag. Python is available from v0.5.0 source with no PyPI release.

**升级说明**　服务端和前端分别安装对应的 v0.5.0 包。已有项目可继续使用原导入。只有配置[应用预设](docs/app-presets.md)时才需等待 `createApp` 返回。前端可选用[独立轻量客户端](docs/light-client.md)，按需接入[任务恢复](docs/task-client.md)和[业务卡片](docs/chat-ui.md#业务卡片)。[OpenAPI 向导](docs/openapi-tools.md#openapi-接入向导)只生成只读 GET 工具。

### Added

- [Standalone client](docs/light-client.en.md) with zero runtime dependencies, JSON and SSE support, and the shared `/client` and `/vercel` entry points.
- [Seven app presets](docs/app-presets.en.md) with optional local Markdown, selected Skills and memory.
- [OpenAPI wizard](docs/openapi-tools.en.md) to generate read-only GET tools, field projections and TypeScript declarations.
- [Task recovery](docs/task-client.en.md) with `useDshTask` for React and Vue. Resume by task ID after reload, read the authorized result or cancel.
- [React and Vue business cards](docs/chat-ui.en.md#business-cards) rendered by local components using fields approved by the host.

## [0.4.0] - 2026-12-18

**Upgrade** with `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.4.0` on Node.js 24.9+. Explicit application modes, the composed HTTP v1 contract and manual task processing remain available. Scheduling is opt-in. For persistent recovery, configure shared storage and an idempotent delivery handler.

**升级说明**　原有 `createApp` 调用、手动任务和 HTTP v1 客户端可继续使用。通过 [扩展加载](docs/app-extensions.md) 接入工具，在 [本地调试器](docs/dev-tools.md) 检查执行过程，使用 [React 或 Vue](docs/chat-ui.md) 对接页面。启用 [自动调度](docs/app-worker.md) 前请配置幂等交付和回执核对。参见 [压测采样](docs/app-load.md) 与 [真实模型联调](docs/app-live.md) 的适用范围。

### Added

- [Optional automatic task scheduling](docs/app-worker.en.md) with atomic claims, lease renewal, bounded read-only retries, receipt reconciliation and graceful shutdown. Manual tasks keep their existing contract.
- [Bounded gateway load sampling](docs/app-load.en.md) and [live model validation](docs/app-live.en.md) with sanitized local evidence.
- [Extension loading](docs/app-extensions.en.md) for reviewed DSH packages, manifests, Skills and host tools.
- [React and Vue chat views and hooks](docs/chat-ui.en.md) on the existing client entry, plus a [loopback debugger](docs/dev-tools.en.md) via `dsh-app dev`.
- [Per-turn context budgets, claimable tasks and evaluation comparisons](docs/app-production.en.md). In-memory Markdown ranking retains only the requested number of candidates.
- [Go and Python composed clients](docs/client-compatibility.md) with JSON and SSE, including Python asyncio. The composed handler advertises HTTP contract major 1 independently of package releases.

### Fixed

- The web starter serves the browser client’s local module dependencies.

---

## [0.3.0] - 2026-12-18

### Added

- [Composed applications](docs/composed-app.md) with optional inline Markdown, memory, tools, Skills and plugins. Omit `mode` to use `run`, Zod-typed `generate`, `stream`, `streamText` and server-side `resume`. Explicit modes are unchanged.
- [OpenAPI 3.0/3.1 tools](docs/openapi-tools.md) for selected GET operations and explicitly approved JSON POSTs, including field projection and host authorization.
- [Tool approvals](docs/tool-approval.md) with durable decisions, idempotency keys and receipt reconciliation.
- A dedicated [composed HTTP/SSE route](docs/composed.openapi.json), browser client mode `app`, [unified events and opt-in public text previews](docs/runtime-events.md).

### Fixed

- Re-exported `createApp` and composed app types from `@yuhangwu97/dsh-app-sdk/gateway` so all root exports remain reachable from modular layer subpaths.

---

## [0.2.0] - 2026-12-18

### Added

- [One-operation apps](docs/app.md) via `@yuhangwu97/dsh-app-sdk/app` (`createApp`), zero-dependency Fetch/SSE browser client via `@yuhangwu97/dsh-app-sdk/client` (`createClient`, `ClientError`), and optional Vercel AI SDK `useChat` transport via `@yuhangwu97/dsh-app-sdk/vercel` (`createDshTransport`). Existing v1 requests, replies and package entrypoints remain available.
- Full pure-stdlib **in-process SDKs** for **Go 1.22+** (`NewTool`, `NewAgent`, `MarkdownKnowledge`, `AskKnowledge`, `NewDurableWorkflow`, `StartDSHBridge`) and **Python 3.10+** (`tool`, `create_agent`, `markdown_knowledge`, `ask_knowledge`, `durable_workflow`, `DSHBridgeServer`, sync & `asyncio`), 100% backwards-compatible with existing HTTP gateway clients.
- CLI starters `init web` and `init returns` demonstrate cited browser answers and lost-response reconciliation. Knowledge and support starters now share the app facade.
- Go `AskQuestion` and synchronous/asynchronous Python `ask_question` delegate to the existing gateway operation.
- Expanded the docs site `/articles/` section from 3 to 9 bilingual code-backed engineering deep-dives.

### Fixed

- In-process Go and Python adapters reject explicit truncated, filtered and inconsistent model completions before dispatching tools. Older providers omitting completion reasons remain compatible.

### Changed

- Focused the multi-language SDK lineup on **TypeScript, Go, and Python** (plus OpenAPI 3.1 HTTP), with all three languages supporting both in-process execution and the multi-tenant HTTP/SSE gateway.

### Removed

- Removed Java 17 / Spring Boot client (`clients/java`), starter (`site/starters/Main.java`), Maven release checks, and Java documentation/site pages.

---

## [0.1.0] - 2026-12-18

Published [`@yuhangwu97/dsh-app-sdk@0.1.0`](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.1.0) (`dist-tags.latest = 0.1.0`) on npm, GitHub Release [`v0.1.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0) (commit `c08d1f89`), and Go module tag `clients/go/v0.1.0`. Python and Java 17 clients remain available via GitHub Releases archives or source builds.

### Added

- [Document import](docs/library-import.md) for PDF, DOCX and XLSX, passage diffs, incremental embedding reuse and optional local reranking.
- [Workflow controls](docs/flow-controls.md) for field mapping, grouped conditions, fallback routes and human review.
- [Connector marketplace](docs/connector-market.md) with six read-only adapters and tenant approval and revocation.
- [Observability center](docs/operations.md) with app filters, latency percentiles, request traces and usage coverage.
- [Durable task queue](docs/queue.md) with leased claims, checkpoint reconciliation, bounded retries and dead-letter handling.

- [Library retrieval](docs/vectors.md) with keyword, vector and hybrid ranking, per-reader filtering and optional remote embeddings.
- [Published workflow checkpoints](docs/recovery.md) with encrypted intermediate results, explicit resume and an unresolved-call lock.
- [Scheduled applications](docs/schedules.md) with per-tenant interval and daily jobs, authorization checks and execution receipts.
- [Signed webhooks](docs/webhooks.md) for inbound app triggers and outbound status notifications with bounded retries.

- [Enterprise SSO](docs/sso.md) with separate OIDC clients for administrators and employees.
- [Application API keys](docs/api-keys.md) with tenant, app and member scopes, rotation, revocation and audit records.
- [Model gateway](docs/model-gateway.md) for DeepSeek and OpenAI-compatible providers, including app restrictions, concurrency, timeouts and usage receipts.
- Stable npm release support for `latest`. Generated applications retain the runtime used to create them.

- [Versioned plugin management](docs/extensions.md) for reviewed releases, including installation, upgrades, locks and removal.
- [Tenant document library](docs/library.md) with file import, passage previews, reader restrictions and search inspection.
- [Agent teams and run history](docs/runs.md) with shared inputs, role assignments, coordinated output and read-only replay of step timings and error codes.
- [Private templates](docs/exchange.md) with JSON import, checksums and sharing across designated tenants.
- [Docker deployment](docs/studio-deploy.md) with a configuration wizard and commands to start and stop a persistent installation.
- Bounded Agent loops, inline subflows and retrieval error routes with limited retries on busy reads.
- Per-member canaries, promotion, cancellation and rollback from ten previous production snapshots.
- [Enterprise provisioning](docs/onboarding.md), a minimal PostgreSQL console schema, session resolvers and a department directory.
- [Model routing and usage](docs/model-center.md) with tenant-specific provider selection and per-step cost estimates.
- [Freeform Agent canvas](docs/studio.md) with saved layouts, conditional routing, parallel joins and two new templates. Existing sequential flows remain supported.
- [Employee pages and API](docs/publishing.md), an origin allowlist for embeds, a release center, and tenant controls for active seats, apps, budgets and suspension.

- [Enterprise app studio](docs/studio.md) with a template market, visual workflow editor, tenant-scoped plugin approvals and server-side published execution. Start with `dsh-app console --studio`.

- `init enterprise` creates a local workbench with a customizable DeepSeek Harness frontend, handbook search and optional live answers, agents and scoped tools.
- Installed DSH packages with restricted manifest exports can be resolved from their reviewed ESM entry. See [the example manifest](examples/installed-plugins.json).
- npm-only archive checks and a downloadable main build with checksums and a source revision.

- [Approved plugins](docs/community.md#limit-a-shared-manifest-to-approved-plugins) — `loadApprovedPlugins` selects installed tool plugins from a reviewed manifest by exact npm version or GitHub commit and complete tool list. Available from the root and runtime exports on `main`.
- **Automated CI Layer & Acyclicity Gate:** Added zero-dependency architecture verification guard [`scripts/check-layers.mjs`](scripts/check-layers.mjs) (`npm run check:layers`) with unit tests ([`test/layers.test.mjs`](test/layers.test.mjs)) and wired it into [`.github/workflows/sdk.yml`](.github/workflows/sdk.yml), enforcing strict 5-layer boundaries, entrypoint isolation, and zero runtime or type-only circular dependencies across all 89 `src/` modules.
- **Open-Source Governance & Architecture Docs:** Added [`SECURITY.md`](SECURITY.md) (threat model, SDK-enforced boundaries vs deployment responsibilities, private disclosure SLA), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md), [`CHANGELOG.md`](CHANGELOG.md), bilingual Architecture & ADRs ([`docs/architecture.md`](docs/architecture.md)), and structured GitHub Issue/PR templates under `.github/`.
- **Modular Subpath Exports:** Shipped layer-aligned `package.json` subpath exports (`./contracts`, `./runtime`, `./orchestration`, `./knowledge`, `./connectors`, `./governance`, `./gateway`, `./postgres`, `./tooling`) alongside backwards-compatible `.`, `./testing`, and `./native` entrypoints, plus configurable OpenAI-compatible model context/token limits.
- **Production Observability & Operational Probes:** Shipped opt-in `/healthz`, `/readyz`, and `/metrics` endpoints, `X-Request-Id` correlation headers, and zero-dependency OpenTelemetry OTLP/JSON trace sink and Prometheus metrics collector.
- The bilingual homepage now searches the pinned DSH plugin catalog and opens the selected source and language in the starter generator. The README walks through a local order lookup and a community calculator.

### Changed

- **5-Layer Architecture Refactor:** Reorganized `src/` from a flat layout into five strict unidirectional layers (`L0 contracts` -> `L1 runtime` -> `L2 orchestration / knowledge / connectors` -> `L3 governance / gateway` -> `L4 tooling`) with four root entrypoints (`src/index.ts`, `src/testing.ts`, `src/native.ts`, `src/cli.ts`), preserving public API backwards compatibility while eliminating flat source clutter.

### Fixed

- Generated batch projects import the pinned SDK’s public `checkPluginBatch` API. Building the documentation no longer requires the SDK checkout’s runtime dependencies.

---

## [0.1.0-dev.11] - 2026-12-16

### Added

- **Tenant Admin Console & Six Production Checks:** Added loopback enterprise admin console (`dsh-app console`) and opt-in `verify --production` suite covering `directory`, `externalKnowledge`, `liveModel`, `billing`, `restore`, and `sustainedLoad` ([`docs/console.md`](docs/console.md), [`docs/production.md`](docs/production.md)).
- **Enterprise Verification & Industry Pilots:** Added `dsh-app verify --enterprise` with standalone JSON/HTML reports, nine read-only industry pilot scenarios (`dsh-app pilot`), and the `pilot-finance` application template ([`docs/verification.md`](docs/verification.md), [`docs/pilots.md`](docs/pilots.md)).
- **Enterprise Governance & Read Connectors:** Added organization grant enforcement, append-only audit journal, knowledge governance, spend budgets, tenant usage/cost threshold monitoring, and read-only connectors for OpenAPI, Feishu, Gitea, and PostgreSQL views ([`docs/organization.md`](docs/organization.md), [`docs/audit.md`](docs/audit.md), [`docs/budget.md`](docs/budget.md), [`docs/governance.md`](docs/governance.md), [`docs/connectors.md`](docs/connectors.md)).
- **Mid-Flight OAuth / Scope Revalidation:** Added Bearer scope and directory membership revalidation at gateway access checks, backed by loopback OAuth token issuance and mid-request revocation tests ([`docs/enterprise-identity.md`](docs/enterprise-identity.md)).
- **Citation-Verified Answer Validation:** Added host `validateAnswer` policy checks and passage reload-by-ID verification (`assertSources`) across every seen passage before answer delivery ([`docs/answer-validation.md`](docs/answer-validation.md)).
- **Resumable Document Sync Batches:** Added persisted server-side batch progress, cross-restart resumption, and opt-in partial conflict receipts for document ingestion ([`docs/sync.md`](docs/sync.md)).
- **Optional ACL-Aware PostgreSQL Lexical Index:** Added `postgresKeywordIndex` offline migration and `keywordIndex: true` query mode for selective keyword search at scale while retaining row-level ACL enforcement ([`docs/knowledge-scale.md`](docs/knowledge-scale.md)).
- **Container Isolation & CI Regression Gates:** Added two-tenant Linux container isolation verification (`scripts/isolation.mjs`, [`docs/isolation-check.md`](docs/isolation-check.md)) and GitHub Actions CI running disposable two-cluster PostgreSQL recovery, local OAuth revocation, and packed consumer smoke tests ([`.github/workflows/sdk.yml`](.github/workflows/sdk.yml)).
- **Bilingual GitHub Pages & Interactive Developer Tools:** Published bilingual documentation and browser-based tools for plugin starters, workflow builder (4-language export), app templates, batch plugin compatibility, acceptance viewer, pilot catalog, knowledge test lab, and private deployment kit.

### Fixed

- **Durable Workflow Ambiguous Failure Handling:** Held uncertain step failures in `running` state when `reconcileOnError: true` is configured, requiring explicit operator reconciliation via `readReceipt` before retry; allowed over-limit approval rejections and receipt-based recovery of stranded claims ([`docs/durable.md`](docs/durable.md)).
- **Inline Tool Inventory Verification:** Verified scoped tool inventories inline on the first model turn for plugin-free runs.
- **Reproducible Preview Installation:** Pinned generated preview applications to their generating SDK build and separated GitHub preview archive instructions from pending npm publication ([`docs/distribution.md`](docs/distribution.md)).

---

## [0.1.0-dev.10] - 2026-12-13

### Added

- Complete end-to-end enterprise support agent workflow demo (`examples/service-team.mjs`) combining parallel policy retrieval, order lookup, calculator plugin execution, and cited draft generation.

### Fixed

- Fixed community plugin CLI preview commands and output formatting.

---

## [0.1.0-dev.9] - 2026-12-13

### Added

- Adapter-free DSH community plugin discovery, pinned installation (`--dry-run` / `--trust`), manifest restoration (`plugins restore`), tool schema introspection, and direct invocation (`dsh-app plugins call`) ([`docs/community.md`](docs/community.md)).

---

## [0.1.0-dev.8] - 2026-12-13

### Added

- General DSH agent runtime with native DSH plugin loading, RAG connectors (Dify, RAGFlow), Agent Skills loading, and MCP tool integration ([`docs/rag.md`](docs/rag.md), [`docs/skills.md`](docs/skills.md), [`docs/mcp.md`](docs/mcp.md)).

---

## [0.1.0-dev.7] - 2026-12-12

### Added

- Multi-language workflow support across TypeScript/Node.js, Go, Python, and Java 17 / Spring Boot (removed in [0.2.0]), plus starter enterprise application templates ([`clients/go/README.md`](clients/go/README.md), [`clients/python/README.md`](clients/python/README.md)).

[Unreleased]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.12.0...HEAD
[0.7.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0-dev.11...v0.1.0
[0.1.0-dev.11]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0-dev.10...v0.1.0-dev.11
[0.1.0-dev.10]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0-dev.9...v0.1.0-dev.10
[0.1.0-dev.9]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0-dev.8...v0.1.0-dev.9
[0.1.0-dev.8]: https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0-dev.7...v0.1.0-dev.8
[0.1.0-dev.7]: https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.7
