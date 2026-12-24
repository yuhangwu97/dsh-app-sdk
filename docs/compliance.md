# Compliance mapping: SOC 2, ISO 27001 and GDPR

**Self-assessment mapping — not legal advice, not an audit and not a certification.** The project has **no SOC 2 report, no ISO 27001 certificate and no GDPR compliance certification**. No external auditor or assessor has reviewed it. No DPA, DPIA, records-of-processing, transfer mechanism or certification scope is provided. This page maps the SDK's current controls to common control areas so a deployer can start its own assessment; the deployer remains the controller/operator and must obtain its own legal, privacy and security review.

Related: [Threat model](threat-model.md) · [External security review plan](security-review.md) · [SECURITY.md](../SECURITY.md) · [Audit journal](audit.md) · [PostgreSQL](postgres.md) · [SSO](sso.md) · [Guardrails package](guardrails-package.md) · [Open-core boundary](open-core.md) · [Design partners](design-partners.md)

Status 2026-12-24: current published release is `0.12.0`; `main` carries Unreleased `0.13.0` changes (candidate, not published). `@yuhangwu97/dsh-app-runtime-dsh` and `@yuhangwu97/dsh-app-guardrails` are not published yet. The control status below is a snapshot; verify the final release before relying on it.

## 1. Control-area map (self-assessment)

| Control area | What the SDK provides today | Current gaps / who owns the rest |
| --- | --- | --- |
| **Access control / identity** | OIDC SSO (PKCE, exact issuer/audience/redirect, JWKS, expiry), shared SSO sessions, tenant members with `admin`/`reviewer`/`auditor`/`member` roles, employee identity/directory, API keys scoped to tenant/user/app, tenant-bound stores, API/gateway authorization hooks, guardrails approval inbox (owner/reviewer separation, SoD, no-widening delegation, tenant isolation), HTTP sidecar auth fail-closed | No MFA, no SCIM/automated joiner-mover-leaver, no privileged-access management, no break-glass workflow, no approval UI/real channel credentials; the deployer owns the IdP, MFA, directory lifecycle, account recovery and session revocation. `SCIM` is not implemented; it is a proposed future capability in [Open-core](open-core.md) |
| **Approval and processing integrity** | Approval-gated writes, reviewer separation, business-key idempotency (`approval.idempotencyKey`/connector `idempotencyKey`), CAS approval/receipt, `readReceipt`/`reconcile`, no resubmit on lost reply; guardrails kernel `argsHash` (same key/different args fails), host-invoked reconcile worker, approval inbox (multi-level/SoD/delegation/escalation), HTTP sidecar; no background worker for the SDK approval flow | No distributed exactly-once transaction; the downstream ERP/MCP must be idempotent and store the receipt atomically; no cross-run business-key dedupe for suspended SDK approvals; default `reconcile` null; reconcile worker has no timers/durable attempts; inbox channels structural/no real delivery; the host validates business rules and amounts |
| **Audit and logging** | Tenant audit journal (HMAC-SHA256 authenticated snapshot, sequence/head `verify`, `read`/`record`/`prune`, `withheld`), Studio operations events, capability audit events, guardrails allowlisted audit events; guardrails `createAuditExporter` bounded JSON/CSV + structural Splunk HEC/Elastic/Teams adapters; no prompts/args/answers/raw errors | **No WORM/immutable archive, no legal hold, no PDF export, no durable/central SIEM, no built-in central log retention**; journal default 1,000 entries/30 days; Studio events 1,000 rolling; capability/guardrail audit best-effort/bounded; guardrails export is bounded in-memory, not WORM/durable; global journal has no CSV; the host must ship exports to SIEM/immutable storage and set retention |
| **Encryption / key management** | Audit HMAC key (≥32 bytes per tenant), OIDC/JWKS verification, TLS is expected at the deployer proxy, file stores `0600`/atomic writes, secrets are host-held, no telemetry | **No KMS/HSM, no envelope encryption, no built-in encryption at rest, no built-in key-rotation/escrow**; database/disk encryption, secret-manager use and rotation are the deployer's; changing the audit HMAC key/retention requires a migration |
| **Data residency / retention** | Data stays in the self-hosted store the deployer chooses (PostgreSQL/files); audit/journal retention is configurable; memory/registry stores are bounded; receipt/checkpoint retention is host-owned | **No built-in region routing, multi-region replication, residency controls or automatic deletion/TTL for checkpoints/receipts/memory**; no data-transfer mechanism; hosting/data residency is a deployer/contract decision; hosted/multi-region services are not implemented |
| **PII and data minimization** | Audit journal excludes prompts, answers, tool arguments, raw errors and raw receipt references; fingerprint domains (actor/tool/model/document/revision/reference); guardrails audit is PII-free/allowlisted; guardrails audit export allowlists/redacts JSON/CSV (formula-injection neutralization) before SIEM delivery; memory is opt-in/tenant+user scoped; minimal error messages | Fingerprints are pseudonymous and can correlate; host logs, traces, approvals summaries, receipts, memory text and knowledge data may contain PII; no DLP, no classification/tagging, no universal redaction; guardrails/MCP default summaries may show non-secret args; guardrails inbox/HTTP sidecar may carry approval/business data in memory; the host must redact and provide notice/consent |
| **Incident response** | `SECURITY.md` private reporting and response targets (72 h acknowledgement, 7 days triage, 30-day target for high/critical); audit/logs for investigation; backup/recovery and isolation checks in docs | No dedicated security team, no formal IR plan/runbook, no on-call/SLA, no breach-notification process, no forensics/evidence handling; single maintainer; the deployer must have its own incident response and customer notifications |
| **Vendor/supply chain** | Exact version pins, lockfiles, `--ignore-scripts`, SHA256SUMS, npm provenance for core 0.12.0, six-package release pipeline with OIDC trusted publishing/read-back, DSH `0.3.0-rc.4` pin, plugin allowlist/trust/review, third-party license files | No documented SBOM, Dependabot, CodeQL or continuous dependency scanning; no formal vendor-risk/third-party assessment; DSH/plugins/MCP/Dify/RAGFlow/Feishu/ERP/IdP security is out of scope; single maintainer |
| **Change management / SDLC** | `CONTRIBUTING.md` versioning/release cadence, layer guard, test suite (README: 787 tests), `test:pack`, release checks, changelog, code of conduct, pull-request checklist | Single maintainer; no formal change-advisory board or independent code review; no mandatory branch protection/signed commits documented; no security training/background checks; no external audit |
| **Availability / resilience** | Quotas/concurrency/timeouts, request body limits, PostgreSQL RLS/checkpoints/receipts, backup/recovery guides, HA/Patroni examples, production/load/recovery checks | No Helm/Kubernetes/Terraform deployment, no certified HA/SLA, no multi-region/DR certification, no built-in edge DDoS/WAF/global rate limit; the deployer owns infrastructure/backup/DR and provider spend limits |

## 2. SOC 2 (Trust Services Criteria) — self-assessment

| TSC area | Current mapping | Status / gap |
| --- | --- | --- |
| **CC1 Control environment** | Code of conduct, contributing guide, security policy, license, independent-project disclaimer | No formal governance/oversight board, HR checks, security training or assurance program; single maintainer |
| **CC2 Communication** | README/docs/SECURITY.md, changelog, vulnerability-reporting channel | No formal internal/external reporting process, no security awareness program, no SLA/contractual commitments |
| **CC3 Risk assessment** | [Threat model](threat-model.md), known-gaps list, internal hardening/audit fixes | No formal enterprise risk assessment, no annual review evidence, no external validation |
| **CC4 Monitoring** | Tests, CI, release read-back, audit/operations docs, production checks, guardrails audit export + structural SIEM adapters | No SOC 2 monitoring/alerting, no built-in SIEM, no continuous compliance monitoring, no auditor |
| **CC5 Control activities** | Approval/idempotency/receipt controls, layer gate, release checks, secret/error/SSRf controls | No formal control owner/matrix, no segregation of duties, no independent testing |
| **CC6 Logical/physical access** | OIDC SSO, RBAC, tenant isolation, RLS, API keys, least-privilege guidance | No SCIM, MFA, PAM, physical security or data-center controls; no independent access review/certification |
| **CC7 System operations** | Quotas, timeouts, audit, recovery/incident docs, isolation/production checks, host-invoked reconcile worker/audit export | No built-in SIEM, no formal incident management, no 24/7 operations, no WORM/immutable audit |
| **CC8 Change management** | Versioning policy, tests, PR checklist, release pipeline, changelog | No formal CAB/independent review, no segregation of duties; single maintainer |
| **CC9 Risk mitigation / vendors** | Dependency pins, lockfile, hashes, provenance, plugin review/trust gates | No SBOM/vendor-risk program, no continuous dependency scanning, no DSH/third-party assurance |
| **A Availability** | Quota/timeouts, backup/recovery guides, HA examples, production checks | No certified HA/SLA, Helm/K8s/Terraform, multi-region DR, DDoS/WAF or formal BCP |
| **PI Processing integrity** | Approval/idempotency/receipt CAS/reconcile, guardrails, error handling | No distributed exactly-once; downstream must be idempotent; no formal PI testing/audit |
| **C Confidentiality** | Tenant isolation, access control, audit redaction, secret boundaries | No DLP, KMS/at-rest encryption, classification or data-loss monitoring; host must add |
| **P Privacy** | Data minimization in audit, no telemetry, opt-in memory, tenant/user ACL | No consent management, DPIA/records, DSR workflow, retention automation, DPA; not a privacy certification |

## 3. ISO 27001 (Annex A areas) — self-assessment

| ISO 27001 area | Current mapping | Status / gap |
| --- | --- | --- |
| **A.5 Policies** | `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, threat model | No formal information-security policy set, management review or documented control objectives |
| **A.6 Organization** | Maintainer contact, private vulnerability channel | No security organization/roles, no segregation of duties, no external review |
| **A.7 Human resources** | Contributor conduct/guidelines | No background checks, security training, disciplinary process or onboarding/offboarding |
| **A.8 Asset management** | Asset list in threat model, dependency/version inventory, license files | No asset register/classification/tagging, no SBOM, no data-owner model |
| **A.9 Access control** | OIDC SSO, RBAC, tenant boundary, API keys, RLS | No SCIM, MFA, PAM, periodic access review; IdP/directory lifecycle is the deployer's |
| **A.10 Cryptography** | Audit HMAC, OIDC/JWKS; TLS is deployer | No KMS/HSM, envelope encryption, at-rest encryption, key lifecycle/rotation/escrow |
| **A.11 Physical/environmental** | None (self-hosted/deployer) | Fully out of scope; deployer/cloud provider |
| **A.12 Operations security** | Tests, release checks, audit, quotas, monitoring docs | No SIEM, formal change/incident management, malware/backup certification, logging retention |
| **A.13 Communications** | TLS/egress/SSRF guidance, webhook/Feishu controls | No network segmentation, DDoS/WAF, formal network security or transfer controls |
| **A.14 System acquisition/development** | Layer gate, tests, release pipeline, threat-model review | No formal secure-SDLC, independent code review, security testing in CI (SAST/DAST/CodeQL), signed commits |
| **A.15 Supplier relationships** | Dependency pins/hashes/provenance, plugin review/trust | No SBOM, vendor-risk assessment, DSH/third-party assurance, contract review |
| **A.16 Incident management** | `SECURITY.md` reporting/targets, audit/logs | No formal IR plan, breach notification, forensics, lessons-learned process, on-call |
| **A.17 Continuity** | Backup/recovery/HA guides, restore checks | No certified BCP/DR, RTO/RPO commitment, multi-region, Helm/K8s/Terraform |
| **A.18 Compliance** | This mapping, license/MIT, IP/independent disclaimer | No legal/compliance review, no certification, no records/retention matrix, no export/transfer review |

## 4. GDPR (self-assessment; not legal advice)

| GDPR topic | Current mapping | Gap / deployer responsibility |
| --- | --- | --- |
| **Lawful basis / transparency (Art. 5/6/12–14)** | No telemetry or silent data collection; audit minimises content; README/docs describe data flows | The deployer must establish lawful basis, notices and transparency; no consent/notice UI; no DPO |
| **Data minimization (Art. 5(1)(c))** | Audit excludes prompts/answers/args/raw errors; guardrails audit allowlisted; memory is explicit/opt-in; fingerprints | Host logs, receipts, summaries, memory, knowledge and conversations may contain personal data; no DLP/classification; the host must minimize |
| **Security (Art. 32)** | Tenant isolation, RBAC, approval/idempotency, HMAC audit, secret boundaries, SSRF controls, private vulnerability channel | No KMS/at-rest encryption, MFA, SCIM, WORM, formal IR, external audit or certification; the host/cloud must add |
| **Processor obligations (Art. 28)** | No hosted service/SaaS processing today; SDK runs in the deployer's environment; no telemetry | **No DPA template or subprocessor list**; the deployer must sign DPAs with its subprocessors (cloud, model provider, Dify/RAGFlow, Feishu, ERP, IdP) and verify their terms |
| **Records of processing (Art. 30)** | Audit journal/Studio/capability events are operational records, not a GDPR processing register | The deployer must maintain records; audit is bounded and pseudonymous, not a full processing record |
| **Data subject rights (Art. 15–22)** | No built-in DSR/export/erasure workflow; opt-in `memory_forget` for memory; audit `prune`; store-specific deletion | The deployer must implement access/rectification/erasure/portability/objection; no automated DSR, retention or deletion across all stores |
| **DPIA (Art. 35)** | Threat model/compliance mapping can feed a DPIA | No DPIA template or high-risk assessment; the deployer must assess its Agent use case and approve |
| **Breach notification (Art. 33/34)** | `SECURITY.md` private reporting/response targets | No formal breach-notification process; the deployer must meet 72-hour/other obligations and notify customers/authority |
| **International transfers (Art. 44–49)** | No built-in residency/transfer mechanism; self-hosted deployment | The deployer chooses region/data centers/model providers and must implement transfer safeguards; no SCC/BCR template; hosted services are not implemented |
| **Consent / cookies** | No telemetry/cookies in the SDK; the demo uses loopback/synthetic data; static site has no third-party analytics | The deployer's application may use cookies/analytics; it must obtain consent; no cookie banner/consent manager |
| **DPO / EU representative** | None | The deployer/controller must assess and appoint as required |
| **Automated decision-making (Art. 22)** | Human approval/review is a core control; no fully automated high-impact writes by default | The deployer must assess whether its use constitutes automated decision-making; approvals must be genuine human review |

## 5. PII, KMS and audit retention (practical notes)

**PII.** Audit journal fields are pseudonymous fingerprints (actor, tool, model, document, revision, specialist, reference); they can be correlated and are still personal data. The journal excludes prompts, answers, tool arguments, raw errors and raw receipt references, but:
- `approvals[].summary` and member names in Studio are personal/business data.
- Host logs, error observers, traces, model prompts/outputs, Dify/RAGFlow/MCP/Feishu payloads and ERP data may contain PII.
- Memory records are plaintext in the in-memory/file store (`0600`), no encryption at rest; no silent capture; writes are approval-gated.
- Receipt/checkpoint rows and guardrail receipts may contain business data; no DLP/classification; default guardrail/MCP summaries may show non-secret args.
- The host must classify, minimize, redact, encrypt, set retention/deletion and provide notice/consent. No built-in DLP, anonymization, PII scanner or data-subject-request workflow is provided.

**KMS/encryption.** No KMS/HSM integration, envelope encryption, at-rest encryption, key rotation/escrow or hardware-backed keys. File stores use atomic `0600`; audit HMAC key is a host secret (≥32 bytes per tenant); OIDC uses JWKS. Database/disk encryption, secret-manager integration, key rotation and access to the audit HMAC key are the deployer's responsibility. Changing the audit HMAC key or its retention settings requires an explicit migration (old snapshots become unreadable/expired). Do not reuse the audit key as an encryption key or store it with the data.

**Audit retention/WORM.** The audit journal is a bounded HMAC-authenticated snapshot (default 1,000 entries/30 days; configurable 2–10,000 entries and a positive duration). Studio events (1,000), capability audit and guardrails audit (500) are bounded/best-effort. New guardrails `createAuditExporter` provides bounded in-memory JSON/CSV (allowlisted/redacted) and structural Splunk HEC/Elastic/Teams adapters; **no WORM, immutable/durable archive, legal hold, PDF export, built-in central SIEM export or certified retention** is implemented. Save `verify()` `{count, sequence, head}` externally and archive signed snapshots/guardless exports to immutable storage with the partner's retention; schedule `prune`; a valid old snapshot or missing row can look authentic in isolation; a later sequence alone does not prove continuity. The host must define retention, legal hold, deletion and audit access; no built-in compliance archive.

## 6. Data residency and DPA notes

- **No built-in region routing or residency control.** Data resides in the PostgreSQL/filesystem/object store and cloud region the deployer chooses. The SDK does not replicate, transfer, encrypt at rest or delete data across regions. There is no multi-region or hosted service.
- **Data flows:** the host application, model provider (if configured), ERP/OA/warehouse, Dify/RAGFlow, MCP servers, Feishu/webhook, IdP and the deployer's logging/SIEM are separate processing locations. The SDK itself has no telemetry; npm/GitHub are supply-chain, not runtime processors. Audit/Studio records stay in the deployer's stores.
- **DPA:** no DPA template, subprocessor list, SCC/BCR template, transfer-impact assessment or data-processing schedule is included. The deployer/controller must sign DPAs with its subprocessors and verify their terms; the project's MIT license is not a DPA or a service-level agreement.
- **Hosted/paid services:** any future hosted service (cross-app inbox, audit archive, SSO/SCIM) would need its own DPA, residency and security review; it is a proposal in [Open-core](open-core.md), not a current service. Do not treat the current self-hosted SDK as a hosted processor.
- **DPIA/records:** the [Threat model](threat-model.md) and this page can feed a DPIA/records assessment, but no DPIA, RoPA or compliance certificate is provided. The deployer must assess the Agent use case, data categories, human review, automated decision-making and transfer risk.

## 7. What would be needed for SOC 2 / ISO 27001 (not a plan or commitment)

A certification would require, at minimum: an agreed scope and trust-services criteria; documented policies/procedures; roles and responsibilities (not a single maintainer); risk assessment and treatment; access/change/incident/vendor/continuity controls with evidence; security awareness/training; independent internal audit/management review; an external auditor and observation period; remediation of the gaps above (WORM/immutable audit, KMS/encryption, SCIM/MFA, SBOM/vendor risk, IR plan, Helm/K8s/Terraform/HA, DPA/records, external review/pentest); and a compliance owner. None of this is committed or scheduled. A future review/pen-test plan is in [External security review plan](security-review.md).

## 8. Gaps summary

| Gap | Impact | Owner / next step |
| --- | --- | --- |
| No SOC 2/ISO 27001/GDPR certification, external audit or pentest | Customers cannot rely on an independent assurance report | Plan external review; engage counsel/auditor; do not claim certification |
| WORM/immutable audit, legal hold, PDF export, durable/central SIEM not implemented | Audit cannot be the sole compliance evidence; bounded retention; guardrails JSON/CSV export is in-memory/structural | Host archives signed snapshots/guardless exports to immutable storage/SIEM; future product decision |
| No Helm/Kubernetes/Terraform, certified HA/DR, SLA | No turnkey regulated deployment | Deployer provides IaC/HA/DR; no SLA is offered |
| No SCIM, MFA, PAM, approval UI/real channels, access certification | Identity lifecycle is manual/IdP-dependent; guardrails inbox/HTTP sidecar are new and structural for channels | Deployer supplies SCIM/IdP/MFA/channels/UI; SCIM is a future proposal |
| No KMS/HSM, envelope encryption, at-rest encryption, key rotation | Key management is host-dependent | Deployer supplies KMS/DB encryption/secret manager; no built-in KMS |
| No DPA template, RoPA, DPIA, DSR/consent/transfer workflow | GDPR obligations remain with the controller | Obtain legal/privacy review; sign DPAs; build DSR/retention/notice |
| No formal incident response/security team, single maintainer | Limited 24/7 response/capacity | Best-effort `SECURITY.md` channel; hire/contract support; do not promise SLA |
| No SBOM/Dependabot/CodeQL/continuous dependency scanning | Supply-chain visibility is limited | Add dependency scanning/SBOM; third-party plugin/DSH risk review |
| PII/DLP/classification/retention automation missing | PII may remain in logs/receipts/memory/approvals; guardrails audit export only allowlists/redacts configured fields | Host redacts/classifies/encrypts/sets retention; no built-in DLP |
| MCP annotations untrusted; Dify/Mastra structural; guardrails P0 modules new/in tree | Classification/adapter claims are not guarantees; package docs may lag new inbox/HTTP/audit export/conformance/recipes | Host forces `writeTools`/validates Dify/Mastra; verify final docs/package; do not treat annotations or conformance self-check as certification |

## 9. Evidence and next steps

- Evidence: [Threat model](threat-model.md), [External security review plan](security-review.md), [SECURITY.md](../SECURITY.md), [Audit journal](audit.md), [PostgreSQL](postgres.md), [SSO](sso.md), [Guardrails package](guardrails-package.md), [Production checks](production.md), [Isolation check](isolation-check.md), `docs/validation/*.json`, test suite (README: 787 tests; 115 test files at the time of writing).
- Next steps (proposal, not commitment): external review/pentest; legal review of DPA/GDPR/hosted plans; decide WORM/KMS/SCIM/Helm/Terraform scope; add SBOM/dependency scanning/IR plan; formalize control ownership/evidence; publish a security/compliance summary only with real evidence and counsel review. Do not claim certification before an auditor issues one.
- This page is not legal advice. Consult qualified counsel/privacy/security professionals for your jurisdiction, data, contracts and certification scope.
