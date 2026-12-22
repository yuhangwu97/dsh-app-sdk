# Budgets and model routing · 预算与模型选择

[中文指南](#中文指南) · [PostgreSQL test](../test/integration/budget-postgres.test.mjs) · [Request quotas](quota.md) · [Usage](model-usage.md)

Use a trusted service to derive the accounting period, department, user, application and unique request ID. Keep the ledger, snapshots, model endpoints and rates server-side. Budget values are integer millionths in a single currency. Rates are currency units per million tokens with at most six decimal places. The following local example uses invented rates.

```ts
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createBudget, createBudgetRouter } from '@yuhangwu97/dsh-app-sdk/governance'

const budget = createBudget({
  tenant: 'school', period: '2026-12', ceiling: 1000,
  limits: [{ by: 'department', value: 'finance', max: 80 }],
  store: memoryCheckpointStore(),
})
const rates = { inputPerMillion: 1, outputPerMillion: 2 }
const router = createBudgetRouter({
  budget,
  routes: [
    { id: 'large', reserve: 120, rates, model: { script: () => 'large' } },
    { id: 'small', reserve: 50, rates, model: { script: () => 'small' } },
  ],
})
const who = { tenant: 'school', user: 'lin' }
const result = await router.run('Read policy', who, 'job-01',
  { department: 'finance', application: 'travel' })
console.log(result.model, (await budget.snapshot()).spent)
await budget.settle('job-01', 23) // Example provider invoice, replaces the estimate.
```

The first eligible route wins. Use SDK Model configurations for DeepSeek or OpenAI-compatible endpoints. Do not mix providers with different data residency requirements in one route list. The router never replays a started call on another model. A known estimate frees the unused reservation. Missing usage, failures and interrupted calls keep the reservation until a trusted service reconciles a bill. A verified zero bill releases it. Conflicting settlements and replayed request IDs are rejected. A bill above the reserve is recorded in full and can leave a negative balance. Size reservations conservatively and enforce provider output limits separately.

## 中文指南

按组织、部门、员工、应用、模型控制预算。使用 `postgresCheckpointStore` 和本租户 workflow 角色可跨实例共享，每个租户和账期只有一行，以原子比较交换更新。调用方要固定每期配置，按业务时区选择账期，并保证请求 ID 在账期内唯一。跨期重试前先查旧账。每期最多一万笔，适合小规模试点，高频业务请独立分账和归档。

`snapshot()` 的 held 为待核对金额，spent 为有账单或估算的金额，allocations 按四个维度分别汇总，各维度不可相加。先预占，按预算选择第一条可用路由。示例中第一条超过部门上限，实际执行第二条。缺少用量不能当作零费用。对账用供应商确认金额覆盖预估，单笔超预占仍如实入账。授权中途失效不能撤销已发生的成本。生产密钥和账单查询权限由宿主管理，账本包含用户标识，禁止向模型或普通用户直接开放。
