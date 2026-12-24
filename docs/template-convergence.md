# Template convergence

How the public template list is being narrowed around three business scenarios without breaking existing projects. **Status: 0.13.0 is additive. No template is deleted, renamed or rejected in 0.13.0.** The convergence behaviour is now implemented in `src/tooling/templates.ts` and `src/tooling/cli.ts`:

- `PRIMARY_TEMPLATES = ['replenishment', 'procurement-feishu', 'returns']`; all other catalog entries are secondary.
- `TEMPLATE_ALIASES = { approval: 'procurement-feishu' }`; `templateAlias(name)` resolves a legacy name. `dsh-app init approval <dir>` generates the **procurement-feishu** project and prints a deprecated-alias warning.
- Every non-primary, non-alias `dsh-app init` prints a secondary-template warning but still generates. The primary three print no warning.
- `dsh-app init --help` and `dsh-app init <template> --help` return the usage text (`TEMPLATE_INIT_USAGE`) listing primary, alias and secondary names.
- `templateCatalog()` returns 25 names (3 primary, 22 secondary, including the legacy `approval` entry). The old `examples/templates/approval.mjs` remains for compatibility/import tests; it is no longer what `init approval` generates.

Related: [ERP integration tutorial](erp-integration-30min.md) · [Design partners](design-partners.md) · [Business templates](business-templates.md) · [Replenishment](replenishment.md) · [Refund](refund.md) · [Template guide](../examples/templates/README.md)

## Inventory (be precise about counts)

`src/tooling/templates.ts` accepts three kinds of names:

| Kind | Names | Count | Source | Notes |
| --- | --- | ---: | --- | --- |
| Base templates | `knowledge`, `general`, `support`, `approval`, `returns`, `web`, `enterprise`, `office`, `replenishment`, `procurement-feishu` | 10 | one `.mjs` each | `enterprise` requires `@yuhangwu97/dsh-app-studio`; `approval` is the legacy alias name (`approval` → `procurement-feishu`) |
| Domain templates | `hr`, `finance`, `inventory`, `procurement`, `sales`, `service` | 6 | shared `domain-app.mjs` | one read + one approval write per domain |
| Industry pilots | `pilot-office`, `pilot-hr`, `pilot-finance`, `pilot-education`, `pilot-engineering`, `pilot-sales`, `pilot-support`, `pilot-manufacturing`, `pilot-government` | 9 | shared `pilot.mjs` | read-only rule + fixture; `--test` runs the built-in cases |
| **Catalog total** | | **25** | `templateCatalog()` | 3 primary + 22 secondary (secondary includes `approval` as a legacy entry) |

The counts in the docs:

- `README.en.md` and `README.zh-CN.md` say **25 `dsh-app init` names** (3 primary: `replenishment`, `procurement-feishu`, `returns`; 22 secondary).
- `examples/templates/README.md` lists `procurement-feishu` with its commands and a 25-name/primary-three note; its old `approval` row should be marked as an alias (see the docs-owner note below).
- `TEMPLATE_INIT_USAGE` lists **3 primary + 1 alias + 21 secondary** names: the alias (`approval`) is shown in the alias line and omitted from the secondary line, so `3 + 1 + 21 = 25`. `templateCatalog()` still returns 22 secondary because it keeps the legacy `approval` entry. Do not quote "22 secondary" and "21 secondary" without saying which list is meant.
- The pre-0.13.0 "15 templates" count was base (9) + domain (6), excluding the nine `pilot-*` names; do not use it any more.

## Primary three

| Primary | Why it is primary | First command |
| --- | --- | --- |
| `replenishment` | Cross-department stock transfer and purchase with two-stage approval, budget checks, lost-reply reconciliation and a reversible ledger. The deepest end-to-end offline demo. | `dsh-app init replenishment ./restock-agent` |
| `procurement-feishu` | The recommended production entry: PostgreSQL-backed checkpoints and receipts by default, Feishu approval notification, ERP write integration, `approval.idempotencyKey` on the connector and explicit receipt/audit guidance. | `dsh-app init procurement-feishu ./procurement-agent` |
| `returns` | Refund/return flow with reviewer, idempotent submit and lost-reply receipt reconciliation; a second domain with a different business shape. | `dsh-app init returns ./refund-agent` |

The order is intentional: `replenishment` teaches the full local flow, `procurement-feishu` is the one to take to a real ERP and a design-partner pilot, and `returns` covers the customer-facing refund case. The [design partner program](design-partners.md) uses `procurement-feishu` as the onboarding path.

## Current behaviour: alias, secondary warning, help

| Invocation | Generated project | stderr / result |
| --- | --- | --- |
| `init replenishment`, `init procurement-feishu`, `init returns` | The named primary project | No warning |
| `init approval <dir>` | **`procurement-feishu`** project: `app.mjs`, `README.md` (`procurement-feishu.md`), `package.json` (`dsh-procurement-feishu`, `pg@8.23.1`), `compose.yaml`, `db/init.sh`, `.env.example`, `.gitignore`, SDK tgz | `Template "approval" is a deprecated alias for "procurement-feishu". Primary templates: replenishment, procurement-feishu, returns.` |
| `init office <dir>` (or any other non-primary, non-alias name) | The named secondary project | `Template "office" is a secondary template; it still generates, but new projects should use a primary template: replenishment, procurement-feishu, returns.` |
| `init <unknown> <dir>` | Nothing | `INVALID_INPUT` |
| `init --help`, `init <template> --help` | No project | `{ ok: true, usage: TEMPLATE_INIT_USAGE }`; the text lists primary, `approval -> procurement-feishu`, 21 secondary names and the help hint |
| `dsh-app --help` | No project | The main usage `init` segment notes the primary three and `approval -> procurement-feishu`, and mentions `init --help` |

The old `examples/templates/approval.mjs` is still used by `test/templates.test.mjs` (`expenseFlow` import and the `approve`/`reject`/`pending` sample); keep it. `init approval` does not generate it.

## Mapping: name → current role → future action

| Name | Current tier | Current init behaviour | Future action (proposal; not implemented) | Nearest primary |
| --- | --- | --- | --- | --- |
| `replenishment` | **Primary** | Generates; no warning | Keep | `replenishment` |
| `procurement-feishu` | **Primary** | Generates; no warning | Keep | `procurement-feishu` |
| `returns` | **Primary** | Generates; no warning | Keep | `returns` |
| `approval` | Secondary (legacy alias) | Alias → `procurement-feishu`; deprecated-alias warning; old `approval.mjs` retained for compatibility | Remove the alias and the legacy catalog entry after ≥ 1 minor deprecation window; update docs/examples/tests | `procurement-feishu` |
| `office` | Secondary | Generates; secondary warning | Keep; multi-domain read/approval demo | `replenishment` or `procurement-feishu` |
| `support` | Secondary | Generates; secondary warning | Keep; read-only order lookup and reply drafting | `returns` |
| `knowledge` | Secondary | Generates; secondary warning | Keep; local Markdown knowledge demo | none (knowledge demo) |
| `web` | Secondary | Generates; secondary warning | Keep; local browser Q&A demo | none (UI demo) |
| `general` | Secondary | Generates; secondary warning | Keep; DSH capability check | none (DSH capability demo) |
| `enterprise` | Secondary | Generates; secondary warning; requires Studio | Keep; separate workspace path | none (workspace) |
| `hr` | Secondary | Generates; secondary warning | Deprecate/alias to `office` after a deprecation window (proposal) | `office` |
| `finance` | Secondary | Generates; secondary warning | Deprecate/alias to `approval` or `procurement-feishu` (proposal) | `approval` / `procurement-feishu` |
| `inventory` | Secondary | Generates; secondary warning | Deprecate/alias to `replenishment` (proposal) | `replenishment` |
| `procurement` | Secondary | Generates; secondary warning | Deprecate/alias to `procurement-feishu` (proposal) | `procurement-feishu` |
| `sales` | Secondary | Generates; secondary warning | Deprecate/alias to `returns` (proposal) | `returns` |
| `service` | Secondary | Generates; secondary warning | Deprecate/alias to `support` or `returns` (proposal) | `support` / `returns` |
| `pilot-office` … `pilot-government` (9) | Secondary | Generates; secondary warning | Keep; read-only industry rules are a separate small surface | none |

`templateTier(name)` returns `primary`/`secondary` and throws `INVALID_INPUT` for an unknown name. `approval` is a special case: it is a secondary catalog entry **and** an alias to a primary template; `init` uses `templateAlias()` first.

## Alias and deprecation rules

Current, implemented rules:

1. **0.13.0 adds, never removes.** All 25 catalog names are accepted; `approval` is the only alias. No name is deleted or rejected because it is secondary or legacy. The warnings are informational; the selected project is still generated.
2. **Warnings are fixed and safe.** Primary names emit nothing; secondary names emit the fixed secondary-template warning; aliases emit the fixed deprecated-alias warning. The messages contain only the template name, the primary list and the alias target; no arguments, paths or secrets. They go to stderr, so JSON stdout remains parseable.
3. **Alias resolution happens before validation.** `scaffoldApp(requested, dir)` resolves `templateAlias(requested)` first, then validates the canonical name and generates that project. `init approval` therefore generates the `procurement-feishu` project; it does not generate the old approval app.
4. **Help is part of the contract.** `TEMPLATE_INIT_USAGE` is the single source for `dsh-app init --help`, `dsh-app init <template> --help` and the main usage `init` segment. Update it with any template/alias change; do not hand-write a second list.
5. **Docs are part of the change.** Update `examples/templates/README.md`, `docs/business-templates.md`, this page and README/Chinese README counts in the same change. Do not leave a count that contradicts `src/tooling/templates.ts` or `TEMPLATE_INIT_USAGE`.
6. **Next aliases need a migration case.** `hr`/`finance`/`inventory`/`procurement`/`sales`/`service` share `domain-app.mjs` and do not generate the primary projects, so aliasing them would change the generated project shape. Only add an alias when the old name's generated project is equivalent to the target, or make the migration explicit. Add a test that the old name generates the expected files and prints the notice.
7. **One minor deprecation window before removal.** Announce in the changelog and docs; keep the name accepted for at least one minor after the announcement; remove only in a later minor. Before removal, assert the name is rejected with `INVALID_INPUT`, update docs/links, and check `scripts/check-release.py` and the `examples/templates` pack list.

## Docs and examples migration notes

- `examples/templates/README.md` is the per-template table. It now includes `procurement-feishu` and a 25-name/primary-three note; if its legacy `approval` row still shows the old command, update it to "alias → `procurement-feishu` (deprecated; `init approval` generates `procurement-feishu`)". The docs owner should update that row; the old `approval.mjs` file remains for tests.
- `docs/business-templates.md` is the six-domain guide; keep it for `hr`/`finance`/`inventory`/`procurement`/`sales`/`service` and link the primary templates for end-to-end flows.
- `docs/replenishment.md` and `docs/refund.md` cover the local primary flows; `docs/erp-integration-30min.md` covers `procurement-feishu`. `docs/erp-integration-30min.md` also documents `approval.idempotencyKey` and the `defineConnector` idempotency configuration.
- `examples/templates/*.mjs` remain the source of truth for generated projects. `src/tooling/templates.ts` reads the named source from `examples/templates` (plus the `-demo.mjs` companion for `office`, `replenishment` and domain templates) and writes only the generated files. `test/templates.test.mjs` and the pack list expect the file list to match. Do not add a template file without updating `templates.ts` and the tests.
- `README.md` / `README.en.md` / `README.zh-CN.md`: README.en/zh list 25 names (3 primary + 22 secondary); README.md is the safe-writes landing and links this page. Do not update README/site from this page; the docs owner does that.
- `site/` has its own template hub and preview; a new template name may need a docs page or a link from the docs index. The site build is a separate change; do not add a site page from this plan.

## Tests and release impact

- `test/templates.test.mjs` (8 tests) covers: node projects/archive; enterprise Studio dependencies; Studio command failures; **secondary warning and `approval` alias** (asserts the two stderr messages, the generated alias project, `TEMPLATE_ALIASES`, `templateAlias`, `TEMPLATE_INIT_USAGE`, `init --help` and `init approval --help`); convergence metadata (3 primary, secondary names, unknown `INVALID_INPUT`); approval/pending sample; reject; general capability check.
- `test/procurement-feishu.test.mjs` covers default-`DATABASE_URL` fail-closed, explicit `--memory`/demo, Feishu dry-run/notification, ERP fail-closed, the receipt envelope and the idempotency configuration. `test/business-approval-idempotency.test.mjs` covers connector approval business keys (two distinct keys write twice; same key retry writes once; a large request still needs approval).
- `src/tooling/cli.ts` main usage lists the primary three and `approval -> procurement-feishu`; `init --help`/`init <template> --help` return `TEMPLATE_INIT_USAGE`. Keep all three in sync.
- `scripts/check-release.py` and the root package `files` list include `examples/templates`; `examples/templates/approval.mjs` must stay packaged while it is used by tests. A new `.mjs`/`.md` file is packaged automatically; check `snapshotRuntime`/`enterpriseFiles` lists if the generated project includes it.
- No template is deleted in 0.13.0. The alias `approval` is documented; future removal is a later minor with a changelog entry, a deprecation notice in the prior minor, a docs migration note and a test that the old name is rejected with a clear message.

## Decision log

- 2026-12-24 — convergence implemented: 25 catalog names = 10 base (including legacy `approval`) + 6 domain + 9 pilots; 3 primary (`replenishment`, `procurement-feishu`, `returns`) + 22 secondary (including legacy `approval`); `TEMPLATE_INIT_USAGE` lists 3 primary + 1 alias + 21 secondary. `TEMPLATE_ALIASES = { approval: 'procurement-feishu' }`, `templateAlias()`, `PRIMARY_TEMPLATES`, `templateTier()` and `templateCatalog()` are exported; `init approval` generates `procurement-feishu` with a deprecated-alias warning; secondary names warn and still generate; primary names are silent; `init --help`/`init <template> --help` return the usage. `examples/templates/approval.mjs` stays for compatibility/import tests. No template deleted in 0.13.0; further aliases/deprecations are proposals. Re-verify the counts if another template is added.
