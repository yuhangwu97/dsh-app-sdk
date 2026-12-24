# Open-core and license boundary

**Decision proposal — not legal advice.** This page records the open-core and license-boundary discussion for DSH App SDK. It does not change any license, introduce a paid feature, set a price or commit to a business model. Legal counsel should review any future license, CLA, trademark or commercial terms before they are announced. **0.13.0 is additive: no license change, no new paid code and no removal of existing MIT features.**

Status: proposal for discussion, 2026-12-24. Current release is `0.13.0` (core on npm; Studio, plugin-kit, the browser client, DSH runtime and guardrails via GitHub Release v0.13.0 archives while first npm publication is pending). No design partners are confirmed yet; see [Design partners](design-partners.md) and the [outreach kit](design-partner-outreach.md).

Related: [Design partners](design-partners.md) · [Design partner outreach](design-partner-outreach.md) · [Write guardrail kernel](write-guardrail-kernel.md) · [MCP approval proxy](mcp-approval-proxy.md) · [Studio package](studio-package.md) · [Distribution](distribution.md) · [Audit journal](audit.md) · [30-minute ERP tutorial](erp-integration-30min.md) · [Template convergence](template-convergence.md) · [Contributing](../CONTRIBUTING.md) · [Security](../SECURITY.md)

## 1. The decision in one page

| Question | Proposal |
| --- | --- |
| What is open today? | **Everything currently shipped is MIT**: core SDK, Studio, plugin-kit, browser client, Go and Python clients, docs, examples, templates and the guardrail kernel spec/prototype. |
| What changes in 0.13.0? | **Nothing about licensing.** Docs, templates and examples only; no LICENSE edit, no paid module, no billing, no CLA. |
| Can already-published MIT code be closed? | **No.** MIT is a permissive license; code already released remains available to its recipients and forks. Existing features cannot be moved behind a paywall or relicensed for existing recipients. |
| Where could a paid surface be? | **New, additive** hosted/enterprise capabilities: a cross-application approval inbox for chat channels, long-term audit retention/compliance export, SSO/SCIM at scale, private-deployment support/SLA and managed hosting. |
| What is the pricing anchor? | **Managed write tools or approval count — not model tokens.** Prices are not set; validate with design partners first. |
| When would we build it? | **After** three design partners, a staging-first first-approved-write, and a documented willingness-to-pay signal. No billing code before that. |
| What stays free? | Every current MIT feature, including the single-app approval inbox, OIDC SSO, RBAC, bounded audit journal, Feishu notifications, guardrail kernel/MCP proxy, CLI, templates, docs and offline demos. |
| Who decides? | Maintainer with legal review; record the final decision here and in the changelog. This page is a proposal, not a commitment. |

## 2. Current state and what cannot change

The repository's [LICENSE](../LICENSE) is MIT (`Copyright (c) 2026 yuhangwu97`). The same MIT license is used by the package and client LICENSE files:

| Package / directory | License | Current distribution |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` (core) | MIT | npm `0.13.0`; source in this repository |
| `@yuhangwu97/dsh-app-runtime-dsh` (DSH runtime) | MIT | GitHub Release archive `v0.13.0`; npm first publication pending |
| `@yuhangwu97/dsh-app-guardrails` (guardrails) | MIT | GitHub Release archive `v0.13.0`; npm first publication pending |
| `@yuhangwu97/dsh-app-studio` (Studio) | MIT | GitHub Release archive `v0.13.0`; npm first publication pending |
| `@yuhangwu97/dsh-app-plugin-kit` (plugin-kit) | MIT | GitHub Release archive `v0.13.0`; npm first publication pending |
| `@yuhangwu97/dsh-app-client` (browser client) | MIT | GitHub Release archive `v0.13.0`; npm first publication pending |
| Go / Python clients | MIT | Versioned independently; source in `clients/` |
| `docs/`, `examples/`, `site/` | MIT (repository) | Public repository and documentation site |

Facts that constrain any boundary:

- **MIT is irrevocable for code already distributed.** A recipient of a prior MIT version keeps the right to use, modify and redistribute it under MIT. Changing the repository's LICENSE file later cannot withdraw those rights. Forks of the current code remain possible; copy the [LICENSE](../LICENSE) notice with substantial portions.
- **MIT also permits proprietary derivatives.** A paid module can depend on the MIT SDK; MIT does not force the whole product to be open. The open-core boundary is a **business and community choice**, not something MIT requires.
- **Current features stay MIT.** The single-app approval inbox, OIDC SSO, RBAC/members, the bounded audit journal and its `record()`/`read()` API, Feishu/webhook notifications, the capability layer, Studio console, templates, CLI and offline demos are already public. Moving any of them behind a paywall would contradict the existing MIT grant and the community's expectations; do not propose it.
- **Contributions and relicensing.** Without a CLA or another explicit license grant, the maintainer cannot unilaterally relicense third-party contributions. Today `CONTRIBUTING.md` has no CLA. If a future paid module or a dual-license option needs broader rights, decide the CLA/DCO policy **before** accepting contributions that would be affected; get counsel.
- **Naming.** The project is independent and has no affiliation with or endorsement by DeepSeek. `README.md` states this; keep that disclaimer on any commercial page. Do not use DeepSeek marks, logos or an "official" label; review the "DSH"/"DeepSeek Harness" naming with counsel before paid branding.

## 3. Proposed boundary: open vs paid/hosted/enterprise

The boundary is **additive**. Paid capabilities are proposed as new modules or hosted services, not as gates on the current MIT code. Nothing in the right-hand column is built or committed in 0.13.0.

| Area | Stays open (MIT) | Proposed paid/hosted/enterprise (new; not built) |
| --- | --- | --- |
| Core runtime | `createAgent`/`createApp`, `tool()`, approvals, `approval.idempotencyKey`, receipts, reconcile, workflows, knowledge, connectors, gateway, capabilities layer, CLI, templates, client packages | — |
| Write guardrails | [Kernel spec](write-guardrail-kernel.md), [MCP approval proxy](mcp-approval-proxy.md), adapters; future `@yuhangwu97/dsh-app-guardrails` package is provisional and proposed to remain MIT | Hosted guardrail operations, managed policy packs or managed write-tool registry — only if validated |
| Studio | Console, app market, canvas, prompt center, model center, connector market, releases, runs, library, plugins, queue, schedules, webhooks, tenants, directory, members, keys, costs, evaluations, regressions, approvals, audit, production report | — |
| Approval inbox | Single-app approval inbox, approval/reviewer rules, `inbox.get`/`review`/`reconcile`, Feishu notifications, existing approval API | **New cross-application approval inbox** unifying approvals across apps and chat channels (for example Feishu, DingTalk, Slack), with routing/escalation/assignment beyond the current per-app inbox |
| Audit | Bounded audit journal (default 1,000 entries / 30 days), `record()`, `read()`, `verify()`, `prune()`, fingerprints, Studio operation events | **Long-term audit retention and compliance export**: immutable archive, legal hold, retention policies, signed exports and cross-tenant/fleet reporting |
| Identity | OIDC SSO, shared SSO sessions, directory members, RBAC roles, enterprise identity, API keys | **SSO/SCIM at scale**: SCIM provisioning/deprovisioning, multi-directory lifecycle, hosted identity administration, fleet-level policy — beyond the current OIDC and member directory |
| Deployment | Local loopback Studio, Docker Compose, private-deployment guides, PostgreSQL/HA schema, backups, verification scripts | **Private-deployment support/SLA**, managed hosting, upgrades/operations, dedicated environments, incident response |
| Docs/examples | This documentation site, tutorials, examples, tests, compatibility reports, offline demos | Paid training/workshops or a partner success program, if validated; docs themselves stay open |

Not proposed as paid: read-only Q&A, model gateway, knowledge/RAG, connectors, template scaffolding, local Studio, the guardrail kernel or MCP proxy, any current MIT feature, or access to the documentation. No paid feature will be created by removing or degrading an open one.

## 4. Pricing anchors (proposal; no prices set)

| Anchor | Proposed unit | Why it fits | Caution |
| --- | --- | --- | --- |
| **Managed write tools** | Per tenant per period (or per write-tool/connector operation under management) | The SDK's value is making a write safe — authorization, approval, idempotency, receipt and reconcile. Scope is easy to explain and audit. | A "managed tool" must be defined precisely; do not count read-only tools or every model call. Do not make the price depend on tool-call volume. |
| **Approval count** | Per managed approval workflow or per approved write/decision | Aligns with the human review the product protects; scales with business value rather than token spend. | Partners may prefer per-seat; define what counts (an approval, a stage, a retry?); include a free/limited tier and a pilot allowance. |
| **Not per token** | — | Tokens are volatile, provider-dependent and unrelated to the SDK's guardrail value; a token-based price would punish model experimentation and confuse the guarantee. | If model costs are passed through, keep them separate from SDK pricing. |
| **Not per seat (initially)** | — | Per-seat is simple but can block small teams and is hard to justify when only a few reviewers use the system. | Revisit if partners ask for team-wide SSO/SCIM; do not make it the default anchor. |

These are **anchors, not quotes**. No price is set; no billing code, checkout, license key or usage meter is proposed in 0.13.0. Validate in the design-partner interviews (see the [outreach kit](design-partner-outreach.md)): which of the two anchors matches how the partner already budgets, what they would pay for, and whether they prefer hosted or private deployment. Report the results; do not promise a price during the cohort.

## 5. Options and tradeoffs

| Option | Paid surface | Pros | Cons / risks | Recommendation |
| --- | --- | --- | --- | --- |
| **A. Hosted-service gating** | Hosted/enterprise services (cross-app inbox, audit archive, hosted SSO/SCIM, managed hosting) while the SDK and Studio stay MIT | No license change; no paywall on existing code; easy to explain; paid value is operated service | Requires operating a service; revenue tied to hosting; partners with private-deployment needs may still want support | **Recommended as the first step**; build only after validation |
| **B. New enterprise-only modules** | Separate package/repository with its own license, depending on the MIT SDK via public APIs | Clear boundary; no relicensing; private deployment can carry a paid module; works for air-gapped enterprises | More packages; need CLA/DCO and license headers; community may ask "why is this closed?"; avoid copying MIT code into paid files | **Recommended alongside A** for private deployments; keep open kernel/adapters |
| **C. Dual-license future modules** | New modules under a source-available or commercial license, with a commercial option | Can align with larger commercial use; preserves some visibility | Community distrust; legal complexity; CLA needed; conflicts with existing MIT expectations if applied to current features | **Not recommended for current modules**; consider only for a specific future module with counsel and a clear rationale |
| **D. Support/SLA only** | Paid support, training, private-deployment assistance and SLAs; all code stays MIT | Lowest friction; no license or packaging change | Predictable revenue is limited; difficult to scale; support burden | **Keep as a complement**; not the only model |

Recommended direction (for discussion): **A + B + D**. Keep every current MIT feature free; add a new paid enterprise/hosted surface only when partners show a concrete need and willingness to pay; keep the guardrail kernel, adapters, MCP proxy, CLI, templates, docs and basic Studio open; do not dual-license existing code; decide CLA/DCO and license headers before any paid module ships.

## 6. Decision gates and timeline

| Gate | Condition (proposed; adjust with real data) | What may happen | What must not happen |
| --- | --- | --- | --- |
| **G0 — 0.13.0** | Release docs/templates; no partners yet | Publish this proposal; keep all current features MIT; no license/billing code | No LICENSE change; no paid feature; no "commercial" claim in README/site |
| **G1 — Cohort** | Three design partners recruited (8-week loop, see [Design partners](design-partners.md)) | Onboarding with the 30-minute ERP tutorial and `procurement-feishu`; weekly check-ins | No billing; no pricing pressure; no production credentials in chat |
| **G2 — Validation** | At least 2–3 partners reach a **first approved write in staging**; at least 1 reaches production with a matched receipt and audit evidence (proposed threshold) | Review metrics, blockers and support cost; decide whether a paid surface is justified | Do not build billing because one partner asked; do not count demo-only runs |
| **G3 — Willingness to pay** | At least 2 partners name the same paid surface (for example cross-app inbox or audit retention) as a top-3 pain and say they would allocate budget/pay | Choose the option (A/B/C/D); interview pricing anchors; write the business case | No prices announced before this gate; no "standard" claims |
| **G4 — Legal/community** | Counsel reviews license, CLA/DCO, trademark/name, privacy/data-residency and partner contract; community-facing plan published | Choose paid package location, license text, headers and contribution policy | No paid release without legal review; no relicensing of MIT code |
| **G5 — Build/launch** | G2–G4 passed; implementation plan and support plan approved | Build the new module/hosted service; publish pricing only with the plan | No feature removal; no silent change to existing MIT behavior |

Timeline: 0.13.0 (docs only) → 8-week design-partner cohort → review at the end of the cohort → decide whether to proceed. **Do not build billing, checkout, license keys or a usage meter before G3/G4.** No date or price is promised here. If the cohort shows no repeated willingness to pay, keep everything MIT and continue with option D (support) only.

## 7. What stays free

- All current MIT code and features: core runtime, approvals, receipts, reconcile, workflows, knowledge, connectors, gateway, capabilities, CLI, templates, clients, docs, examples, tests.
- Studio: console, app market, canvas, prompt center, model center, connector market, releases, runs, library, plugins, queue, schedules, webhooks, tenants, directory, members, keys, costs, evaluations, regressions, approvals, audit, production report.
- Single-app approval inbox, approval/reviewer rules, `inbox.get`/`review`/`reconcile`, Feishu/webhook notifications, OIDC SSO, shared SSO, directory/RBAC, bounded audit journal and its `record()`/`read()`/`verify()`/`prune()` API.
- Guardrail kernel, MCP approval proxy, DSH approval adapter and future adapter contracts (proposed MIT), plugin-kit, browser client, Go/Python clients.
- The 30-minute ERP tutorial, `procurement-feishu`, `replenishment`, `returns` and all other templates; offline demos; local `--memory`/demo modes; the documentation site.
- No phone-home analytics or telemetry is added; OpenTelemetry is opt-in host configuration (see [Observability](observability.md)). No existing data is locked in, and no read-only feature is gated. Current users do not need an account, key or invoice to keep using what they use today.

## 8. Risks and mitigations

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| **Community trust** | An open-core move after MIT can look like a rug pull; forks and contributors may leave | Keep current features MIT; announce the boundary early; explain the reason; no relicensing; publish this decision; avoid "open" claims for paid-only features |
| **Forks** | MIT allows redistribution; a competitor can host/modify the code | Compete on operations, support, enterprise modules and ecosystem, not license restrictions; keep the brand/trademark distinct; do not rely on license enforcement |
| **Single maintainer/bus factor** | Support/SLA and hosted operations are hard to sustain alone | Price support explicitly; keep SLAs bounded; document operations; recruit help; do not promise 24/7 before capacity exists |
| **Support cost** | Partners may expect free consulting; paid surface can hide labor cost | Define scope and response times; use the design-partner cohort to measure hours; charge for private deployment/SLA or keep it best-effort |
| **License/CLA ambiguity** | Without a CLA, future relicensing or paid modules may be blocked by third-party contributions | Decide CLA/DCO before accepting affected contributions; get counsel; keep a history of copyright/license decisions |
| **Trademark/name risk** | "DSH"/"DeepSeek Harness" names may imply affiliation or endorsement; paid branding could conflict | Keep the independent-project disclaimer; do not use DeepSeek marks; get counsel on naming/branding before any commercial launch |
| **Paid feature creep** | Moving existing features or weakening the free tier would break trust | A written "what stays free" list; additive-only rule; review every paid proposal against this page |
| **Hosted compliance/data residency** | Hosted inbox/audit/SSO may hold enterprise data; partners need region, retention and deletion terms | Data-processing terms, region and retention choices, security review; no hosting until defined; do not send production data in the pilot |
| **Pricing metric gaming** | Per-tool or per-approval pricing can be gamed or misunderstood | Define the unit precisely; measure both anchors in the cohort; avoid token pricing; publish the definition with any price |
| **Docs/README overclaim** | Saying "open source" while gating features, or "standard" without proof, damages credibility | Keep the license table accurate; mark paid surfaces as proposed/not built; use "proposed" and "not legal advice"; update README/site when a decision is made |

## 9. Checklist for future code

Use this before adding any paid/hosted/enterprise module. It is a checklist, not permission; G4 legal review is still required.

- [ ] **No removal or relicensing of MIT code.** Do not delete, move or relicense existing MIT files to create a paid boundary. If a paid module needs an existing feature, call the public MIT API; do not fork it into a closed file without retaining the MIT notice.
- [ ] **Separate location.** Put new paid code in a separate package/repository (recommended) or an explicitly marked `enterprise/` package with its own `LICENSE`, `package.json` and `README.md`; never mix paid code into `src/`, `studio/src/`, `clients/` or `docs/` under the MIT LICENSE. The root `LICENSE` stays MIT; package `license` fields must match the actual license.
- [ ] **Dependency direction.** Paid modules depend on the MIT SDK's public exports; the MIT SDK, Studio, plugin-kit, CLI and guardrail kernel must not import the paid module. Tests for the MIT code must pass without the paid module installed.
- [ ] **License header / third-party notices.** Add the chosen license header to every new paid file; keep third-party notices and an SBOM; check dependency licenses (MIT/Apache/BSD are common; review copyleft/AGPL before use). Do not copy MIT code without its notice.
- [ ] **CLA/DCO and contribution policy.** Decide before accepting contributions; document it in `CONTRIBUTING.md`; keep the copyright/license history; do not retroactively apply a new CLA to past contributions.
- [ ] **Trademark/brand.** Keep the independent-project disclaimer; do not use DeepSeek/DSH marks or an "official" label; get counsel on the paid product name; separate the brand from the open-source project if needed.
- [ ] **Data/telemetry.** No phone-home telemetry/analytics, license key or account requirement in the MIT code; OpenTelemetry remains opt-in host configuration; no data collection without explicit consent; document what a hosted service stores and for how long.
- [ ] **Docs clarity.** Mark paid/hosted features as "proposed", "paid" or "enterprise" in README, site, errors and help; do not describe them as current or free; keep the free feature list accurate.
- [ ] **Pricing/usage.** Define the unit (managed write tools or approval count); meter only what is defined; no hidden token charges; no billing code until G3/G4; provide a free/pilot allowance if the model is usage-based.
- [ ] **Release and tests.** Separate paid releases/versioning from MIT releases; keep paid tests out of the MIT test suite; run the MIT suite, `check:layers`, `audit-surface`, `test:pack` and release checks without paid packages; do not make MIT builds depend on a private registry.
- [ ] **Legal review.** Counsel reviews license, CLA, trademark, privacy/data-processing, export and partner terms before launch; record the decision here and in the changelog.

## 10. Open questions

- Which paid surface do partners actually value: cross-app approval inbox, audit archive/compliance export, SCIM/SSO at scale, private deployment support, or managed hosting? Ask in the cohort; do not assume.
- Pricing anchor: managed write tools vs approval count; what is the unit, minimum and free/pilot allowance? Validate, then set a price.
- CLA or DCO: a CLA enables future relicensing/dual licensing but may deter contributors; a DCO is lighter but does not grant broad relicensing rights. Decide with counsel; do not adopt a CLA retroactively.
- Where does paid code live: separate package/repository vs in-repo `enterprise/`? Who owns the name, docs and support?
- Is `@yuhangwu97/dsh-app-guardrails` MIT? Proposal: yes, the kernel, adapters and MCP proxy stay MIT; any hosted operations would be separate. See [Write guardrail kernel](write-guardrail-kernel.md).
- Data residency, retention, deletion and security review for a hosted service; partner contracts, SLAs and support hours.
- Should the project ever dual-license a future module? If so, only a new module, with counsel, a clear rationale and a contributor policy; not the current core.
- How will forks and community editions be treated? MIT allows them; no license enforcement; compete on service and ecosystem.

## 11. Decision record

- **Date:** 2026-12-24. **Status:** proposal; no license change; no paid code; no prices; no CLA; not legal advice.
- **Current:** all packages and clients MIT; core `0.13.0` on npm; Studio, plugin-kit, browser client, DSH runtime and guardrails via GitHub Release v0.13.0 archives while first npm publication is pending; Go/Python independent.
- **Proposed:** open-core boundary additive and hosted/enterprise-oriented; pricing anchors managed write tools or approval count, not tokens; gates G0–G5; 3 design partners first; no billing before validation.
- **Next review:** at the end of the 8-week design-partner cohort. Update this page with partner findings, legal review and a decision; leave the [Design partners](design-partners.md) and [outreach kit](design-partner-outreach.md) pages as the operational kit.
