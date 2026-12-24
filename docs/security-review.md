# External security review plan

**Planning document. No external security review, penetration test, audit or certification has been completed at the time of writing.** No reviewer is engaged, no date is scheduled and no budget is committed. This page is a scope/checklist/evidence kit so an independent reviewer can assess the project; it is not a claim of assurance. The repository has a single maintainer. Use [SECURITY.md](../SECURITY.md) for private vulnerability reporting; do not send exploits to public issues.

Related: [Threat model](threat-model.md) · [Compliance mapping](compliance.md) · [SECURITY.md](../SECURITY.md) · [Isolation check](isolation-check.md) · [Production checks](production.md) · [Guardrails package](guardrails-package.md) · [MCP approval proxy](mcp-approval-proxy.md) · [Audit journal](audit.md) · [Migration 0.12 to 0.13](migration-0.12-to-0.13.md)

## 1. Status and scope

- **Current release:** `0.12.0` (core on npm; Studio, plugin-kit and browser client via GitHub Release archives while first npm publication is pending). No published 0.13.0.
- **Target of review (proposal):** the `0.13.0` release artifact that includes the core SDK, `@yuhangwu97/dsh-app-runtime-dsh`, `@yuhangwu97/dsh-app-guardrails`, Studio, plugin-kit and the browser client; the clients (Go/Python), the MCP proxy/guardrails adapters and the DSH plugin/capability worker. The 0.13.0 candidate is not published. The release-candidate branch may predate the DSH runtime split and the guardrails package; confirm the final package list from the release notes and `SHA256SUMS` before starting.
- **Review type (proposal):** design/threat-model review, manual code review, dynamic testing of the SDK/Studio/guardrail boundaries, and a focused penetration test of the HTTP/Studio/auth/SSRF/plugin-worker surfaces. Not a full company/ISO audit; not a certification.
- **Independence:** the reviewer must be independent of the maintainer and must not use production customer data or production credentials. Findings, retest and a public summary require mutual agreement; see [Disclosure](#7-disclosure-and-findings).

## 2. In scope

| Area | What to review | Entry points / evidence |
| --- | --- | --- |
| Core runtime and tools | `createAgent`/`createApp`, `tool()` authorization/approval order, input/output bounds, structured output, direct vs approval idempotency, `requiredTools`, error messages | `src/runtime/tool.ts`, `src/orchestration/tool-approval.ts`, `src/orchestration/durable.ts`, `src/runtime/agent.ts`, `docs/tool-approval.md`, `test/tool-approval.test.mjs`, `test/idempotency-key.test.mjs` |
| Durable approvals, receipts and recovery | CAS claims, reviewer separation/rechecks after restart, lost-reply reconcile, no resubmit, `reconcileOnError`/`readReceipt`, receipt/ledger binding, no cross-run business-key dedupe (verify gap) | `src/orchestration/durable.ts`, `src/orchestration/checkpoint.ts`, `src/connectors/receipt-connector.ts`, `docs/durable.md`, `docs/inbox.md`, `test/durable.test.mjs`, `test/checkpoint.test.mjs`, `test/workflow-durable.test.mjs` |
| Multi-tenant gateway and audit | Tenant admission, `authenticate`/`authorizeOperation` rechecks, TOCTOU around model/tool/audit, quota, audit journal HMAC/sequence/retention, `withheld`, Studio hooks; PostgreSQL RLS/bindings | `src/gateway/tenant.ts`, `src/gateway/http.ts`, `src/governance/audit.ts`, `src/knowledge/adapters/postgres-schema.ts`, `docs/audit.md`, `docs/postgres.md`, `test/audit.test.mjs`, `test/tenant*.test.mjs`, `test/integration/*postgres*.test.mjs` |
| Authn/authz: OIDC SSO, sessions, API keys | PKCE/issuer/audience/redirect/JWKS checks, session revocation, pending-login limits, console roles, API-key scope, origin/CSP/referrer, shared SSO sessions | `studio/src/console/sso.ts`, `studio/src/console/http.ts`, `studio/src/console/keys.ts`, `docs/sso.md`, `docs/shared-sso.zh-CN.md`, `test/console-sso.test.mjs`, `test/console-http.test.mjs`, `test/console.test.mjs` |
| Studio console and enterprise handlers | Admin/reviewer/auditor role checks, approval/review paths, version conflicts, body deadlines/limits, webhook signature/idempotency, capabilities endpoints, telemetry/audit | `studio/src/console/*.ts`, `docs/console.md`, `docs/webhooks.md`, `docs/studio.md`, `docs/capabilities.md`, `test/console-webhooks.test.mjs`, `test/audit-fixes-studio.test.mjs`, `test/studio-capabilities*.test.mjs` |
| Native web/notify capability packs | `web_search`/`web_fetch` SSRF/private/link-local/metadata blocks, redirects/credentials, host allow/deny, content-type/output caps; webhook HMAC, Feishu host/path validation, private-target rules, notification redaction/audit | `src/capabilities/web-provider.ts`, `src/connectors/notify.ts`, `docs/capabilities.md`, `docs/enterprise-capability-design.md`, `test/capability-web.test.mjs`, `test/capability-notify.test.mjs` |
| MCP and extensions | MCP URL validation, stdio/HTTP transport, MCP tool annotations (untrusted), tool-name collisions/aliases, args/output bounds, approval/proxy behavior; **guardrails MCP** HTTP/SSE static headers/headerProvider/OAuth/SSRF/redirect hardening; SDK `mcp-extensions` remains HTTPS/loopback validation only | `src/runtime/mcp-extensions.ts`, `src/runtime/mcp.ts`, `guardrails/src/mcp.ts`, `examples/guardrails/mcp-approval-proxy.mjs`, `docs/mcp.md`, `docs/mcp-approval-proxy.md`, `docs/guardrails-package.md`, `test/mcp*.test.mjs`, `test/guardrails-package.test.mjs` |
| Guardrails package and adapters | Kernel authorization/approval/idempotency/CAS/reconcile/audit + `argsHash`; MCP proxy classification; Vercel AI SDK and LangGraph real offline adapters; Mastra/Dify structural (do not treat as verified); file store mode/limits; **new P0 modules**: approval inbox (multi-level/SoD/delegation/escalation/channels), HTTP sidecar/OpenAPI gateway, audit export JSON/CSV/SIEM adapters, host-invoked reconcile worker, conformance suite, write recipes + mock ERP | `guardrails/src/{kernel,mcp,inbox,http,audit-export,reconcile,conformance,recipes,stores}.ts`, `guardrails/recipes/`, `examples/guardrails/mock-erp.mjs`, `guardrails/README.md`, `docs/guardrails-package.md`, `docs/write-guardrail-kernel.md`, `test/guardrails-package.test.mjs`, `test/guardrails-real-adapters.test.mjs`, `test/guardrails-p0-ops.test.mjs` |
| Plugin/capability worker | DSH child env scrub, loopback tokens, disabled shell/fs built-ins, first-turn tool inventory, warm worker, plugin allowlist/trust, tool registry/rollback, DSH 0.3 compatibility caveats; **not a sandbox** | `src/runtime/runner.ts`, `src/runtime/plugin-worker.ts`, `src/runtime/dsh-adapter/*`, `src/runtime/plugin-loader.ts`, `docs/capabilities.md`, `docs/community.md`, `docs/isolation-check.md`, `docs/plugin-catalog.md`, `test/plugin-worker.test.mjs`, `test/dsh-plugin.test.mjs` |
| HTTP sidecar (new P0 in tree) | Approval/guardrail HTTP sidecar: `/v1/authorize`, `/v1/approve`, `/v1/execute`, `/v1/receipts/:key`, `/v1/reconcile`, `/v1/audit`; auth fail-closed, tenant binding, body limits/deadlines, idempotency, error mapping, no body/args/output/token logging | `guardrails/src/http.ts`, `guardrails/src/inbox.ts`, `test/guardrails-p0-ops.test.mjs`, `docs/guardrails-package.md`; not an IdP/TLS/durable rate limiter; verify the final release and docs |
| Supply chain/release | Six packages, tarballs, `SHA256SUMS`, npm provenance/integrity, lockfiles, `npm ci --ignore-scripts`, pinned DSH `0.3.0-rc.4`, license/MIT, dependency review, publish workflow/read-back, no secrets in CI | `package.json`, six `package.json`/lockfiles, `scripts/check-release.py`, `.github/workflows/publish.yml`, `SECURITY.md`, `docs/distribution.md`, `docs/size-budget.md` |
| Docs/claims | No false "certified"/"sandbox"/"WORM"/"SOC2" claims; threat-model/compliance/README/security-review consistency; limitations match code | `README*.md`, `docs/threat-model.md`, `docs/compliance.md`, `SECURITY.md`, `docs/guardrails-package.md`, `docs/open-core.md` |

## 3. Out of scope / exclusions

- **Upstream DSH and third-party code:** DeepSeek Harness (`@deepseek-ai/*`), DSH plugins, community plugins, MCP servers, Dify/RAGFlow/Feishu/ERP/IdP implementations, the browse/package registry and the host's business services. The review covers the SDK's boundary/controls, not the security of those products.
- **Deployment infrastructure:** cloud accounts, IAM, network/firewall/WAF/DDoS, TLS termination, DNS, Kubernetes/Helm/Terraform (none provided), PostgreSQL/disk encryption, KMS/HSM, backup/restore operations, SIEM/log retention, physical security and the reverse proxy. These are deployer responsibilities.
- **Host application code, prompts, data and configuration:** the host's authorization/tenant mapping, approval policy, PII handling, retention, secret management, DLP, data residency, contracts/DPAs and provider spend limits.
- **No production data or credentials:** the review uses synthetic/staging data, disposable databases/containers and test IdPs. Production customer data, production secrets and real customer systems are out of scope.
- **No DoS/load tests on shared services, no provider spend, no social engineering, no physical access, no supply-chain attack on npm/GitHub, no legal/contract review, no SOC 2/ISO 27001/GDPR audit or certification.**
- **Unpublished code:** 0.13.0 candidate/new packages not yet published; the review target is the final release artifact. A review of `main` alone is not a release review.
- **Business model/open-core, pricing, partner program and support/SLA** are not security controls and are out of scope; see [Open-core boundary](open-core.md).
- **Documentation site/static site** outside the claims about security/compliance; the site build is not a security boundary.

## 4. Evidence and artifacts to provide

- [ ] **Source:** git tag/commit SHA under review; six package versions; `package.json`/lockfiles; `CHANGELOG.md` Unreleased entry; `SOURCE_COMMIT`/`SHA256SUMS`.
- [ ] **Artifacts:** six npm tarballs and the GitHub Release `SHA256SUMS`; npm `dist.integrity`/provenance read-back; dependency list (`npm ls --all` or lockfile); DSH runtime pins (`0.3.0-rc.4`); guardrails dependencies (`@modelcontextprotocol/client@2.2.0`, dev-only `ai@7.1.20`, `@langchain/langgraph@1.8.2`, `typescript`, `zod`).
- [ ] **Build/test evidence:** `npm ci --ignore-scripts`, `npm run build`, `npm test` (787 tests per README at the time of writing), `npm run test:pack`, `npm run check:layers`, `npm run check:docs`, `node scripts/audit-surface.mjs`, `node scripts/core-size.mjs`, `python3 scripts/check-release.py`, guardrails tests (`npm ci --prefix guardrails --ignore-scripts`, `npx tsc -p guardrails/tsconfig.json`, test files), `test/procurement-feishu.test.mjs`, `test/business-approval-idempotency.test.mjs`.
- [ ] **Security-specific evidence:** `SECURITY.md`, `docs/threat-model.md`, `docs/compliance.md`, `docs/validation/*.json`, `docs/production-checks.md`, `docs/isolation-check.md`, `examples/audit.mjs`, `scripts/isolation.mjs`, `docs/guardrails-package.md`, `docs/mcp-approval-proxy.md`, `docs/write-guardrail-kernel.md`, `guardrails/recipes/`, `examples/guardrails/mock-erp.mjs`.
- [ ] **Environment:** OS/Node/npm/PostgreSQL/pgvector versions; container image/OS; IdP test setup; test data/secrets (none real); network egress rules; date/time.
- [ ] **Known gaps:** list from [Threat model](threat-model.md) — no WORM/PDF/Helm/K8s/Terraform/SCIM/KMS, no external review/certification, single maintainer, MCP annotations untrusted, Dify/Mastra structural, no SBOM/Dependabot/CodeQL, no cross-process file lock; guardrails P0 modules are new in the tree (package README/docs may lag); audit export is in-memory, not WORM/durable; HTTP sidecar is not an IdP/TLS/rate limit; inbox channels structural; conformance is a self-check; recipes are contract skeletons. Do not spend review time "finding" known gaps; focus on validating them and finding new issues.
- [ ] **Access/logistics:** reviewer access to the repository/release artifacts; a disposable environment; no production credentials; findings in a private channel; mutual NDA if needed; no recordings without consent.

## 5. Reviewer checklist

**Design/threat model**
- [ ] Read `docs/threat-model.md`, `SECURITY.md`, `docs/compliance.md` and the relevant docs; check that assets, trust boundaries, controls, gaps and claims match the code.
- [ ] Verify no false "certified", "sandbox", "WORM", "immutable audit", "SOC 2/ISO/GDPR compliant" or "external review" claim; verify the independent-project/DeepSeek disclaimer.

**Authorization and approval**
- [ ] Try to bypass `authorize` via malformed input, unknown tool parameters, approval gates, caller-supplied principal/tenant, or model-provided authorization; check ordering (prepare → authorize → checkAccess → required → execute) and rechecks after predicates.
- [ ] Try self-approval, cross-tenant reviewer, rejected/pending execution, reviewer revocation before resume, replayed decision, modified summary vs stored input, and wrong approval IDs; verify restart rechecks.
- [ ] Verify `inbox`/Studio approval decisions require a different authorized user, and that `approval.required`/`reviewer` misconfiguration cannot silently execute (or document the risk).

**Idempotency, receipts and reconcile**
- [ ] Test same business key retry (one write), different business keys with same args (two writes), same-key-different-args (expected gap: no args binding), missing key (args-hash fallback warning), invalid key (INVALID_INPUT, no execute).
- [ ] Simulate lost replies, timeouts and aborts; verify `running`/unknown, read-only reconcile, no resubmit, CAS single winner, `reconcile` null, `MISSING_RECEIPT`; check the downstream must be idempotent.
- [ ] Check receipt lookup envelope/shape, reference validation, no receipt for failed/pending; check `createReceiptConnector`/`createBusinessReceiptConnector` paths.
- [ ] Verify no cross-run business-key dedupe for suspended approvals (known gap) and no downstream transaction guarantee.

**Tenant isolation and data access**
- [ ] Cross-tenant reads/writes, repeated tenant IDs, PostgreSQL RLS with wrong binding/purpose/login, `SET ROLE`, shared credentials, reader ACL/revocation during retrieval, conversation/task cross-user access.
- [ ] Studio tenant scoping, API keys (`keyId`/`keyApp`/`keyUser`), multi-tenant console handler/origin checks, capability policy tenant/app scopes, memory tenant+user ACL.
- [ ] Check shared-DB-credential risk (tenant reader setting) and whether the host verifies membership/active status.

**Authn/authz: SSO, sessions, API keys**
- [ ] OIDC issuer/audience/redirect/PKCE/JWKS/signature/expiry/nonce checks; wrong client/tenant; subject mapping; session revocation; pending-login limits/eviction; SSO cookie flags; login callback state.
- [ ] API-key create/rotate/revoke/scope, token format/entropy, no token in browser/localStorage; bearer handling; no-log/key-leak; CSRF/origin checks.
- [ ] No auth bypass through webhook/published/sidecar endpoints; body deadlines; error messages do not reveal auth details.

**Secrets, SSRF and outbound calls**
- [ ] Try secret leakage through prompts, tool args/results, approval summaries, errors, logs, audit, notifications, receipts, MCP headers/tool output, Studio errors; verify fixed error messages/redaction.
- [ ] Test `web_search`/`web_fetch`/notify against loopback/private/link-local/metadata, redirects, DNS rebinding, IPv4/IPv6 variants, credentials in URL, host allow/deny, content-type/output caps; verify timeouts/body caps.
- [ ] Test MCP `/mcp` URL validation (HTTPS/loopback, no credentials), stdio env; verify guardrails MCP HTTP/SSE SSRF/redirect/static headers/headerProvider/OAuth hardening (and SDK `mcp-extensions` still has only HTTPS/loopback validation); check no header/token leakage in errors/audit.
- [ ] Check RAG/Dify `baseURL` validation and host-configured endpoints; verify the host restricts egress/DNS and does not accept user-provided URLs.

**Audit, logging and PII**
- [ ] Audit HMAC/snapshot/sequence/head verification; tamper/delete/rollback attempts; retention/expiry/prune; `withheld`; `record` validation; reference validation; no prompts/args/answers/raw errors; fingerprints can correlate.
- [ ] Studio events/capability audit/guardrails audit: bounded, allowlisted, best-effort; no secrets/args/output; verify claim that these are not WORM/compliance archives.
- [ ] PII: memory text plaintext, receipt/summary/log leakage, approval summary, member names; default guardrail summaries may show args; host must redact.

**Plugin/worker and supply chain**
- [ ] DSH child env scrub/loopback tokens; disabled shell/fs; first-turn inventory check; plugin allowlist/trust; tool-name collision/alias; plugin worker output/abort/timeout; DSH plugin code execution is not a sandbox.
- [ ] Capability layer policy/allow/deny/quota/audit, tool aliases/original names, DSH absence; MCP tool annotations untrusted/read-write classification; verify `writeTools`/`readTools` override.
- [ ] Release integrity: tarballs/SHA256SUMS/npm provenance/integrity; exact versions/lockfile; `--ignore-scripts`; publish workflow read-back; no secrets in CI; new packages not published; license/MIT; no SBOM/Dependabot/CodeQL (known gap).
- [ ] New guardrails P0 modules (in tree, may lag package docs): approval inbox SoD/owner separation/delegation/escalation/no widening/tenant isolation/channel payloads; HTTP sidecar auth fail-closed/tenant/no logging; audit export allowlist/redaction/CSV formula-injection neutralization/SIEM structural payloads; reconcile worker no execute/no timers/attempts/backoff; conformance checks are honest pass/fail/skip, not certification; recipes are contract skeletons, not real ERP verification; argsHash same-key/different-args fails before execute.

**DoS/limits**
- [ ] Oversized bodies/tool outputs/conversations/queued tasks; slow/trickled bodies; SSO pending floods; per-tenant quotas; capability quota store; per-node vs shared limits; timeouts; provider spend controls.
- [ ] No edge/waf/DDoS/global rate limits; verify documented deployer responsibility.

**Findings**
- [ ] Triage by severity (Critical/High/Medium/Low/Info); reproducible PoC, affected version/commit/package, impact, recommended fix, evidence; separate new findings from known gaps; retest after fix; publish a coordinated summary only with agreement.

## 6. Timeline and budget (placeholders)

- **Date/engagement:** not scheduled. Placeholder: `[TBD]`.
- **Budget:** not set. Placeholder: `[TBD]`; scope can be reduced to a design/code review plus a focused penetration test.
- **Target start (proposal):** after a 0.13.0 artifact that includes the DSH runtime split and guardrails package is published, and after at least one design partner has reached a staging first approved write. This is a proposal, not a commitment.
- **Estimated effort (placeholder):** design/threat-model review `[TBD]`; manual code review `[TBD]`; dynamic testing `[TBD]`; penetration test `[TBD]`; retest `[TBD]`. No hours or fees are committed here.
- **Deliverables:** findings report (private), severity/impact, retest, public summary if agreed; no certificate is implied.

## 7. Disclosure and findings

- **Report privately:** use GitHub Private Vulnerability Reporting via [SECURITY.md](../SECURITY.md); do not open public issues/PRs for vulnerabilities. There is no `security.txt`, bug bounty or external security email documented; the GitHub advisory channel is the current route.
- **Coordinated disclosure:** give the maintainer reasonable time to investigate/fix; `SECURITY.md` targets 72 hours acknowledgement, 7 days triage and 30 days for high/critical fixes (or an agreed timeline). No public disclosure before a fix/advisory unless agreed; credit reporters unless anonymity is requested.
- **Review findings:** the reviewer sends a private report; the maintainer validates/triages, fixes, retests and records the change in the changelog/threat model. Known gaps (WORM/PDF/Helm/K8s/Terraform/SCIM/KMS, no SBOM/Dependabot/CodeQL, MCP annotations, Dify/Mastra structural, single maintainer) are not vulnerabilities by themselves but should be confirmed and tracked.
- **Scope changes:** any new boundary, package, credential, network call, approval path or audit/export feature discovered during review is reported as a scope change; the reviewer may expand only with mutual agreement.
- **No certification:** a completed review does not make the project SOC 2/ISO 27001/GDPR certified; see [Compliance mapping](compliance.md).
