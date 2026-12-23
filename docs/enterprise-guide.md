# Enterprise integration and acceptance

[Enterprise checks](verification.md) · [Organization policy](organization.md) · [Audit journal](audit.md) · [Pilots](pilots.md) · [Knowledge governance](governance.md) · [Budget](budget.md)

Start with a read-only question. An employee spends 350 yuan on a hotel room in Hangzhou. The nightly limit is 400 yuan. **Can the assistant find the policy that applies to this employee, answer 350 yuan and show finance how to verify it?**

Check the answer with synthetic data first. Then connect your directory and knowledge base. Keep approval and payment authorization in the business service.

## Check one invoice

The older dev.10 preview ignores `validateAnswer`. These commands pin the [v0.8.0 release tag](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.8.0) (see also [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0)). Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) in a fresh directory. After installation the example runs offline without a model key.

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git expense-pilot
cd expense-pilot
git switch --detach v0.8.0
npm ci --ignore-scripts
npm run build
node examples/expense-policy.mjs
node --test test/expense-policy.test.mjs
```

The [example](../examples/expense-policy.mjs) first asserts that the SDK rejects a 400-yuan answer. It then prints the accepted answer in Chinese. Look for `350元` and a citation to `hotel#p1`, revision 2. The employee filed on the deadline and qualifies for the invoiced amount.

In a separate [expense test](answer-validation.md), all 15 proposed answers cited the right policy. The rule accepted five correct decisions and rejected ten incorrect ones. A separate correct paraphrase failed the strict format check. Have finance independently label pilot cases and track both incorrect answers that get through and correct answers that get blocked.

## Connect your business services

| Step | Who controls it | Acceptance check |
| --- | --- | --- |
| [Sign-in and tenant](tenant-gateway.md) | The backend resolves the employee, organization and permitted operations from the session. | Give two tenants the same employee and policy IDs. Each employee should see only their own terms. Revoke access during retrieval and verify the gateway withholds the result. |
| [Policy retrieval](rag.md) | The knowledge administrator sets dataset and document access. Finance confirms the applicable revision. | Update a policy and check the text and revision on the next query. Restricted passages must stay hidden from unauthorized users. |
| [Amount validation](answer-validation.md) | The finance service supplies the invoice, dates, city and applicable cap. | File the same invoice on the deadline and one day later. Expect 350 yuan and then a late-filing denial. On `INSUFFICIENT_EVIDENCE`, withhold the answer and route the case to a reviewer. |
| [Approval and recovery](durable.md) | Before enabling writes, the business service verifies reviewers and stores downstream receipts. | In a sandbox, lose the response after a successful write. Once the worker has stopped, reconcile the receipt with the original idempotency key and verify a single record. Suspend retries while the outcome is unknown. |

For OAuth, follow the [integration example at commit 26422d4](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/enterprise-identity.md). That checkout includes separate checks for token revocation and membership removal. Resolve current membership in your directory. A tenant ID submitted by a caller cannot establish access.

## Decide whether to expand the pilot

The [recovery drill](production-checks.md) used two independent PostgreSQL instances on one host. After restoration, the target rejected a duplicate approval and the original request stayed pending in the source database.

The [separate December 16, 2026 report](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json) recorded 297 passing core tests and 28 passing PostgreSQL tests. It distinguishes two setups.

- **Local OAuth** used temporary service accounts and an in-memory directory. Six scenarios passed on each backend, in-memory and PostgreSQL.
- **Private deployment** used role tokens. A 360-second low-load sample during development verified 5,368 authorized reads and 270 denied cross-tenant reads. Separate drills confirmed that the final probe detected interruption and gateway restart. A short follow-up passed.

Record the environment, commit, account roles, policy revision, expected and actual results, and redacted receipts. Before expanding, verify employee SSO and offboarding, your [model service](live-evaluation.md) and external knowledge base, sustained load and cross-host recovery in the target environment. The recorded runs did not exercise the paid DeepSeek API or live Dify or RAGFlow instances.
