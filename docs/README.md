# Documentation index

A short entry point for the guides added around the next release (0.13.0 candidate, Unreleased on `main`; the current npm release is still 0.12.0) procurement/approval focus. The full documentation set is linked from the [README](../README.md) and the [site](https://yuhangwu97.github.io/dsh-app-sdk/). The site's curated ordering lives in `site/content.mjs`; this page only gets you to the right guide from a checkout.

## New in the next release (0.13.0 candidate, Unreleased): ERP write workflows

| Guide | Read it for |
| --- | --- |
| [Connect your ERP in 30 minutes](erp-integration-30min.md) · [中文](erp-integration-30min.zh-CN.md) | Generate `procurement-feishu`, run the offline demo, connect an ERP, configure approvals, idempotency, receipts and Feishu. |
| [Audit report sample](audit-report-sample.md) | Who approved what, when, and the receipt: real audit/approval/receipt fields, export snippets, retention and PII. |
| [Design partners](design-partners.md) | The three-partner, eight-week program: target profile, onboarding, weekly questions, success criteria and data handling. |
| [Template convergence](template-convergence.md) | The 25 `dsh-app init` names, the primary three (`replenishment`, `procurement-feishu`, `returns`), the `approval` alias, secondary warnings and the no-deletion rule for 0.13.0. |
| [Template guide](../examples/templates/procurement-feishu.md) | The generated project's own setup, env and limits. |
| [Write guardrail kernel](write-guardrail-kernel.md) | The framework-agnostic write-guardrail spec: authorize/approve/execute/reconcile/receipt, failure taxonomy, invariants, adapter seam; future `@yuhangwu97/dsh-app-guardrails` package is provisional (not packaged). |
| [MCP approval proxy](mcp-approval-proxy.md) | The runnable offline MVP prototype for MCP write guardrails: conservative read/write classification, approval, receipt CAS, lost-reply reconcile, redacted audit; not a production package. |
| [Guardrails package](guardrails-package.md) | `@yuhangwu97/dsh-app-guardrails` (0.13.0, **not published yet**): independent kernel + MCP proxy; Vercel AI SDK + LangGraph real verified offline, Mastra/Dify structural only; 21 tests (17+4); `ai`/`@langchain/langgraph` devDependencies only; no DSH/core dependency. |
| [Install size budget](size-budget.md) · [中文](size-budget.zh-CN.md) | Adopted budgets: core-only ≤30 MiB (29.4 MiB/30 packages), DSH mode ≤750 MiB (748.5 MiB/670 packages); `<15 MiB` not adopted (cut analysis); `node scripts/core-size.mjs` gate. |

## Licensing and partner outreach

| Guide | Read it for |
| --- | --- |
| [Open-core and license boundary](open-core.md) · [中文](open-core.zh-CN.md) | Decision proposal: what stays MIT, what could be paid/hosted/enterprise, pricing anchors, gates, risks and the future-code checklist. Not legal advice; no license change in 0.13.0. |
| [Design partner outreach kit](design-partner-outreach.md) | 0 partners now: target profiles, channels, email templates, 30-minute call script, onboarding checklist, metrics and consent. Program details in [Design partners](design-partners.md). |

## Core guides these pages build on

- [Quickstart](quickstart.md) · [Agent guide](agent-guide.md) · [Composed apps](composed-app.md) · [Tool approval](tool-approval.md)
- [Inbox](inbox.md) · [Audit journal](audit.md) · [PostgreSQL](postgres.md) · [PostgreSQL HA](postgres-ha.zh-CN.md)
- [Business templates](business-templates.md) · [Connector mapping](connector-mapping.md) · [Employee identity](office-identity.md)
- [Console](console.md) · [Replenishment](replenishment.md) · [Refund](refund.md)
- [Example templates](../examples/templates/README.md) · [Examples index](../examples/README.md)

## Verification

- `node scripts/check-docs-versions.mjs` checks the DSH/Node version statements that CI enforces.
- `npm run build --prefix site` and `npm run check --prefix site` build and check the public documentation site; new pages are linked into the site's curated navigation by the docs owner.
- For a quick local link check of these guides, verify relative paths and headings; the site check is authoritative for pages that are published there.
