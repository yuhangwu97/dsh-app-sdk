# Sample audit report: who approved what, when, and the receipt

A field-accurate sample of the evidence an auditor should be able to read for one Agent write: the applicant, the reviewer, the Agent's tool activity, the time, and the business receipt. Use it to build your own export; do not ship the sample values.

Related: [Audit journal](audit.md) · [Tool approval](tool-approval.md) · [Inbox](inbox.md) · [Console](console.md) · [30-minute ERP tutorial](erp-integration-30min.md) · [Design partners](design-partners.md)

**One request is spread across two SDK records and one host record.** The SDK audit journal is signed and tamper-evident but deliberately pseudonymous. The Studio console keeps human IDs and approval decisions in a bounded tenant snapshot. The business receipt lives in the host's system and receipt journal. None of the three alone answers every question, so the report joins them with the host's own mapping.

| Question | Authoritative source | Fields |
| --- | --- | --- |
| Who applied? | Studio approval | `approvals[].applicant`, `members[].{id,name}` |
| Who approved? | Studio approval and events | `approvals[].reviewer`, `approvals[].signoffs[].{user,at}`, `events[].{actor,action,at}` |
| What did the Agent do? | SDK audit journal | `audit[].{requestId,operation,actor,kind,status}`, `traces[].{model,role,usage,operations}`, `citations` |
| What receipt? | Host receipt store; audit attestation | host receipt `{idempotencyKey,runId,status,request,output}`; audit `kind: "receipt"`, `reference` (fingerprint) |
| When? | Studio and audit | Studio `at` and `signoffs[].at` are ISO 8601; audit `timestamp` is epoch milliseconds |
| Was anything denied or withheld? | Audit journal | `status: "denied" | "throttled" | "cancelled" | "failed"`, `kind: "withheld"` |

## Sample report

Synthetic values. The `audit` rows are real output from a local run of the SDK audit journal with a throwaway key; the Studio and receipt records are illustrative and follow the exact field names below. Replace IDs, names, amounts and fingerprints.

```json
{
  "tenant": "shop",
  "case": {
    "approvalId": "PO-2026-0142",
    "auditRequestId": "6e96ff27-80cd-43f1-baaa-c58168bee839",
    "app": "procurement-feishu",
    "summary": "采购申请 PO-2026-0142，USB-C 转接头 8 件"
  },
  "studio": {
    "approval": {
      "id": "PO-2026-0142",
      "app": "procurement-feishu",
      "summary": "采购申请 PO-2026-0142，USB-C 转接头 8 件",
      "amount": 4600000000,
      "applicant": "lin",
      "status": "approved",
      "reviewer": "finance"
    },
    "events": [
      {
        "actor": "lin",
        "action": "run",
        "target": "procurement-feishu",
        "at": "2026-12-24T03:32:41.991Z",
        "revision": 7
      },
      {
        "actor": "lin",
        "action": "submit",
        "target": "PO-2026-0142",
        "at": "2026-12-24T03:32:43.170Z"
      },
      {
        "actor": "finance",
        "action": "approve",
        "target": "PO-2026-0142",
        "at": "2026-12-24T03:32:43.172Z"
      }
    ],
    "members": [
      { "id": "lin", "name": "林可", "department": "采购部", "active": true, "role": "member" },
      { "id": "finance", "name": "周宁", "department": "财务部", "active": true, "role": "reviewer" }
    ]
  },
  "audit": [
    {
      "sequence": 1,
      "timestamp": 1798083161991,
      "requestId": "6e96ff27-80cd-43f1-baaa-c58168bee839",
      "operation": "run",
      "actor": "de30b6afb5b2e3d1ceb443f5066d1c2517f0bf51e2f6df8e3bb9c84c89f678f3",
      "kind": "started",
      "status": "started",
      "traces": [],
      "citations": []
    },
    {
      "sequence": 2,
      "timestamp": 1798083163170,
      "requestId": "6e96ff27-80cd-43f1-baaa-c58168bee839",
      "operation": "run",
      "actor": "de30b6afb5b2e3d1ceb443f5066d1c2517f0bf51e2f6df8e3bb9c84c89f678f3",
      "kind": "completed",
      "status": "succeeded",
      "durationMs": 1179.230834,
      "traces": [
        {
          "traceId": "30869f07-a237-475e-a1dc-7637282d17e4",
          "spanId": "15263ff2-560f-422c-bd36-43f567006c50",
          "role": "agent",
          "status": "succeeded",
          "durationMs": 1178.012041,
          "modelCalls": 2,
          "usage": { "inputTokens": 20, "outputTokens": 10, "totalTokens": 30, "cacheReadTokens": null },
          "model": "1bbee9e2bbc3c53134ce6469a91dca7005eee1137a21aba705713910230e2391",
          "estimatedCost": null,
          "operations": [
            { "kind": "model", "status": "succeeded", "offsetMs": 1090.867125, "durationMs": 1.5003750000000764 },
            {
              "kind": "tool",
              "status": "succeeded",
              "tool": "4cd5e55797f9ab299900d498fddf08894fadf4cb4ca4e237fa82f4d3135488a6",
              "offsetMs": 1105.121791,
              "durationMs": 0.6538749999999709
            },
            { "kind": "model", "status": "succeeded", "offsetMs": 1122.489125, "durationMs": 0.14145800000005693 }
          ]
        }
      ],
      "citations": []
    },
    {
      "sequence": 3,
      "timestamp": 1798083163172,
      "requestId": "6e96ff27-80cd-43f1-baaa-c58168bee839",
      "operation": "run",
      "actor": "e2b8376d6ec89f9be66b60ce3a44305763d943d28c1e2652075b30fb4348d996",
      "kind": "approval",
      "status": "approved",
      "reference": "f924bb6a83633f3fc18ece220e4680ae49b1df737fff964b8ff85756aa6002ae",
      "traces": [],
      "citations": []
    },
    {
      "sequence": 4,
      "timestamp": 1798083163173,
      "requestId": "6e96ff27-80cd-43f1-baaa-c58168bee839",
      "operation": "run",
      "actor": "e2b8376d6ec89f9be66b60ce3a44305763d943d28c1e2652075b30fb4348d996",
      "kind": "receipt",
      "status": "confirmed",
      "reference": "660e9333a68abb8f7cd452352a1ebc935034fee6c8a7adc823436d4e25b2161d",
      "traces": [],
      "citations": []
    }
  ],
  "receipt": {
    "key": {
      "idempotencyKey": "c92749f13f0a7f85735403242938490e7a6276c9bfa6e5d9636ea54330d60497",
      "runId": "6e96ff27-80cd-43f1-baaa-c58168bee839"
    },
    "record": {
      "status": "completed",
      "request": { "orderId": "PO-2026-0142", "cents": 460000 },
      "output": { "reference": "PO-001" }
    }
  },
  "links": {
    "note": "The host keeps approvalId -> auditRequestId, and the receipt key -> business reference, in its own job record. The SDK does not create these links for you.",
    "resolvedBy": "host"
  }
}
```

## What each record contains

### Audit journal entry

From `src/governance/audit.ts` and [Audit journal](audit.md). `read(auditor, requestId)` returns the rows below, in `sequence` order.

| Field | Meaning |
| --- | --- |
| `sequence` | Monotonic tenant journal counter. Increments on every write, including cleanup. |
| `timestamp` | Epoch milliseconds, from the journal clock. Compare with Studio's ISO `at`, not directly. |
| `requestId` | Gateway request UUIDv4. One ID spans `started`, `completed`, `approval` and `receipt`. |
| `operation` | `run` · `team` · `chat` · `search` · `ask` · `sync`. |
| `actor` | HMAC-SHA256 fingerprint of the acting user ID. Not a user name. |
| `kind` | `started` · `completed` · `withheld` · `approval` · `receipt`. |
| `status` | `started`; gateway status `succeeded` · `denied` · `throttled` · `cancelled` · `failed`; approval `approved` · `rejected`; receipt `confirmed` · `unknown` · `compensated`. |
| `reference` | Approval/receipt only. Fingerprint of the host-validated reference (approval ID, run ID, receipt ID). |
| `durationMs` | Gateway operation duration. |
| `traces` | Model and tool spans: `traceId`, `spanId`, `parentSpanId?`, `role`, `specialist?` (fingerprint), `status`, `durationMs`, `modelCalls`, `usage` (`inputTokens`, `outputTokens`, `totalTokens`, `cacheReadTokens`), `model` (fingerprint), `estimatedCost` (null when rates are unset), and `operations[]` (`kind`, `tool?` fingerprint, `offsetMs`, `durationMs`, `status`). |
| `citations` | Retrieved passage IDs and revisions as fingerprints. |

The journal excludes session credentials, prompts, passage bodies, answers, tool arguments and raw errors. Fingerprints are pseudonyms, not anonymization: a host can correlate them; readers can still infer patterns.

### Studio approval and events

From `studio/src/console/console.ts` (`view(who)`). The approval record uses the console's own IDs; `members` maps them to names.

| Field | Meaning |
| --- | --- |
| `approvals[].id` | Approval/submission ID, `[a-zA-Z0-9_-]{1,64}`. In the published-app flow, equal to the application request ID when the host supplies one. |
| `approvals[].app` | Installed application ID. |
| `approvals[].summary` | Reviewer-facing summary, 1–100 characters. It may contain business detail; treat it as user-visible text. |
| `approvals[].amount` | Integer millionths of one yuan (4,600.00 yuan = `4600000000`). |
| `approvals[].applicant` | Applicant user ID. |
| `approvals[].status` | `pending` · `approved` · `rejected`. |
| `approvals[].reviewer` | Final decision maker's user ID. Set for a final approve or reject. |
| `approvals[].signoffs[]` | Earlier-stage reviewers, at most 2: `{ user, at }` with ISO `at`. Only on multi-stage continuations; `reviewer` remains the final decision maker. |
| `events[].{actor,action,target,at}` | Tenant console audit event. `action` includes `run`, `submit`, `approve`, `reject`, `signoff`, `continueFlow`, `recoverFlow` and configuration actions. `at` is ISO 8601. |
| `events[].requestId?` | Request ID carried by events that have one (for example `connectorAssist*`, `modelProbe*`, `evaluate*`). It is not the audit journal's `requestId`. For approval events, the approval ID is `target`. |

`view(who)` returns `approvals`, `events` and `members` to administrators, reviewers and auditors; members have no console access. Auditors get read-only data; do not expose the whole `view` object to a browser.

### Host receipt record

The SDK's receipt-connector contract (`src/connectors/receipt-connector.ts`) is `{ request } & ({ status: "running" | "failed" } | { status: "completed"; output })`, keyed by `{ idempotencyKey, runId }`. The host stores it; the SDK does not ship a receipt table. For a completed approval write, the two identifiers must be the ones the write executed under. For `approvalCheckpoint`, the key is `sha256(JSON.stringify({ name, version, runId, owner }))`; for `durableWorkflow`, the step key is `sha256(JSON.stringify([tenant, name, version, runId, user, step]))`. For a direct conditional write with `approval.idempotencyKey` (or `idempotencyKey` on a `defineConnector`/`businessTools`/`businessBindings` configuration), the tool derives its key from the validated business key (`sha256(JSON.stringify(["business", tenant, scope, tool, businessKey]))`). Suspended approval writes keep the approval workflow's run-scoped key.

## How to export

There is no built-in JSON/CSV download button for the audit views. Build a server-side export that projects only the fields above.

SDK audit journal:

```js
import { createAuditJournal } from '@yuhangwu97/dsh-app-sdk/governance'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const journal = createAuditJournal({
  tenant,
  store: postgresCheckpointStore({ tenant, pool: workflowPool }),
  secret: auditKey,
  authorizeRead: p => directory.has(p, 'audit.read'),
  authorizeRecord: (p, row) => directory.canAttest(p, row.requestId, row.kind, row.reference),
})

// After the business system has verified the decision and the receipt:
const rows = await journal.read(auditor, requestId)
const checkpoint = await journal.verify(auditor) // { count, sequence, head }
```

Record the approval and receipt only after validating them against the host's workflow and downstream records:

```js
await journal.record(reviewer, {
  requestId, kind: 'approval', reference: 'PO-2026-0142', status: 'approved',
})
await journal.record(receiptOwner, {
  requestId, kind: 'receipt', reference: 'PO-001', status: 'confirmed',
})
```

Studio console (server-side; `@yuhangwu97/dsh-app-studio`):

```js
const view = await admin.view({ tenant, user: 'auditor' })
const approval = view.approvals.find(row => row.id === approvalId)
const events = view.events.filter(row => row.target === approvalId)
const name = id => view.members.find(member => member.id === id)?.name ?? id
```

The same view is available over `GET /api/state` with a console session (administrators, reviewers and auditors). `GET /api/capabilities/audit` is a separate, admin-only capability audit (`capabilityNotify`, `capabilityPolicy`); it is not the approval audit. Save only the fields you need, and keep the export on the partner's approved storage.

## Retention and PII

- The audit journal keeps the latest **1,000 entries** and entries younger than **30 days** by default. Both limits apply to individual entries, so part of an older request may be gone. Configure 2–10,000 entries and a positive whole number of milliseconds. Reads hide expired rows; writes and `prune` remove them. Schedule pruning even on idle tenants.
- The audit journal is a bounded HMAC-authenticated snapshot, not an immutable compliance archive. Save `verify()`'s `{ count, sequence, head }` to a trusted external store and supply it on the next verify. A valid old snapshot or a missing row can look authentic on its own. Archive signed snapshots or reports separately with the partner's retention rules.
- `record` only adds evidence. It never schedules an approval, executes a write or reverses a transaction. Repeated attestations add rows; check existing records before retrying an uncertain write. The journal rejects an attestation for a request with no `completed` entry, so an approval record cannot exist for an unknown request.
- A `completed` row describes the operation, not client receipt. A crash may leave only a start row; a failed final access check adds `withheld` when possible; a storage failure after an external effect can follow a committed write. Reconcile the original business receipt before retrying.
- Studio records are rolling tenant snapshots: up to 5,000 approvals and 1,000 events. They are for review, not long-term retention. `approvals[].summary` and member names are personal or business data; redact them before sharing outside the tenant.
- The audit journal's `actor`, `tool`, `model`, `document`, `revision`, `specialist` and `reference` values are HMAC fingerprints under a per-tenant key. They are pseudonymous and still personal data. Changing the key or the retention settings requires an explicit migration; keep keys, limits and clocks consistent across replicas.
- Never put credentials, ERP payloads, customer records, prompts or raw receipts in the audit report. The journal already excludes them; keep your export projection equally narrow. For a partner report, share redacted JSON with the tenant, not production credentials or customer identifiers.
