# Check a policy answer against a claim · 核对报销结论

[中文说明](#中文说明) · [Runnable example](../examples/expense-policy.mjs) · [Labeled cases](../test/fixtures/expense-policy.mjs) · [Tests](../test/expense-policy.test.mjs)

A synthetic hotel rule allows up to 400 yuan for one night. The employee spent 350 yuan. A model that copies “400” from the right passage still overstates the reimbursement. The example checks the conclusion as well as the citation.

## Run offline

From a source checkout with dependencies installed, run the following commands. The tests use scripted responses and an in-memory Markdown index. No provider or business service is contacted.

```sh
npm run build
node examples/expense-policy.mjs
node --test test/expense-policy.test.mjs
```

The example first checks that the SDK rejects the inflated claim. It then prints the accepted 350-yuan answer with its source ID and revision. Use an SDK build that supports [validateAnswer](tenant-gateway.md#validate-an-answer-against-its-citations). The dev.10 preview ignores the hook.

## Bind the check to a single request

A trusted service authenticates the caller, authorizes access to the claim, and selects one effective policy by tenant, role, city and travel date. Resolve any exceptions or conflicting policies before calling the example. Do not let the model select the policy, invoice or submission date.

```js
import { askKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { expenseQuestion } from './examples/expense-policy.mjs'

const check = expenseQuestion(principal, approvedPolicy, { yuan: 350, day: 7 })
const result = await askKnowledge({ agent, knowledge, ...check }, principal)
```

- Use a whole-yuan invoice for one night. Compute the submission day in the policy's business time zone. Checkout is day zero. A submission on the deadline qualifies. Later submissions are denied.
- The host constructs the question and answer format. For an on-time claim, the allowed amount is the lesser of the invoice and the approved cap. The check binds the principal, query, question and **one** distinct citation. The ID, revision and full paragraph must match an approved Markdown template. Refresh the rule and document together after a policy change.
- Only the prescribed complete sentence passes after the SDK trims outer whitespace. A paraphrase, heading added to the paragraph, unsupported exception or additional conclusion can cause rejection. Handle `INSUFFICIENT_EVIDENCE` by withholding the answer and sending the claim to review. Input validation failures also require host handling.

## Read the results

The [retrieval evaluation](retrieval.md) checks four positive and three empty-result cases for two tenants, including finance-only records. The top five contain every expected passage, with zero forbidden hits. The answer cases use separately written labels and a different cap and deadline from the runnable example.

| Scripted answers with the correct policy citation | Citation checks alone | With the rule |
| --- | --- | --- |
| Five correct decisions in the supported format | 5 accepted | 5 accepted |
| Ten incorrect decisions or unsupported claims | 10 accepted | 10 rejected |

The sample covers incorrect amounts, date boundaries, role, city, scope, negation and an invented exception. Separate tests reject mismatched sources and requests, including a second tenant with the same document ID and revision. One semantically correct paraphrase is deliberately rejected. These are synthetic regression cases. They cannot estimate a model's accuracy on customer questions. Use independent, reviewed business labels and measure false rejections before rollout.

For a fixed calculation, a host can display the computed result directly. The hook is useful when the answer passes through a model. Keep authorization, invoice verification, approval and payment in the business service.

## 中文说明

示例规定教师在杭州出差一晚最多报销 400 元，发票金额为 350 元。即使模型引用了正确制度，直接照搬上限也会多报 50 元。按上方命令运行，先确认错误答案被拒，再查看通过校验的 350 元答案和引用版本。

宿主先核验身份、发票和业务权限，按租户、人员类别、城市及出差日期选取唯一生效的制度。示例仅处理单晚、整元的合成规则。退房当天计为第 0 天，截止日当天可报销，逾期拒绝。按时提交时取票面金额和上限的较小值。宿主用可信数据生成本次问题，核对账号、查询、问题、唯一引用的编号、版本、全文及整句结论。制度变更时同步更新结构化规则和文档。

独立样本中，7 个检索用例覆盖两租户、受限记录和应返回空的情况。15 条候选答案全部引用正确制度，单独检查引用时全部通过。启用规则后，5 条正确结论通过，10 条错误或多加断言的结论被拒，包括金额、期限、主体、城市、适用范围、否定和虚构例外。

限定句式会误拒同义表达，测试中单独保留了一个这样的例子。遇到证据不足时隐藏候选答案并转交人工复核。固定计算可以由业务系统直接展示结果。实际审批和支付仍由业务服务独立授权。本组数据只能用于回归测试，上线前还需使用独立审核的真实业务题集衡量漏判和误拒。
