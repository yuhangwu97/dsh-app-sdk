# Migrating from 0.12 to 0.13

**Release status:** `0.13.0` is **released** (tag `v0.13.0`, GitHub Release; core SDK 0.13.0 on npm; five companion packages client/Studio/plugin-kit/runtime-dsh/guardrails first npm publication pending). The previous npm release was **`0.12.0`** at the time of writing. Do not install `@yuhangwu97/dsh-app-sdk@0.13.0` or the new companion packages until they are on npm or in a verified release archive. This guide describes the migration for the release that includes the DSH runtime split and the guardrails package; at the time of writing those are on `main` Unreleased, while the `0.13.0` release-candidate branch predates the split and contains only four packages. **Check the final release notes and package list before upgrading.** This is separate from the future [0.12 to 1.0 migration](migration-0.12-to-1.0.md).

Related: [Changelog](../CHANGELOG.md) · [Distribution](distribution.md) · [Size budget](size-budget.md) · [DSH runtime package](../dsh-runtime/README.md) · [Guardrails package](guardrails-package.md) · [Testing](testing.md) · [Tool approval](tool-approval.md) · [Connector mapping](connector-mapping.md) · [Template convergence](template-convergence.md) · [ERP tutorial](erp-integration-30min.md) · [Rollout checklist](sdk-rollout.md)

## 1. Before you start

- Confirm the version: `npm view @yuhangwu97/dsh-app-sdk version` is **`0.13.0`** (core SDK published); companion packages are first-publish pending (use GitHub Release v0.13.0 tarballs). Do not use a tag/branch name as an install version.
- Read the `0.13.0` release notes, `CHANGELOG.md` and this page. Verify the six-package list, `SHA256SUMS`, and whether the artifact includes the DSH runtime split and the guardrails package. The `0.13.0` release-candidate branch may be older than `main`; if so, the split/new packages are not in that branch. Use a release that includes them, or wait until the branch is refreshed.
- Back up `package.json`, the lockfile, tenant state, checkpoints and receipts; plan a pause/drain/reconcile window as in the [rollout checklist](sdk-rollout.md). Do not upgrade only one component of a running gateway/Studio/clients set.
- Use Node.js 22+ for core/host-only use; DSH mode requires the DSH 0.3 engine range **`^24.22.3 || >=26.13.1`** (Node 25 is unsupported). `npm ci` requires npm 11 (`packageManager: npm@11.21.3`; on Node 22 use `npx --yes npm@11.21.3 ci` locally). Install with `--ignore-scripts` unless you have audited package scripts.

## 2. Install matrix: 0.12.0 vs 0.13.0

| Package | 0.12.0 (published) | 0.13.0 / `main` Unreleased |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` (core) | Includes optional `@deepseek-ai/*` DSH dependencies (0.2.2-rc.5); published on npm | Core no longer includes `@deepseek-ai/*`; host/no-DSH install is lean; `0.13.0` not published yet |
| `@yuhangwu97/dsh-app-runtime-dsh` | Does not exist | New **0.13.0** opt-in DSH runtime: eight pinned `@deepseek-ai/*@0.3.0-rc.4` packages; required for DSH mode, plugins, capability DSH worker; not published yet |
| `@yuhangwu97/dsh-app-guardrails` | Does not exist | New **0.13.0** independent kernel + MCP proxy + adapters (no DSH/core dependency); not published yet |
| `@yuhangwu97/dsh-app-studio` | 0.12.0 via GitHub Release archive (npm first publication pending) | Matching 0.13.0 when published; verify the release notes |
| `@yuhangwu97/dsh-app-plugin-kit` | 0.12.0 via GitHub Release archive | Matching 0.13.0 when published |
| `@yuhangwu97/dsh-app-client` | 0.12.0 via GitHub Release archive | Matching 0.13.0 when published |

### After the 0.13.0 packages are published

```sh
# Host-only / no-DSH core (Node 22+)
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0

# DSH mode: add the runtime package (Node ^24.22.3 || >=26.13.1)
npm install --save-exact --ignore-scripts \
  @yuhangwu97/dsh-app-sdk@0.13.0 @yuhangwu97/dsh-app-runtime-dsh@0.13.0

# Optional independent guardrails package
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-guardrails@0.13.0

# Studio / plugin-kit / browser client: use the matching 0.13.0 archives/packages
```

If the 0.13.0 artifact you are installing does **not** include the DSH runtime split, do not install `@yuhangwu97/dsh-app-runtime-dsh` from a guessed version; use the core's documented DSH option for that release or wait for the release that includes the split. The `0.13.0` release-candidate branch predates the split. Do not mix a 0.13.0 core with a 0.12.0 Studio/plugin-kit/client unless the package metadata says the exact dependency matches.

### DSH mode behavior

- Core-only/host mode works without DSH. DSH mode, DSH plugins and the capability DSH worker need `@yuhangwu97/dsh-app-runtime-dsh`; without it the SDK fails closed with `NOT_CONFIGURED` and the message `Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh`.
- Generated `general` and `enterprise` templates declare `optionalDependencies: { "@yuhangwu97/dsh-app-runtime-dsh": "0.13.0" }`; host-only templates (including `procurement-feishu`) do not.
- `dsh-app doctor` reports the runtime/profile; `dsh-app plugins`/DSH probes need the runtime.
- Size budgets (measured 2026-12-24, Node 24.24.0/npm 11.21.3, macOS arm64, `du -sk`): **core-only ≤30 MiB** (29.4 MiB / 30 packages; 0 `@deepseek-ai`); **DSH mode ≤750 MiB** (748.5 MiB / 670 packages; 390 `@deepseek-ai` dirs). The earlier **<15 MiB** target is **not adopted** for the default core: the 13.05 MiB cut loses default MCP/tar/ajv/yaml features; adding back an MCP adapter returns ~21.6 MiB. DSH mode is intentionally large. See [Size budget](size-budget.md); `node scripts/core-size.mjs [--measure <node_modules>]` is an optional release gate.

## 3. `scripted()` is now a HostModel

- Recommended: `model: scripted(...)` — returns a `HostModel` (`protocol: 'host'`, `name: 'scripted'`), so the agent/app runs without DSH. `createAgent`/`createApp` accept it; no model key or DSH runtime is needed.
- Legacy wrapper `model: { script: scripted(...) }` is still accepted via `parseHostModel`; it keeps working, but migrate to `model: scripted(...)`.
- A raw `{ script: fn }` remains the **DSH** path (it needs the DSH runtime package); do not assume it is host-mode.
- Behavior: steps are indexed by `results.length`; steps beyond the list return `'No more scripted steps'`; an undeclared tool under host/scripted returns `UNEXPECTED_TOOL` (raw DSH scripted keeps `TOOL_FAILED`); a direct HostModel combined with DSH plugins is `INVALID_INPUT`; a `createAgent` wrapper with plugins keeps the DSH legacy path. The trace model label is `script`. See [Testing](testing.md), `docs/agent-api.md` and `docs/agent-guide.md`.

Migration: change `model: { script: scripted(...) }` to `model: scripted(...)` in tests/examples; if you need DSH plugins, keep the DSH path and install the runtime package.

## 4. Business idempotency keys

- **Tool `approval.idempotencyKey`** (direct/conditional writes): `(input, who) => string | Promise<string>`; non-empty ≤256 chars, first `[A-Za-z0-9]`, rest `[A-Za-z0-9._:@/#+-]`; invalid declaration/return/throw → `INVALID_INPUT`, no execute. Direct writes derive `sha256(['business', tenant, scope, tool, businessKey])` and a UUID-shaped run ID. Same business key retry writes once; different business keys with the same args write separately.
- **Connector `idempotencyKey`** on `defineConnector`/`businessTools`/`businessBindings`: top-level `required`/`idempotencyKey`, or nested `approval: { required, idempotencyKey }`; do not specify the same option in both forms. `required` defaults `true`; `idempotencyKey` is used only when `required` is `false` or the predicate returns `false` (direct conditional write). The approval path keeps its durable run key; the callback is validated but not called. Invalid config/callback → `INVALID_INPUT`. `procurement-feishu` passes `idempotencyKey: ({ quoteId }) => quoteId`; its default `required` stays `true`, so its approval flow and demo output are unchanged.
- **Approval path** still uses the durable approval workflow key (tenant/workflow/version/runId/owner/step); `approval.idempotencyKey` is not used for suspended approvals. There is **no cross-run business-key dedupe** for suspended approval runs; the downstream ERP must deduplicate on `Idempotency-Key`.
- **Legacy fallback:** a direct write without `idempotencyKey`/`approval.idempotencyKey` keeps the args-hash fallback and emits `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` once per (scope, tool) in development (`NODE_ENV !== 'production'`); production is silent. Two legitimate same-args writes can merge; add a stable business key.
- **Migration action:** add a business key (for example `input.orderId`/`input.quoteId`) to every direct/conditional write; for a custom `tool()` use `approval.idempotencyKey`; for connectors use `idempotencyKey` or `approval.idempotencyKey`; do not rely on the args-hash fallback in production; keep the approval flow and receipt semantics. See [Tool approval](tool-approval.md), [Connector mapping](connector-mapping.md) and the [ERP tutorial](erp-integration-30min.md).

## 5. Template aliases and convergence

- `dsh-app init` accepts **25** names: 10 base + 6 domain + 9 pilots. Primary three: `replenishment`, `procurement-feishu`, `returns`; 22 secondary. No template is deleted in 0.13.0.
- **`approval` is a deprecated alias for `procurement-feishu`**: `dsh-app init approval <dir>` generates the **procurement-feishu** project and prints `Template "approval" is a deprecated alias for "procurement-feishu". Primary templates: replenishment, procurement-feishu, returns.` The old `examples/templates/approval.mjs` remains for compatibility/import tests; it is no longer what `init approval` generates.
- Any non-primary, non-alias name (for example `init office`) still generates, but prints `Template "office" is a secondary template; it still generates, but new projects should use a primary template: replenishment, procurement-feishu, returns.` Primary names are silent.
- `dsh-app init --help` and `dsh-app init <template> --help` return `{ ok: true, usage: TEMPLATE_INIT_USAGE }` (primary/alias/secondary list). `templateCatalog()`, `templateTier()`, `templateAlias()`, `TEMPLATE_ALIASES` and `PRIMARY_TEMPLATES` are exported from `/tooling`/source.
- **Migration action:** update scripts/docs/CI from `init approval` to `init procurement-feishu` (or another primary); do not rely on secondary names for new projects; update `examples/templates/README.md`'s `approval` row to alias → `procurement-feishu`; keep the old `.mjs` while tests import it. See [Template convergence](template-convergence.md). The `0.13.0` release-candidate branch predates some of this; verify the final CLI help/release notes.

## 6. New docs and new packages

- `@yuhangwu97/dsh-app-guardrails` (0.13.0, **not published yet**): independent write guardrail kernel + MCP approval proxy + adapters; no DSH/core dependency; own `GuardrailError` (26 codes, no 27th); MIT. Vercel AI SDK (`ai@7.1.20`) and LangGraph (`@langchain/langgraph@1.8.2`) verified offline; Mastra/Dify structural only; MCP annotations untrusted. **New P0 modules in the tree at the time of writing:** approval inbox (`guardrails/src/inbox.ts`: multi-level chains, SoD/delegation/escalation, structural Feishu/DingTalk/WeCom/Slack/Teams/Email payloads; host `tick()`; no real credentials/network/UI), HTTP sidecar/OpenAPI gateway (`guardrails/src/http.ts`: `/v1/authorize|approve|execute|receipts|reconcile|audit`; auth fail-closed; not an IdP/TLS/rate limiter), audit export/SIEM adapters (`guardrails/src/audit-export.ts`: bounded JSON/CSV + structural Splunk HEC/Elastic/Teams; not WORM/durable), host-invoked reconcile worker (`guardrails/src/reconcile.ts`: `runOnce`, no timers), conformance suite (`guardrails/src/conformance.ts`: 14 checks; self-check, not certification), write recipes (`guardrails/src/recipes.ts`: contract skeletons, not verified against real ERP), and `argsHash` receipt binding (same key + different args fails `INVALID_INPUT`; legacy receipts replay). Package README/docs and the 21-test count may lag these additions; `test/guardrails-p0-ops.test.mjs` adds 8 tests (verify final count). See [Guardrails package](guardrails-package.md) and [Guardrails README](../guardrails/README.md).
- `@yuhangwu97/dsh-app-runtime-dsh` (0.13.0, **not published yet**): DSH runtime; eight `@deepseek-ai/*@0.3.0-rc.4` pins; no credentials/model settings inside; see [DSH runtime README](../dsh-runtime/README.md) and [DSH](dsh.md).
- New/updated docs: [threat model](threat-model.md), [external security review plan](security-review.md), [compliance mapping](compliance.md), [size budget](size-budget.md), [ERP tutorial](erp-integration-30min.md), [audit report sample](audit-report-sample.md), [design partners](design-partners.md), [design partner outreach](design-partner-outreach.md), [template convergence](template-convergence.md), [open-core](open-core.md), [write guardrail kernel](write-guardrail-kernel.md), [MCP approval proxy](mcp-approval-proxy.md). See [docs index](README.md); the 0.13.0 release-candidate branch might not contain all of them until it is refreshed.

## 7. Breaking changes and deprecation policy

- **DSH runtime split is the main install-breaking change for DSH mode:** a 0.12 host that relied on the core's optional `@deepseek-ai/*` dependencies must install `@yuhangwu97/dsh-app-runtime-dsh` (when the release includes the split) or DSH mode fails with `NOT_CONFIGURED`. Host-only mode becomes leaner; DSH mode grows (≤750 MiB). Check the release notes: the `0.13.0` candidate branch predates the split at the time of writing; do not assume the candidate includes it.
- **Node range:** DSH mode remains `^24.22.3 || >=26.13.1` (the DSH 0.3 engine range; Node 25 unsupported); host-only mode stays Node.js 22+. `0.12.0`'s DSH pin was 0.2.2-rc.5; the Unreleased runtime pins 0.3.0-rc.4. Do not mix Node/runtime versions.
- **Deprecations:** `approval` template alias (use `procurement-feishu`); secondary template warnings (still generate); legacy `model: { script: scripted(...) }` wrapper (use `model: scripted(...)`); args-hash fallback for direct writes (provide a business key). No template or MIT feature is removed in 0.13.0.
- **Additive changes:** `approval.idempotencyKey`, connector `idempotencyKey`, new `runtime-dsh`/`guardrails` packages, new docs, size budgets. Existing 0.12 approval, workflow, receipt, gateway, Studio and client surfaces remain compatible; the 0.12→1.0 root-entry/Studio import migration is a separate future guide.
- **Release-candidate status:** no 0.13.0 package is published at the time of writing; the npm core is 0.12.0; Studio/plugin-kit/client 0.12.0 are GitHub Release archives; the new packages are not published. Do not announce a release, tag, or "0.13.0 is out" until the release notes/read-back confirm it.

## 8. Upgrade checklist

- [ ] Confirm `npm view @yuhangwu97/dsh-app-sdk version` is `0.13.0` (or a later version that includes the split) and the release notes list the packages; otherwise stop and use `0.12.0`.
- [ ] Back up package files, lockfile, tenant state, checkpoints/receipts and audit watermarks; pause/drain/reconcile before upgrading (see [rollout checklist](sdk-rollout.md)).
- [ ] Choose host-only vs DSH mode; install core only or core + `@yuhangwu97/dsh-app-runtime-dsh`; install `@yuhangwu97/dsh-app-guardrails` only if needed; keep Studio/plugin-kit/client on matching versions.
- [ ] Verify Node/npm: Node 22+ host, `^24.22.3 || >=26.13.1` DSH, npm 11 `npm ci`; `--ignore-scripts`.
- [ ] Change `model: { script: scripted(...) }` to `model: scripted(...)`; keep raw `{ script }` only if you need DSH.
- [ ] Add business keys to direct/conditional writes (`approval.idempotencyKey` / connector `idempotencyKey`); keep the approval flow; test same-key retry and different-key same-args.
- [ ] Replace `init approval` with `init procurement-feishu`; handle secondary warnings; update docs/CI scripts; check `init --help`.
- [ ] Check size expectations (core ≤30 MiB; DSH ≤750 MiB); DSH mode needs the runtime package; do not chase a <15 MiB default.
- [ ] Verify `test:pack`, `check:layers`, `check:docs`, `core-size`, guardrails tests (`guardrails-package`, `guardrails-real-adapters`, new `guardrails-p0-ops`), `procurement-feishu` tests, `business-approval-idempotency` tests; run your own integration tests.
- [ ] Check the threat model/compliance docs; no certification/external review is claimed; report issues via `SECURITY.md`.
- [ ] After upgrade, re-run approval/receipt/reconcile/first-write drills; confirm no duplicate writes and audit evidence; update runbooks/retention.

## 9. Rollback

- Keep the 0.12.0 package/lockfile and the previous release archives; do not delete them during the upgrade window.
- If a DSH-mode upgrade fails, reinstall 0.12.0 core (which includes optional DSH deps) and restore the previous lockfile; if only the runtime split is the issue, check the release notes for a 0.13.0 build that includes the split.
- New packages (`runtime-dsh`/`guardrails`) are additive; removing them returns to 0.12 behavior, but 0.13-only features (scripted HostModel/approval.idempotencyKey/connector key/guardrails) will no longer be available.
- Checkpoints/receipts written by 0.13 should be reconciled before rolling back; do not assume a 0.12 binary can read newer records/stores. If in doubt, keep the new version and fix forward.
