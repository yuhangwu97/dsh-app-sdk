# Design partner outreach kit

A practical kit for finding and talking to the first design partners. **Status: no design partners are confirmed yet.** Every email and script here is a draft, not a record of a conversation, a partner name or a result. Do not send a claim that is not true; do not name a company or quote a metric without consent.

This is the outbound companion to the [Design partner program](design-partners.md): that page defines who fits, the 3-partner goal, the weekly check-in, success criteria, data handling and the 8-week loop. Use this page for the first contact, the 30-minute call and the onboarding checklist.

Related: [Design partners](design-partners.md) · [30-minute ERP tutorial](erp-integration-30min.md) · [Audit report sample](audit-report-sample.md) · [Template convergence](template-convergence.md) · [Open-core boundary](open-core.md) · [procurement-feishu template guide](../examples/templates/procurement-feishu.md)

## 1. Who to talk to

Target teams with an **ERP/OA write** need and a real human approval step, roughly **5–50 engineers**, who can name an approver and give us a staging/sandbox path. We are looking for 3 partners in one 8-week cohort; the outreach goal is 10–15 qualified conversations → about 5 calls → 3 partners (track actuals; do not treat this as a promise).

| Signal | Good fit | Poor fit |
| --- | --- | --- |
| Write path | Purchase requests, expenses, refunds, stock transfers or similar, with a human decision | Read-only Q&A only; no write; no approval |
| Team | 5–50 engineers, one named engineer and one business reviewer | No owner; no reviewer available during the pilot |
| Systems | Staging/sandbox ERP/OA with a write API and a receipt lookup by request ID | No staging; no receipt lookup; only production data |
| Pain | Retries, lost replies, duplicate writes, unclear post-approval outcome, slow reconciliation | No concrete pain; "we might want AI" only |
| Data | Can start with synthetic/staging data; can share anonymized metrics later | Requires production credentials or customer data in the first session |
| Capacity | Can run Node.js, keep secrets server-side and join a weekly 30-minute check-in | No deployment owner; expects a managed service they cannot operate |

The first ask is not a purchase. It is a 30-minute call and a 30-minute offline demo. The [30-minute ERP tutorial](erp-integration-30min.md) and `procurement-feishu` demo are the concrete artifact: `dsh-app init procurement-feishu`, `npm start -- --memory`, a synthetic buyer/finance approval and a `PO-Q-001` receipt. Say that the demo uses synthetic data and a scripted model and needs no model key. Do not call it "production-ready", "standard" or "official".

## 2. Channels and sequence

Use warm intros first, then communities where outreach is allowed, then direct email. **No spam, no purchased lists, no mass BCC, no automated sequences.** One person per company at a time; if there is no reply after one follow-up, stop and keep the contact for a later cohort only if they opted in.

| Step | Channel | What to do | Exit |
| --- | --- | --- | --- |
| 1. Warm intro | Mutual contact, former colleague, community maintainer | Ask the contact to introduce us; include a two-line ask and the tutorial link. Do not ask the contact to endorse results. | Intro made or declined; no follow-up if declined |
| 2. Direct first touch | One personalized email (or the platform's DM where allowed) | Mention the specific workflow we noticed publicly (no scraping private data), the 30-minute tutorial, the offline demo, and ask for a 30-minute call. | Reply, decline or no reply; one follow-up only |
| 3. Follow-up | Same thread | One short follow-up 4–7 business days later; repeat the single ask; offer the tutorial/offline demo; no new claims. | Reply or stop |
| 4. Call invite | Email/calendar | Send a 30-minute agenda and a link; ask them to bring one engineer and one approver if possible; no prep beyond the tutorial. | Call scheduled or declined |
| 5. Community | Relevant OSS/DSH communities, meetups, forums | Share the open tutorial/offline demo where self-promotion is allowed; answer questions; do not cold-DM every member. | Inbound interest; follow the same fit check |
| 6. Tracking | A small private sheet | Date, contact, company, stage, source, next step, consent/opt-out; no secrets, no customer data. | Weekly review; remove stale contacts |

At each step, use the fit table. If the team cannot name a reviewer, a staging path or a first write, record it as "not now" and stop; do not "sell" past a missing prerequisite. If they ask about price, say there is no set price and no paid feature in this release; the [open-core proposal](open-core.md) is a discussion, not an offer.

## 3. Email templates

Replace `[Name]`, `[Company]`, `[workflow]`, `[mutual contact]` and `[link]`. Keep them short. Do not send them unchanged to a list, do not claim a relationship you do not have, and do not include customer names, metrics, prices or "standard/official" language.

### 3.1 Warm intro request (to a mutual contact)

```text
Subject: Intro to [Name] at [Company]?

Hi [mutual contact],

We are looking for three design partners for an open-source SDK that makes
ERP/OA writes safe for AI agents: human approval, one write per idempotency key,
and receipt reconciliation when a reply is lost.

[Name]'s team at [Company] runs [workflow]; if they are open to a 30-minute
conversation, could you introduce us? The 30-minute tutorial is here: [link].
No pitch and no commitment — we want to learn where the approval/receipt flow
breaks.

Thanks,
[Your name]
```

### 3.2 First touch (to the target)

```text
Subject: 30 minutes on safe AI writes for [workflow]?

Hi [Name],

We are building an open-source SDK for AI agents that submit [workflow] to
[ERP/OA]. The problem we focus on is the write path: a human approval, a write
that is not repeated when the request is retried, and a receipt lookup when the
response is lost.

We have a 30-minute tutorial that runs offline with synthetic data — no model key,
no database and no connection to your systems:
[link]. It generates a procurement-approval project (`procurement-feishu`) and
shows the approval, idempotency and receipt flow end to end.

Would you be open to a 30-minute call to walk through how [workflow] works at
[Company]? If it is useful, we would offer a staging-first pilot with clear
success criteria. No production data or credentials are needed for the first
conversation.

If this is not relevant, I will not follow up again.

[Your name]
[Role, project link]
```

### 3.3 Follow-up (one only)

```text
Subject: Re: 30 minutes on safe AI writes for [workflow]?

Hi [Name],

Following up once on the 30-minute conversation about [workflow]. The offline demo
is still here: [link]. If the timing is wrong, no problem — just reply "not now"
and I will close the thread.

[Your name]
```

### 3.4 Call invite / confirmation

```text
Subject: Confirmed: 30-minute call on [workflow]

Hi [Name],

Thanks for the time. Proposed slot: [date/time, timezone]. Agenda:
1. Your current [workflow] and who approves it.
2. Where writes, retries and lost replies hurt today.
3. The 30-minute offline demo and the staging-first pilot.
4. Data/security constraints and next steps.

Optional prep: skim [tutorial link] or run `npm start -- --memory` in the
generated project. No install or credential is required for the call.

If the slot does not work, send two alternatives. We will not record the call
without your consent.

[Your name]
```

Do not add fake urgency, discounts, "limited spots", customer logos or "industry standard" claims. If the team asks for a reference, say no partner has confirmed yet and explain that the program is new.

## 4. 30-minute call script

The goal is to learn, not to pitch. Ask about the current flow, the write paths, the approval/reviewer/receipt pain and the success criteria. Do not ask for credentials, production data or permission to quote them. Ask before taking notes or recording; share the notes afterwards if requested.

| Time | Goal | Questions / actions | Output |
| --- | --- | --- | --- |
| 0–3 min | Consent and agenda | "We will not record without your consent. I will take notes; is that okay?" Confirm 30 minutes; share the agenda. | Consent recorded; one owner for follow-up |
| 3–10 min | Current flow | "Walk me through [workflow] today from request to approval to write. Who touches it? What system writes? How do you confirm the receipt? What happens when the response is lost?" | One flow diagram or bullet list; system names |
| 10–18 min | Write paths and pain | "Which writes are repeated most? What goes wrong on retries, timeouts or lost replies? How do you detect a duplicate? Who reconciles it, and how long does it take? Where does the approval get stuck?" | Top 2–3 pain points with concrete examples |
| 18–24 min | Success and constraints | "What would success look like in staging? Who approves? What data can we not touch? Do you need private deployment, SSO/SCIM, audit retention or a hosted service? What would block a pilot?" | Success criteria; data/security constraints; deployment preference |
| 24–28 min | Fit and next step | "Does the 30-minute tutorial/offline demo map to one of those write paths? Can you name one engineer and one approver for a staging-first pilot?" | Fit: yes / no / later; one next step with an owner |
| 28–30 min | Close and confirm | Recap the one next step; send the tutorial, the [audit report sample](audit-report-sample.md) and a proposed date; confirm the opt-out/consent choice. | Follow-up email within one business day |

Do not: ask for production credentials, ask them to sign an NDA on the first call, promise a price, promise an SLA, claim "official DeepSeek", or use a customer's name in a case study without written consent.

## 5. Onboarding checklist

Staging first; production only after the staging gate. Use the [30-minute ERP tutorial](erp-integration-30min.md) and the [audit report sample](audit-report-sample.md) as the artifacts.

- [ ] **Kickoff:** one engineer, one business reviewer, one approver; agree the first write, the staging system, the data constraints and the check-in time.
- [ ] **Offline demo (Day 1):** `dsh-app init procurement-feishu <dir>`; `npm install --ignore-scripts`; `npm start -- --memory`; confirm `PO-Q-001`, buyer/finance approval and dry-run Feishu cards. Record the time and every error.
- [ ] **Sandbox ERP/Feishu:** staging ERP URL/token; a test Feishu bot/webhook (or skip notifications); no production credentials. Set `PROCUREMENT_ERP_BASE_URL`/`PROCUREMENT_ERP_TOKEN`; optionally `FEISHU_WEBHOOK_URL`/`FEISHU_WEBHOOK_SECRET`.
- [ ] **PostgreSQL:** provision `dsh_app.checkpoints` with `compose.yaml`/`db/init.sh` or a DBA; `DATABASE_URL`; `PROCUREMENT_TENANT` matches the binding; check `db/init.sh` is not re-run on an existing database.
- [ ] **Read path in staging:** one real read (budget or order) returns the staging record; an unauthorized user is denied; no write enabled yet if the partner wants a staged rollout.
- [ ] **Approval and idempotency:** configure the reviewer order/threshold; confirm the applicant cannot self-approve; the ERP writes once per `Idempotency-Key`; a retry with the same key returns the stored receipt; for a direct conditional write, set the business key (`idempotencyKey` on `defineConnector`/`businessTools`/`businessBindings`, or `approval.idempotencyKey` on a custom `tool()`).
- [ ] **First approved write in staging:** one reviewer approves; one purchase order; receipt matched; no duplicates. Record the time from kickoff.
- [ ] **Receipt/reconcile:** the ERP receipt lookup returns `{status:'completed', output:{reference}}`; run a lost-reply drill (or a documented simulation) with one write and one receipt lookup; no second POST.
- [ ] **Audit export:** wire the signed audit journal if needed; export the reviewer, decision, time, tool activity and receipt; verify the [audit report sample](audit-report-sample.md) can be produced in under 5 minutes.
- [ ] **Weekly check-in:** use the [Design partners](design-partners.md) questions; record blockers, time-to-first-write, approval latency, reconcile issues and docs gaps.
- [ ] **Production gate:** production credentials, backups, monitoring, retention, reviewer identity and the go/no-go review; only then enable the first production write.
- [ ] **Feedback → roadmap:** tag each blocker (`docs`, `template`, `connector`, `approval`, `receipt/reconcile`, `audit`, `setup`); link to the issue; tell the partner what changed.

## 6. Success metrics

Targets are proposals, not results; **0 partners are confirmed today**. Measure the actuals and report them with the evidence; do not quote a metric as achieved until the partner confirms it and the record exists.

| Metric | Definition | Proposed target | Evidence |
| --- | --- | --- | --- |
| Init → first approved write in staging | From repo/demo access to a staged write approved by a real reviewer and a matched receipt | **< 1 working day** with staging access and an available reviewer | Run log, approval record, receipt |
| Init → first approved write in production | From production access/security sign-off to the first real approved write | **< 1 working day** once staging and production access are ready; overall cohort target ≤ 8 weeks | Production approval, receipt and audit rows |
| Approval latency | Time from request to reviewer decision (median/P95) | Agreed with the partner; the SDK should not add steps | Studio approval record, timestamps |
| Reconcile success | Lost-reply drill completes with one write and one receipt lookup | 100% of drills; no duplicate writes | ERP ledger count, receipt lookup, audit |
| Duplicate prevented | Repeated/retried requests that do not create a second business write | Zero duplicate writes in the drill and pilot | ERP ledger, idempotency keys |
| Audit evidence | Reviewer, decision, time, tool activity and receipt retrievable | Under 5 minutes for one request | Audit report export |
| Support load | Engineer-hours per partner per week | Measure only; use it to price support/SLA later | Weekly check-in notes |

If a target is missed, record why (access, reviewer availability, ERP contract, docs). Do not lower the target silently; update the partner's plan and report it.

## 7. Data, security, NDA and consent

- **No secrets in email, chat, tickets or the repository.** Do not ask for ERP tokens, database URLs, Feishu webhook URLs, model keys or production credentials. When ready, receive them through the partner's approved secret channel.
- **Staging first.** Use a sandbox/staging ERP and synthetic data for the first write. Do not send production customer data in the first session; do not paste raw ERP payloads into a call, issue or report.
- **Least privilege.** The connector token is scoped to the pilot operation; the database login is a workflow-purpose, tenant-bound role; the Feishu bot is a test bot. Remove test access at the end of the cohort if the partner asks.
- **Anonymize metrics.** Share only the fields needed: time-to-first-write, approval latency, reconcile result, duplicate count, support hours. Remove names, customer IDs, amounts or references unless the partner approves.
- **NDA:** offer to sign the partner's mutual NDA before deeper technical or data discussions, but do not make it a precondition for a first 30-minute call. Do not send the partner's confidential material to anyone else.
- **Consent:** ask before recording a call, taking notes for a case study, naming the partner, quoting a person or publishing a metric. The default is no recording and no public name. A partner can withdraw consent; remove the quote/case study, keep only the anonymized aggregate if they agree.
- **Retention:** keep outreach notes and pilot data for the agreed period; delete on request; do not put partner data in public issues. Keep secrets out of tickets and logs; use a private channel for credentials.
- **Honesty:** do not claim live API, SSO, ERP or Feishu production verification unless the partner ran it and approved the wording. Label offline/synthetic demos as offline/synthetic. No fake partner names, logos or "standard" claims.

## 8. Eight-week loop

This follows the [Design partners](design-partners.md) 8-week loop. Outreach happens before and during the cohort; do not start billing or price negotiations during it.

| Week | Outreach / partner activity | What we do | Exit |
| --- | --- | --- | --- |
| 0 | Qualify 10–15 conversations; book calls; confirm 3 partners | Send warm intros/first touches; run 30-minute calls; share the 30-minute tutorial | 3 partners; each has an engineer, reviewer and staging path |
| 1 | Run the offline demo; wire one read path in staging | Pair on env/identity; record time and blockers | Offline demo ≤ 30 min; read works in staging |
| 2 | Configure approval and idempotency; first staging write | Review route, reviewer identity and ERP idempotency | First approved write in staging; no duplicate |
| 3 | Lost-reply drill; audit report | Review receipt envelope, reconcile evidence and audit export | One write + one receipt lookup; report shows reviewer + receipt |
| 4 | Harden staging: backups, secrets, monitoring | Production-readiness review | Checklist signed off |
| 5 | Rehearse production configuration in staging | Pair on the cutover; test secrets/roles | Rehearsal passes |
| 6 | First production write with a real reviewer | On-call for the first write; capture evidence | Approved write, matched receipt, audit rows |
| 7 | Expand to a second operation or stabilize | Fix blockers; update docs | Go/no-go for operation two |
| 8 | Retrospective; metrics and roadmap | Review actuals; decide whether a paid surface is justified (see [open-core](open-core.md)) | Decisions recorded; next cohort plan |

## 9. Tracking and feedback

Keep one private tracker row per partner and contact: `date`, `contact`, `company`, `source`, `fit` (yes/no/later), `next step`, `owner`, `consent/opt-out`, `notes` (no secrets/PII). Review weekly; delete stale rows at the end of the cohort. Feed every blocker and "where stuck" answer to the [Design partners](design-partners.md) weekly review and the roadmap; send the partner a one-line summary of what changed. Do not use the tracker as a mailing list.

Questions or a partner candidate: open an issue in the repository with the label `design-partner` (no customer data or secrets), or contact the maintainer through the channel in the [README](../README.md).
