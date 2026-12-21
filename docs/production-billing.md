# Reconcile provider charges · 供应商账单核对

[中文说明](#中文说明) · [Budget ledger](budget.md) · [Token usage](model-usage.md) · [Tests](../test/production-billing.test.mjs)

Compare two independent exports for one provider account, currency and monthly period. The SDK runs offline and returns only a pass flag and counts. It does not contact a provider, submit charges or change reservations and settlements.

## Prepare the exports

1. Freeze a closed month using the provider's billing time zone. Export the local budget snapshot **before** replacing estimates with invoiced charges. Retain the model usage and request mapping recorded by your service. The budget snapshot contains amounts and model IDs. Token counts come from the corresponding run results.
2. Download the authorized provider's request details and independent statement total for the same scope. Map upstream IDs to the SDK request IDs with a trusted correlation record. If a run includes several provider calls, verify each call ID exactly once before grouping charges for that request and model. Do not silently discard unmatched calls or combine different models.
3. Normalize all amounts as nonnegative integer millionths of the named currency. Use an exact decimal conversion and document rounding. Use the same treatment of discounts and taxes on both sides. Provide the actual export total for each statement. Recalculating it from an incomplete extract can hide missing rows. A balance-only summary, a provider export without stable request mapping or unsupported credits requires separate review.

A private configuration file can include the following `billing` section. The example is synthetic. Replace both statements from their own sources. Keep the file outside version control and readable only by its owner.

```json
{
  "billing": {
    "ledger": {
      "account": "provider-test-account",
      "currency": "CNY",
      "period": "2026-12",
      "totalMicrounits": 20,
      "entries": [
        {
          "requestId": "job-01",
          "model": "small",
          "inputTokens": 10,
          "outputTokens": 5,
          "amountMicrounits": 20
        }
      ]
    },
    "provider": {
      "account": "provider-test-account",
      "currency": "CNY",
      "period": "2026-12",
      "totalMicrounits": 21,
      "entries": [
        {
          "requestId": "job-01",
          "model": "small",
          "inputTokens": 10,
          "outputTokens": 5,
          "amountMicrounits": 21
        }
      ]
    },
    "maxEntryDeltaMicrounits": 1,
    "maxTotalDeltaMicrounits": 1
  }
}
```

## Export a ledger from the host

Use the application's private usage store keyed by request ID. This example requires a snapshot that has no provider bills applied yet. Review held or interrupted requests before attempting a final reconciliation. An unknown amount stays `null` and fails verification.

```js
import { checkBilling } from '@yuhangwu97/dsh-app-sdk/tooling'

const snapshot = await budget.snapshot()
const ledger = {
  account: localProviderAccount,
  currency: localCurrency,
  period: snapshot.period,
  totalMicrounits: snapshot.spent,
  entries: snapshot.entries.map(({ requestId, model, estimated, billed }) => {
    const usage = usageByRequestId.get(requestId)
    if (billed !== null || !usage) throw Error('Review the original usage export')
    const { inputTokens, outputTokens, cacheReadTokens } = usage
    return {
      requestId, model, inputTokens, outputTokens,
      ...(cacheReadTokens == null ? {} : { cacheReadTokens }),
      amountMicrounits: estimated,
    }
  }),
}
const result = await checkBilling({ ledger, provider: providerStatement }, AbortSignal.timeout(5000))
if (!result.passed) process.exitCode = 1
```

## Interpret the report

`billingSchema` requires a three-letter uppercase currency code, a `YYYY-MM` period and 1–10,000 entries per statement. Each row needs a positive combined input and output count. Input includes cached reads. If cache pricing applies, supply a verified `cacheReadTokens` subset on both sides. Omission differs from an explicit zero. A verified free request may have a zero amount. Unknown usage must never be filled with zeros.

Both tolerances default to zero and apply inclusively. Each statement must add up to its declared total exactly, even with a tolerance. Every unique request must match model, token counts and per-request tolerance. The difference between the two statement totals must independently meet the period tolerance. Opposite errors cannot excuse a violation on one request.

| Metric | Meaning |
| --- | --- |
| `ledgerRows`, `providerRows` | Number of rows parsed on each side |
| `matched` | Unique pairs matching usage and individual amount limits |
| `duplicates`, `missing` | Extra occurrences of IDs and IDs present only on one side |
| `unpriced` | Rows with an unknown amount on either side |
| `mismatched`, `amountMismatches` | Pairs with model or usage differences and pairs over the individual amount limit |
| `scopeMismatch`, `totalMismatch` | Flags for conflicting headers or inconsistent totals |

Use `passed` as the decision. Invalid or cancelled checks can return zero or partial counts. Reports omit account, currency, period, model, request IDs, prices and amounts. Keep original statements, ID mappings and operator sign-off in the private evidence store. This check cannot authenticate the exports or detect records missing from both sources if both declared totals also omit them.

## 中文说明

从本地预算账本和供应商分别导出同一账号、币种和月份的完整明细。使用供应商的账期时区。先冻结本地预估金额，再用应用关联记录匹配请求 ID。预算快照没有逐笔用量，应从对应运行结果补齐。供应商的多次调用需先去重核实，再按同一请求和模型归并。无法关联的费用应保留待查。

金额统一使用货币单位的百万分之一，按整数传入。未定价填 `null`，明确免费可填零。两侧分别提供独立的整期总额。每份明细之和必须精确等于该份总额。逐笔差额和整期差额分别检查，默认容差均为零。若缓存读取单独计费，双方都应提供实际缓存读取量。重复、漏单、模型或用量不一致、未定价及超差均不通过。

核对过程不访问外网、不扣费，也不会自动结算。公开报告只含状态和计数。示例和回环测试只能验证核对逻辑，生产验收需另行保留真实来源、完整账单和人工复核记录。
