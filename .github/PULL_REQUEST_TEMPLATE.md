## Summary

<!-- Describe what this PR changes and why. Link any related issues (e.g., Closes #123). -->

## Affected Layers / Areas

- [ ] `L0: src/contracts/**`
- [ ] `L1: src/runtime/**`
- [ ] `L2: src/orchestration/**` / `src/knowledge/**` / `src/connectors/**`
- [ ] `L3: src/governance/**` / `src/gateway/**`
- [ ] `L4: src/tooling/**`
- [ ] Multi-language SDKs (`clients/go`, `clients/python`)
- [ ] Docs / GitHub Pages / Templates / Governance

## Verification

Run locally on Node.js `^24.22.3 || >=26.13.1` for DSH-backed tests/plugins (DSH 0.3 engine range; Node 25 is unsupported; core/host-only use supports Node.js 22+) before requesting review:

- [ ] `npm run build` — zero TypeScript errors
- [ ] `npm run check:layers` — `0` violations, `0` runtime/type cycles
- [ ] `npm test` — all unit/regression tests pass (including new tests for this change)
- [ ] `npm run test:pack` — passes (required when changing exports, `package.json`, CLI, templates, or `src/` layout)
- [ ] Optional integration checks run (note which ones, e.g. `test:postgres`, `test:isolation`, `test:clients`, or `N/A`)

## Security & Architecture Invariant Checklist

See [`CONTRIBUTING.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) and [`SECURITY.md`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md):

- [ ] **Mid-flight TOCTOU rechecks preserved:** No admission-only auth shortcuts; session/grant/citation re-checks remain intact around async boundaries.
- [ ] **No auto-retry of non-idempotent steps:** Durable workflow / batch sync changes preserve atomic CAS and explicit receipt reconciliation.
- [ ] **No upstream error, prompt, credential, or PII leakage:** Failures map to fixed `AppError` codes (`src/contracts/errors.ts`); traces/audit events remain PII-free.
- [ ] **Host-child isolation & strict Zod boundaries preserved:** No raw API keys, DB pools, or host secrets passed to DSH child processes; inputs/outputs remain bounded and validated.
- [ ] **Layer contract & documentation updated:** No new root files under `src/`, zero circular imports, all markdown links verified, and `CHANGELOG.md` updated under `[Unreleased]` if user-facing.
