# Design partner program

A working kit for the first three design partners of the enterprise write workflows (procurement, expense, replenishment and refund approvals). **Status: proposed. No design partners have been confirmed or quoted here.** Use this page to run the program, not as evidence that it has already happened.

Related: [30-minute ERP integration tutorial](erp-integration-30min.md) · [Audit report sample](audit-report-sample.md) · [Outreach kit](design-partner-outreach.md) · [Template convergence](template-convergence.md) · [Open-core boundary](open-core.md) · [Replenishment](replenishment.md) · [Business templates](business-templates.md) · [Audit journal](audit.md) · [Console](console.md)

## Who this is for

Target teams that already run an ERP, OA, expense or ticketing system with a **write API** and a real human review step, and want an Agent to prepare or submit a write without letting the model commit it unreviewed.

Good fit:

- A named business owner (procurement, finance or operations) who currently approves purchase requests, expenses, refunds or stock transfers.
- A staging or sandbox instance of the target system, with test credentials and a way to read back a receipt by request ID.
- One engineer who can run Node.js, keep server-side secrets and own the deployment.
- A low-risk first write (for example a purchase request under an approval threshold) that a real reviewer can approve during a pilot window.
- Willingness to try the SDK with synthetic data before pointing it at real records.

Poor fit:

- Read-only Q&A only, with no write or approval step.
- No staging system, no receipt lookup, or no reviewer who can be available during the pilot.
- A requirement for the SDK to replace the ERP/approval system or to auto-approve writes.
- Production customer data or credentials in the first session.

## The three-partner goal

Recruit **three** teams in one 8-week cohort. The point is not three logos: it is three independent paths from `dsh-app init procurement-feishu` to a **real approved write** in production, with the friction written down. Use the [outreach kit](design-partner-outreach.md) for target profiles, channels, email templates, the 30-minute call script and the onboarding checklist.

**North Star:** an approved write in **production** that a real reviewer approved and a real receipt matched, using the SDK without hand-patching its stores.

Sequence matters: **staging first, production only after the lost-reply drill passes.** A partner that cannot reach staging is not a failure of the program — it is a finding about onboarding.

What partners get:

- Weekly 30-minute pairing with an engineer; a private channel for blocking questions.
- A review of their connector, approval policy, idempotency keys and receipt lookup.
- Prioritized fixes for bugs that block the first approved write.
- Early access to the primary templates and the convergence plan; input into the [template convergence](template-convergence.md) order.
- An anonymized case note only if they approve the wording.

What we ask:

- One named engineering contact and one named business reviewer.
- Attend the weekly check-in; report where the flow got stuck, with redacted logs.
- Use synthetic or staging data first; no production credentials in chat, tickets or the repository.
- Give permission before we publish any quote, name or metric about them.

## Onboarding

### Step 1 — Qualify (30 minutes)

Confirm the write, the system, the reviewer and the first value. Ask: which operation do you want the Agent to prepare? Who approves it today? How do you read the receipt today? What is the lowest-risk request we can test? What is your staging URL and test account process?

Exit: a one-page intake with target operation, approver, staging path and success measure.

### Step 2 — Run the offline template (Day 1, ≤ 30 minutes)

Generate the project, install, and run the demo with **no database and no network** (the explicit memory/demo mode; see [the tutorial](erp-integration-30min.md#2-run-the-offline-demo)). Record the exact time and every error. The demo must not send Feishu messages or contact the ERP.

Exit: one local receipt, one printed approval summary.

### Step 3 — One read path in staging (Days 2–5)

Wire one read-only ERP tool (`getPurchaseOrder`, `getBudget`, or the equivalent) with server-side credentials. Do not enable a write yet. Verify permission denial for a user who should not see the record.

Exit: read-only run in staging returns the real record and is audited; no write tool enabled.

### Step 4 — Approval and idempotency (Week 2)

Configure the approval policy: who may approve, in what order, and the threshold. The template passes `idempotencyKey: ({ quoteId }) => quoteId` to `defineConnector`; its default `required` is `true`, so the approval route still uses the approval run's durable key. If you add a conditional direct write (`required` returns `false` below a threshold), the SDK uses that business key (or `approval.idempotencyKey` on a custom `tool()`); always choose a stable business identifier such as the purchase request ID, never the arguments hash. Keep durable storage: PostgreSQL for checkpoints and receipts is the production default; memory is only for the demo. See [the tutorial](erp-integration-30min.md#4-approval-policy-and-idempotency) and [tool approval](tool-approval.md).

Exit: a staging write pauses, a second user approves, one write occurs, and a retry with the same request ID does not write again.

### Step 5 — Receipt, reconcile and audit (Week 3)

Exercise a lost reply: after the write commits, drop the response and reconcile with the original idempotency key. Confirm only one purchase order exists (the ERP's write counter may count POST attempts; count committed orders) and one receipt lookup. After wiring the signed audit journal, produce the [audit report sample](audit-report-sample.md) for that request from the SDK journal and Studio console records.

Exit: the lost-reply drill passes; the reviewer, decision, time, tool activity and receipt can be shown on one page.

### Step 6 — Production gate (Weeks 4–6)

Review the production checklist in the tutorial: dedicated database role and schema, secrets in a secret manager, HTTPS and origin settings, Feishu webhook and secret, backup/restore, retention, least-privilege directory/reviewer mapping, and monitoring for `MISSING_RECEIPT`. Do a staging rehearsal with the production configuration. Then allow one low-value production write with a real reviewer.

Exit: first approved write in production with a matched receipt and audit rows. No duplicate writes.

### Step 7 — Handoff and feedback (Weeks 7–8)

Review the run, the values, the docs and the blockers. Decide together whether to expand to a second operation.

## Weekly check-in questions

Keep it to 30 minutes; ask the same questions each week so trends are visible.

| Question | What we are looking for |
| --- | --- |
| Where did you get stuck since the last call? What did you try? | The actual blocker, not a summary. Time lost. |
| How many minutes from a clean checkout to the offline demo? | Onboarding friction; target ≤ 30 minutes. |
| How many minutes to the first read in staging? | Integration friction; target ≤ 2 days. |
| Did the approval show the reviewer what they needed? Who was the reviewer and how long did it take? | Approval friction; reviewer identity, evidence and latency. |
| Did any write feel uncertain? Did you reconcile it? What did the receipt say? | Duplicate risk, receipt clarity, `MISSING_RECEIPT` handling. |
| Could an auditor answer “who approved this, when, and what receipt?” in under 5 minutes? | Audit evidence usability. |
| What did the docs or template say that was wrong or missing? | Documentation accuracy; do not rely on memory. |
| What would stop you from enabling this for a second operation? | Expansion blockers and next roadmap input. |

Record the answers in the partner's private channel with a one-line date and owner. Redact secrets, names of customers and raw ERP payloads.

## Success criteria

**Primary (North Star):** a real reviewer approves a real write in **production**, the receipt matches, and the request can be reconstructed from the audit evidence without manual archaeology.

Staged milestones (reviewed weekly):

| Milestone | Target | Evidence |
| --- | --- | --- |
| Offline demo | Day 1, ≤ 30 minutes | Local run output with a receipt; no database or network. |
| One read in staging | Week 1, ≤ 2 days | Read tool returns the staging record; an unauthorized user is denied. |
| First approved write in staging | Week 2–3 | Pending → reviewer → one write; receipt matched. |
| Lost-reply reconciliation | Week 3 | One write and one receipt lookup; no second write. |
| Audit report | Week 3 | Reviewer, decision, time, tool activity and receipt on one page. |
| First approved write in production | Week 6–8 | Real reviewer, real receipt, audit rows retained. |

Guardrails (stop and fix before expanding): no duplicate write after a lost reply; no auto-approval by the applicant; no cross-tenant read; no secret or customer data in a repository, ticket or model prompt without approval; no production write without a reviewer identity.

The numbers above are targets, not results. Do not quote a metric as achieved until the partner confirms it and the evidence is recorded.

## Data and security handling

- **Start synthetic.** The generated template's default demo uses synthetic records and an in-memory store. Use it before touching real data.
- **Staging first.** Prefer a staging ERP/OA instance with test accounts. Do not point a new connector at production writes.
- **Secrets stay server-side.** Provide ERP credentials, database URLs, `FEISHU_WEBHOOK_SECRET` and model keys through environment variables or a secret manager. Never paste them into a ticket, chat, prompt, template file or audit report.
- **Least privilege.** Grant the connector only the operations in scope; use a dedicated database role and schema for checkpoints and receipts. Do not give the Agent broad ERP admin rights.
- **Approval is a separate identity.** The applicant must not be able to approve their own request. Do not copy the template's demo reviewers into production.
- **Model transmission.** Confirm which request fields, tool results and documents may be sent to the model provider; the demo's scripted model sends nothing. Live model calls may incur charges.
- **Audit contains pseudonyms, not payloads.** The SDK audit journal fingerprints users, tools, models, documents and receipt references and excludes prompts, answers, tool arguments and raw errors. Treat fingerprints as personal data: they can be correlated. Do not add raw customer records to the journal.
- **Retention.** Audit journals and Studio records are bounded rolling stores, not compliance archives. Agree retention, deletion and export with the partner; archive signed snapshots or reports to the partner's approved store.
- **Feedback data.** Share redacted logs and screenshots only. Get consent before recording calls or publishing any case note, quote or metric.

## Feedback loop to the roadmap

1. **Weekly triage.** The pairing engineer records each blocker as: `docs`, `template`, `connector`, `approval`, `receipt/reconcile`, `audit` or `setup`. Assign an owner and a next step.
2. **Blockers beat backlog.** A bug that blocks a partner's first approved write is prioritized over new surface area. Fixes that require a behavior change are flagged as such; do not silently change a partner's running configuration.
3. **Demo and docs fixes ship with the fix.** If a partner was misled by a template or page, update that page in the same change and tell the partner what changed.
4. **Every two weeks, review the cohort.** Compare the three partners' time-to-first-write, recurring blockers and approval friction. Feed the top two items into the next iteration of the [template convergence](template-convergence.md) plan and the onboarding docs.
5. **Publish only with permission.** Anonymized learnings may be published after the partner reviews the wording. No invented partner names, logos, quotes or results.

## Eight-week loop

| Week | Partner activity | SDK team activity | Exit condition |
| --- | --- | --- | --- |
| 0 | Recruit and qualify three teams | Prepare intake, staging checklist and demo | Three signed intakes; each has a reviewer and staging path |
| 1 | Run the offline demo; wire one read tool | Pair on the connector and identity setup | Offline demo ≤ 30 min; read works in staging |
| 2 | Configure approval policy and idempotency key; first staging write | Review policy and receipt lookup | Approved write in staging; retry does not duplicate |
| 3 | Lost-reply drill; produce audit report | Review audit export and reconcile evidence | One write and one lookup; report shows reviewer + receipt |
| 4 | Harden staging: backups, secrets, monitoring | Production-readiness review | Production checklist signed off |
| 5 | Rehearse production config in staging | Pair on the cutover | Rehearsal passes with production settings |
| 6 | First production write with a real reviewer | On-call for the first write | Approved write, matched receipt, audit rows |
| 7 | Expand to a second operation or stabilize | Fix blockers; update docs | Go/no-go for operation two |
| 8 | Retrospective; review metrics and roadmap | Publish anonymized learnings (with consent) | Decisions recorded; next cohort plan |

## Start here

- [30-minute ERP integration tutorial](erp-integration-30min.md) — generate, run the offline demo, connect the ERP, approvals and receipts.
- [Audit report sample](audit-report-sample.md) — the evidence page an auditor should be able to read.
- [Template convergence](template-convergence.md) — which templates are primary and what happens to the others.
- [Tool approval](tool-approval.md) · [Inbox](inbox.md) · [Audit journal](audit.md) · [Console](console.md) · [Replenishment](replenishment.md)
- [Design partner outreach kit](design-partner-outreach.md) — target profiles, channels, email templates, the 30-minute call script, onboarding checklist and consent.
- Questions or a partner candidate: open an issue in the repository with the label `design-partner` (no customer data or secrets).
