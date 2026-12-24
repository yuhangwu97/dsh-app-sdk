# Template convergence

A plan for narrowing the public template list around three business scenarios without breaking existing projects. **Status: 0.13.0 is additive. No template is removed, renamed or rejected in 0.13.0.** The primary/secondary tier metadata is now implemented in `src/tooling/templates.ts` (`PRIMARY_TEMPLATES`, `templateTier(name)`, `templateCatalog()`); the alias and deprecation steps below are proposals for a later minor. This page records the inventory, the intended order and the migration rules so docs, examples and tests stay consistent.

Related: [ERP integration tutorial](erp-integration-30min.md) · [Design partners](design-partners.md) · [Business templates](business-templates.md) · [Replenishment](replenishment.md) · [Refund](refund.md) · [Template guide](../examples/templates/README.md)

## Current inventory (be precise about counts)

`dsh-app init` accepts three kinds of names in `src/tooling/templates.ts` (`scaffoldApp`):

| Kind | Names | Count | Source file | Notes |
| --- | --- | ---: | --- | --- |
| Base templates | `knowledge`, `general`, `support`, `approval`, `returns`, `web`, `enterprise`, `office`, `replenishment`, `procurement-feishu` | 10 | one `.mjs` each | `enterprise` requires `@yuhangwu97/dsh-app-studio`; `procurement-feishu` is new in 0.13.0 |
| Domain templates | `hr`, `finance`, `inventory`, `procurement`, `sales`, `service` | 6 | shared `domain-app.mjs` | one read + one approval write per domain |
| Industry pilots | `pilot-office`, `pilot-hr`, `pilot-finance`, `pilot-education`, `pilot-engineering`, `pilot-sales`, `pilot-support`, `pilot-manufacturing`, `pilot-government` | 9 | shared `pilot.mjs` | read-only rule + fixture; `--test` runs the built-in cases |
| **Total accepted names** | | **25** | `scaffoldApp` | 10 base + 6 domain + 9 pilots |

`README.en.md` and `README.zh-CN.md` now say **25 `dsh-app init` names** (3 primary: `replenishment`, `procurement-feishu`, `returns`; 22 secondary), and `examples/templates/README.md` lists `procurement-feishu` with its commands and primary-three note (previous state: "15 templates" = base 9 + domain 6, excluding the nine `pilot-*` names; with `procurement-feishu` the accepted names are 25).-feishu` added, the correct counts are **10 base + 6 domain = 16** without pilots, or **25** `dsh-app init` names with pilots. Update both README languages and `examples/templates/README.md` together; do not leave “15”. The metadata is authoritative: `PRIMARY_TEMPLATES` lists the three primary names, `templateTier(name)` returns `primary`/`secondary`, and `templateCatalog()` returns all 25 names in primary-then-secondary order (see `test/templates.test.mjs`). `src/tooling/cli.ts` help text still lists the pre-convergence names and should be updated with it.

## Primary three (implemented tier metadata)

| Primary | Why it is primary | First command | Current template |
| --- | --- | --- | --- |
| `replenishment` | Cross-department stock transfer and purchase with two-stage approval, budget checks, lost-reply reconciliation and a reversible ledger. The deepest end-to-end offline demo. | `dsh-app init replenishment ./restock-agent` | Already exists |
| `procurement-feishu` | The recommended production entry: PostgreSQL-backed checkpoints and receipts by default, Feishu approval notification, ERP write integration path, explicit approval and idempotency guidance. | `dsh-app init procurement-feishu ./procurement-agent` | New in 0.13.0 |
| `returns` | Refund/return flow with reviewer, idempotent submit and lost-reply receipt reconciliation; a second domain with a different business shape. | `dsh-app init returns ./refund-agent` | Already exists |

The order is intentional: `replenishment` teaches the full local flow, `procurement-feishu` is the one to take to a real ERP and a design-partner pilot, and `returns` covers the customer-facing refund case. The [design partner program](design-partners.md) uses `procurement-feishu` as the onboarding path.

## Mapping: old name → role → action

Until an alias mechanism is implemented, every name in the “Current” column remains accepted. The “Current tier” column is the implemented `templateTier()` value; the “Proposed action” column is a proposal and is not current behaviour yet.

| Current name | Kind | Current tier | Proposed action (after 0.13.0) | Nearest primary |
| --- | --- | --- | --- | --- |
| `replenishment` | base | **Primary** | Keep | `replenishment` |
| `procurement-feishu` | base (new) | **Primary** | Keep | `procurement-feishu` |
| `returns` | base | **Primary** | Keep | `returns` |
| `approval` | base | Secondary | Keep; point expense approvals at `procurement-feishu` when a Feishu/ERP path is needed; keep `approval` for a minimal expense example | `procurement-feishu` (production) / `replenishment` (local approval) |
| `office` | base | Secondary | Keep; multi-domain read/approval demo | `replenishment` or `procurement-feishu` |
| `support` | base | Secondary | Keep; read-only order lookup and reply drafting | `returns` |
| `knowledge` | base | Secondary | Keep; local Markdown knowledge demo | none (knowledge demo) |
| `web` | base | Secondary | Keep; local browser Q&A demo | none (UI demo) |
| `general` | base | Secondary | Keep; DSH capability check | none (DSH capability demo) |
| `enterprise` | base | Secondary | Keep; requires Studio, separate path | none (workspace) |
| `hr` | domain | Secondary → **deprecate** | Alias to `office` (or retire to docs); deprecation window ≥ 1 minor | `office` |
| `finance` | domain | Secondary → **deprecate** | Alias to `approval` or `procurement-feishu`; deprecation window ≥ 1 minor | `approval` / `procurement-feishu` |
| `inventory` | domain | Secondary → **deprecate** | Alias to `replenishment`; deprecation window ≥ 1 minor | `replenishment` |
| `procurement` | domain | Secondary → **deprecate** | Alias to `procurement-feishu`; deprecation window ≥ 1 minor | `procurement-feishu` |
| `sales` | domain | Secondary → **deprecate** | Alias to `returns`; deprecation window ≥ 1 minor | `returns` |
| `service` | domain | Secondary → **deprecate** | Alias to `support` or `returns`; deprecation window ≥ 1 minor | `support` / `returns` |
| `pilot-office` … `pilot-government` (9) | pilot | Secondary (pilot) | Keep; read-only industry rules are a separate, small surface, not a replacement for the primary three | none |

These are proposals for discussion; do not edit this table into an “implemented” claim until `scaffoldApp`, `src/tooling/cli.ts` help and `test/templates.test.mjs` agree.

## Alias and deprecation rules (proposal)

No alias/deprecation mechanism exists in the code today: `scaffoldApp` validates against the `templates`, `domains` and `pilot-*` sets and throws `INVALID_INPUT` for anything else. The rule for a future change:

1. **0.13.0 adds, never removes.** `procurement-feishu` is additive; `templates`, `domains` and `pilot-*` keep accepting all 24 current names. No README, docs or examples should say a name “has been removed”.
2. **Label first, alias later.** Add primary/secondary metadata (or a docs table, as above) first. If an old name maps to a primary template, keep the old name accepted and print a one-line notice (“`inventory` is deprecated; use `replenishment`”) without changing the generated project. A hard alias should only be considered when the generated project shapes are equivalent; `hr`/`finance`/`inventory`/`procurement`/`sales`/`service` share `domain-app.mjs` and do **not** currently generate the primary templates, so an alias must be an explicit migration, not a silent file swap.
3. **One minor deprecation window.** Announce in the changelog and docs, keep the name accepted for at least one minor after the announcement, and remove only in a later minor. `scripts/check-release.py` and the `examples/templates` pack list must be checked before removal.
4. **Tests before removal.** Adding a name: update `templates`, the CLI help, the docs table and `test/templates.test.mjs` (`nonEnterpriseTemplates`). Adding an alias: add a test that the old name generates the expected files and prints the notice; add a test that the old name still works after an unrelated template change. Removing: first assert the name is rejected with `INVALID_INPUT`, then update the README/docs table and any links.
5. **Docs are part of the change.** Update `examples/templates/README.md`, `docs/business-templates.md`, `docs/template-convergence.md` (this page), and README/Chinese README counts in the same change. Do not leave a count that contradicts `src/tooling/templates.ts`.

## Docs and examples migration notes

- `examples/templates/README.md` is the per-template table; it now includes `procurement-feishu` (commands, env, storage/ERP/Feishu notes, limits) and a primary-three/25-name note; keep the existing rows until a deprecation is announced. (Previous: its “15 templates” context should say “15 templates plus 9 industry pilots” or link here.
- `docs/business-templates.md` is the six-domain guide; it remains useful for `hr`/`finance`/`inventory`/`procurement`/`sales`/`service` and should link the primary templates for end-to-end flows.
- `docs/replenishment.md` and `docs/refund.md` cover the local primary flows; `docs/erp-integration-30min.md` covers `procurement-feishu`. Link them from the template table when `procurement-feishu` lands.
- `examples/templates/*.mjs` remain the source of truth for generated projects. `src/tooling/templates.ts` reads the named source from `examples/templates` (plus the `-demo.mjs` companion for `office`, `replenishment` and domain templates) and writes only the generated files; it does not copy every template file. `scripts/check-release.py` and `test/templates.test.mjs` expect the file list to match. Do not add a template file without updating `templates.ts` and the tests.
- `README.md` / `README.en.md` / `README.zh-CN.md`: the “25 init names (3 primary + 22 secondary)” line is updated in `README.en.md`/`README.zh-CN.md` (README.md is the safe-writes landing and links template convergence instead); update `site/` content only in the docs-ai/docs-owner change; this page does not edit them.
- `site/` has its own template hub and preview; a new template name may need a docs page or a link from the docs index. The site build is a separate change; do not add a site page from this plan.

## Tests and release impact

- `test/templates.test.mjs` enumerates the accepted names (`nonEnterpriseTemplates` plus `enterprise`); it must be updated when `procurement-feishu` is added and when any name/alias/deprecation is introduced.
- `test/procurement-feishu.test.mjs` covers default-`DATABASE_URL` fail-closed, explicit `--memory`/demo, Feishu dry-run/notification, and the receipt/audit summary. Keep its assertions consistent with [the tutorial](erp-integration-30min.md).
- `src/tooling/cli.ts` help text lists templates; keep it in sync with `templates.ts`.
- `scripts/check-release.py` and the root package `files` list include `examples/templates`; a new `.mjs`/`.md` file is packaged automatically, but `snapshotRuntime`/`enterpriseFiles` lists in `src/tooling/templates.ts` may need the new files if the generated project includes them. Check the final diff rather than assuming.
- No template is deleted in 0.13.0. Any removal is a later minor with a changelog entry, a deprecation notice in the prior minor, a docs migration note and a test that the old name is rejected with a clear message.

## Decision log

- 2026-12-24 — inventory recorded after `procurement-feishu` landed: 25 accepted `dsh-app init` names (10 base + 6 domain + 9 pilots); Previously README said “15 templates” (meanwhile README/README.en/README.zh now list 25 init names: the pre-0.13.0 base + domain count. Primary three implemented via `PRIMARY_TEMPLATES`: `replenishment`, `procurement-feishu`, `returns`; all others secondary via `templateTier()`. No deletion in 0.13.0; aliases/deprecation remain proposals. Re-verify the counts if another template is added.
