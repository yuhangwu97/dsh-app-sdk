# Contributing to DSH App SDK

Thank you for your interest in contributing to **DSH App SDK** (`@yuhangwu97/dsh-app-sdk`). This guide covers local setup, verification commands, the 5-layer architecture contract, non-negotiable security invariants, and the pull request workflow.

All contributors are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md). If you discover a security vulnerability, **do not open a public issue or PR** — follow [SECURITY.md](SECURITY.md) instead.

---

## Prerequisites

- **Node.js `>= 22`** (root `package.json` `engines.node`; core/host/no-DSH use) and **npm 11** (root `package.json` `packageManager` is `npm@11.21.3`; Node 22 ships npm 10, so use `npx --yes npm@11.21.3 ci` there). The DSH-backed runtime and the DSH-facing test suites need the DSH 0.3 engine range **`^24.22.3 || >=26.13.1`** (Node 25 is unsupported; Node 26.12.0 is outside the range, so run DSH tests/plugins on Node 24.24.x or >=26.13.1)
- **Git**
- Optional, for extended integration suites:
  - **PostgreSQL 16+ with `pgvector`** (for `npm run test:postgres`)
  - **Docker Engine** with Linux containers (for `npm run test:isolation`)
  - **Go or Python 3** (for `clients/` SDK changes and `npm run test:clients`)

## Quick Start

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts
npm run build
npm run check:layers
npm test
```

## Verification Commands

Run these core checks before opening a pull request:

| Command | What It Verifies |
| --- | --- |
| `npm run build` | Compiles TypeScript (`tsc -p tsconfig.json`) into `dist/` with strict type checking. |
| `npm run check:layers` | Runs [`scripts/check-layers.mjs`](scripts/check-layers.mjs) — enforces the 5-layer dependency matrix, entrypoint rules, intra-layer isolation rules, and **zero circular dependencies** (both runtime and type-only). |
| `npm test` | Builds and executes the full unit and regression suite (`test/*.test.mjs`). |
| `npm run test:pack` | Packs the npm tarball and runs [`scripts/smoke.mjs`](scripts/smoke.mjs) to verify packaged installs, CLI commands, generated templates, strict consumer TypeScript checks, and examples. |

### Optional Targeted Checks

- **Offline enterprise verification:** `node dist/cli.js verify --enterprise --json`
- **Multi-language clients:** `npm run test:clients`
- **PostgreSQL RLS, durable approvals & recovery:** `npm run test:postgres` (requires a disposable loopback PostgreSQL + `pgvector` instance; see [`docs/postgres.md`](docs/postgres.md#local-evaluation))
- **Two-tenant Linux container isolation:** `npm run test:isolation` (requires Docker; see [`docs/isolation-check.md`](docs/isolation-check.md))

---

## 5-Layer Architecture Contract

Every file under `src/` belongs to one of **5 strict unidirectional layers** (or one of 4 root entrypoints). Read [`docs/architecture.md`](docs/architecture.md) for the full dependency graph, directory map, and Architectural Decision Records (ADRs).

| Layer | Directory | Allowed Internal Imports |
| --- | --- | --- |
| **L0** | `src/contracts/**` | `contracts` only |
| **L1** | `src/runtime/**` | `contracts`, `runtime` |
| **L2a** | `src/orchestration/**` | `contracts`, `runtime`, `orchestration` (no cross-pillar L2 imports) |
| **L2b** | `src/knowledge/**` | `contracts`, `runtime`, `knowledge` (no cross-pillar L2 imports) |
| **L2c** | `src/connectors/**` | `contracts`, `runtime`, `connectors` (no cross-pillar L2 imports) |
| **L3a** | `src/governance/**` | `contracts`, `runtime`, `orchestration`, `knowledge`, `connectors`, `governance` (**never** imports `gateway/**`) |
| **L3b** | `src/gateway/**` | `contracts`, `runtime`, `orchestration`, `knowledge`, `connectors`, `governance`, `gateway` (one-way `gateway -> governance`) |
| **L4** | `src/tooling/**` | All production layers `L0..L4` |

### Additional Structural Rules Enforced by `npm run check:layers`

1. **Zero Circular Dependencies:** Both runtime import cycles and `import type` cycles fail CI.
2. **Only 4 Root Entrypoints under `src/`:** `src/index.ts`, `src/testing.ts`, `src/native.ts`, and `src/cli.ts`. No internal module may import any root entrypoint. Do not add loose files directly under `src/`.
3. **Intra-Layer Isolation Rules:**
   - `runner-isolation`: `src/runtime/runner.ts` must not import `runtime/dsh-plugin.ts`, `runtime/agent.ts`, or `runtime/plugin-loader.ts`.
   - `knowledge-sync-no-adapters`: `src/knowledge/{sync,ingestion,sync-batch}.ts` must not import `knowledge/adapters/**`.

---

## Non-Negotiable Security Invariants

Changes that weaken any of the following invariants will not be merged:

1. **Mid-Flight TOCTOU Rechecks:** Never rely solely on an admission-time check. Re-verify session identity, operation grants, and knowledge/citation visibility before and after asynchronous boundaries (model calls, tool invocations, memory writes, audit commits, and answer release).
2. **Never Auto-Retry Non-Idempotent Steps:** Durable workflows (`src/orchestration/durable.ts`) and batch sync operations (`src/knowledge/sync-batch.ts`) must never automatically retry or take over `running` or non-idempotent steps. Ambiguous downstream failures must remain held until explicitly reconciled against authoritative receipts.
3. **Never Leak Upstream Errors, Prompts, Credentials, or PII:** Map internal errors to fixed `AppError` codes (`src/contracts/errors.ts`). Never forward raw database, OAuth/IdP, or LLM provider error messages, user prompts, tool arguments, or secrets into HTTP responses, telemetry traces, or audit events.
4. **Preserve Host-Child Isolation:** Never pass model API keys, database pools, or user session secrets into the DSH child environment. Keep Zod `.strict()` input/output validation and host `authorize()` checks on the host side of the loopback bridge (`src/runtime/runner.ts`, `src/runtime/tool.ts`).
5. **Respect PostgreSQL RLS Boundaries:** Never introduce `SET ROLE` pooling patterns, `BYPASSRLS` assumptions, or automatic startup migrations in the PostgreSQL adapter (`src/knowledge/adapters/postgres.ts`).
6. **Zero Circular Dependencies & Clean Layering:** `npm run check:layers` must exit `0` with zero violations.

---

## Code & Documentation Guidelines

- **TypeScript & ESM:** Use strict TypeScript with NodeNext `.js` relative import extensions (e.g., `import { AppError } from '../contracts/errors.js'`).
- **Keep Dependencies Minimal:** Prefer Node.js 24 built-ins over adding new runtime npm dependencies. Any new dependency requires clear justification.
- **Honest Verification Claims:** Never claim a live paid API, SSO provider, or external RAG cluster was tested unless you actually ran and documented the verification boundaries. Keep offline scripted tests clearly labeled as offline/synthetic.
- **Commit Messages:** Use [Conventional Commits](https://www.conventionalcommits.org/) with a clear scope matching the layer or area, e.g.:
  - `feat(gateway): add request correlation header`
  - `fix(workflow): preserve attempt key on receipt timeout`
  - `docs(architecture): document ADR-005 layer guard`
  - `test(layers): cover forbidden intra-layer edge`

---

## Versioning and Release Cadence

- **0.x release line:** minor releases are cut at most monthly. Patch releases carry fixes, documentation and lockfile-only changes and do not add features.
- **Breaking changes:** at most one breaking change per minor release, announced at least one minor release ahead with a deprecation window (documented in `CHANGELOG.md` and the relevant guide). Pre-1.0, keep the old surface until the announced minor and add migration notes (see [`docs/migration-0.12-to-1.0.md`](docs/migration-0.12-to-1.0.md)).
- **Release freeze:** before cutting a release, freeze `main` for user-facing changes; only release-blocking fixes land during the freeze. Move changelog entries from `[Unreleased]` to `## [x.y.z] - YYYY-MM-DD`, leave a fresh empty `[Unreleased]`, and update all package versions, lockfiles, `clients/python/pyproject.toml`, `docs/openapi.json` / `docs/composed.openapi.json`, README/llms/SKILL version and DSH/Node references, and `docs/distribution.md` archive links.
- **Docs policy:** `main` docs describe the latest published release and clearly label unreleased behavior; `[Unreleased]` exists only in `CHANGELOG.md` until it is released. `npm run check:docs` enforces that `README.md`, `README.en.md`, `README.zh-CN.md` and `llms.txt` state the DSH version pinned by `dsh-runtime/package.json` dependencies and the Node ranges from `src/tooling/plugins/verify.ts`, while allowing explicitly historical pins (for example the `0.12.0` → `0.2.2-rc.5` note).
- **Toolchain:** use npm 11 (`packageManager` `npm@11.21.3`) for lockfile updates and clean installs. Node 24 (or Node >= 26.13.1) is required for the DSH-backed runtime; Node 22 covers core/host-only use.
- **Release checklist:**
  1. **Bump and verify:** update all six package versions (`package.json`, `studio/package.json`, `plugin-kit/package.json`, `clients/browser/package.json`, `dsh-runtime/package.json`, `guardrails/package.json`), the exact `@yuhangwu97/dsh-app-sdk` dependencies, `package-lock.json`, Python/OpenAPI versions, `CHANGELOG.md`, and the docs. Run `npm ci --ignore-scripts`, `npm run build`, the full test suite, `npm run test:pack`, `npm run check:layers`, `npm run check:docs`, `node scripts/audit-surface.mjs`, build the six npm tarballs (core, DSH runtime, guardrails, Studio, plugin kit, browser client) and run `python3 scripts/check-release.py packages --npm-only` (full check when Python/Go archives are released), then build and check the site when README/docs change.
  2. **Tag and verify:** push tag `vX.Y.Z` at the release commit on `main` (tag glob `v[0-9]+.[0-9]+.[0-9]+`). `publish.yml` creates the GitHub release with the six verified tarballs and `SHA256SUMS`; the `verify` job re-downloads the assets, rebuilds from the tag, runs `scripts/check-release.py`, and dry-runs `npm publish` for each of the six archives.
  3. **Publish:** `publish_core` publishes `@yuhangwu97/dsh-app-sdk` then `@yuhangwu97/dsh-app-client` with npm OIDC trusted publishing (`id-token: write`, `environment: npm`); `publish_dependents` waits until the exact SDK version and `latest` dist-tag are visible, then publishes `@yuhangwu97/dsh-app-runtime-dsh`, `@yuhangwu97/dsh-app-guardrails`, `@yuhangwu97/dsh-app-studio` and `@yuhangwu97/dsh-app-plugin-kit`. Never add npm tokens as repository secrets.
  4. **Companion first publication:** npm trusted publishing cannot create a new package (the first publish returns 404). Before the tag workflow can publish a brand-new companion package (`@yuhangwu97/dsh-app-client`, `@yuhangwu97/dsh-app-studio`, `@yuhangwu97/dsh-app-plugin-kit`, `@yuhangwu97/dsh-app-runtime-dsh`, `@yuhangwu97/dsh-app-guardrails`), a maintainer with npm token/2FA must publish that package once from the verified release archives and enable trusted publishing for the repository/workflow. Later versions then use OIDC.
  5. **Partial releases:** the publish jobs read back each package's SHA-512 integrity and dist-tag. If a run fails partway, already-published packages are verified and skipped, never blindly re-uploaded; `publish_dependents` starts only after the exact SDK version is visible on the registry. Re-run the failed job from the release tag (`workflow_dispatch`, destination `npm` or `both`) after checking the registry state; never force-publish over an existing version.
  6. **Read-back:** confirm `npm view @yuhangwu97/dsh-app-sdk@X.Y.Z dist.integrity` and `npm view @yuhangwu97/dsh-app-sdk dist-tags.latest`, and the same for the companion packages (`dsh-app-client`, `dsh-app-runtime-dsh`, `dsh-app-guardrails`, `dsh-app-studio`, `dsh-app-plugin-kit`), match the tagged build and the release `SHA256SUMS`; only then announce the release and update distribution notes.

---

## Pull Request Checklist

Before requesting review, confirm:

- [ ] `npm run build` succeeds with zero TypeScript errors.
- [ ] `npm run check:layers` passes with `0` violations and `0` cycles.
- [ ] `npm run check:docs` passes when README/llms/docs version pins or DSH/Node statements change.
- [ ] `npm test` passes completely, including new regression tests covering your change.
- [ ] `npm run test:pack` passes if you modified exports, CLI, templates, `package.json`, or `src/` layout.
- [ ] All [Non-Negotiable Security Invariants](#non-negotiable-security-invariants) are preserved.
- [ ] Documentation (and `CHANGELOG.md` under `[Unreleased]`, when user-facing) is updated and all markdown links resolve.
