# Studio 模型预算与对账

在服务端用 `createStudioBudget` 包装现有模型路由，再把返回的 `providers` 交给企业控制台。每个实际调用的模型节点单独预占，循环和团队成员按各自的节点路径计费。没有模型调用的流程不会产生预算记录。

```ts
import {
  createEnterpriseConsole, createModelGateway, createStudioBudget,
} from '@yuhangwu97/dsh-app-sdk'

// tenant、store、routes 均来自服务端。生产实例共享该租户的 PostgreSQL CheckpointStore。
const gateway = createModelGateway({ tenant, routes })
const meter = createStudioBudget({
  tenant, store, providers: gateway.providers,
  budget: {
    period: '2026-12', ceiling: 100_000_000, reserve: 50_000,
    departments: { lin: 'support' },
    limits: [
      { by: 'department', value: 'support', max: 40_000_000 },
      { by: 'application', value: 'handbook', max: 20_000_000 },
    ],
  },
})
const enterprise = createEnterpriseConsole({ tenant, store, providers: meter.providers })
```

示例总预算 100 元，每次预占 0.05 元。预算、预占、估算和账单均使用百万分之一人民币元的非负安全整数，预占必须大于零。模型单价使用元每百万 Token，最多六位小数。配置部门限额时，未映射的成员会在调用前被拒绝。`model` 维度填写网关的路由 ID，`user` 填成员 ID。

## 核对一笔调用

从服务端运行记录保留应用 ID、原请求号、发布版本及完整节点路径。只向获权财务服务开放以下接口。账本含用户信息，不应透传给前端或模型。

```ts
const ref = { app: 'handbook', requestId: 'q-1001', revision: 3, nodeId: 'answer' }
const entry = await meter.receipt(ref)
const { held, spent, remaining } = await meter.snapshot()
// 仅在供应商确认该笔账单为 0.0123 元后执行
await meter.reconcile(ref, 12_300)
```

| 状态 | 含义和操作 |
| --- | --- |
| `entry === null` | 该账期未找到预占。先核对原租户、账期、请求号、版本和节点路径。 |
| `estimated`、`billed` 均为空 | 预占计入 `held`。可能仍在运行，或因超时、缺失用量、缓存分价缺少命中数等原因等待核对。禁止自动补发。 |
| 只有 `estimated` 有值 | 按供应商返回的实际用量及配置单价计算估算值，计入 `spent`。 |
| `billed` 有值 | 账单覆盖估算。同金额重复对账幂等，金额冲突会拒绝。仅在确认未收费时填零。 |

对账只更新预算，不能重放模型、补发答案或解除未知状态的流程断点。预算账本沿用 [createBudget](budget.md) 和 `estimateMicrounits`。原生 DSH 运行器在 SDK 内部通过 [summarizeUsage](../src/runtime/usage.ts) 汇总真实用量。网关直接读取模型回执，禁止拿输入长度或会话上下文估计值抵扣账单。

## 生产模板的运维入口

将生成目录中 `config-examples/claims.json` 的 `budget` 配置合并至私有 `.studio/sessions.json`，修改账期、单次预占、限额与部门映射。配置至少一条模型路由。新版本会在切换服务前核对现有账本的策略。以下命令仅在已授权的部署终端执行，不提供公网对账接口。

```sh
docker compose --env-file .studio/config.env exec -T studio node serve-studio.mjs budget
docker compose --env-file .studio/config.env exec -T studio node serve-studio.mjs receipt < /secure/ref.json
docker compose --env-file .studio/config.env exec -T studio node serve-studio.mjs reconcile < /secure/confirmed-bill.json
```

`ref.json` 采用上文的四个定位字段。供应商核准账单后，将原定位对象及最终费用写入 `confirmed-bill.json`，例如 `{"ref":{"app":"handbook","requestId":"q-1001","revision":3,"nodeId":"answer"},"billed":12300}`。受保护知识问答的计费节点是原节点 ID，运行明细中的 `@read1`、`@lookup`、`@model` 等后缀只用于区分各阶段耗时。

## 上线约束

- 同租户、同应用的请求号必须唯一。首次进入计费节点会原子登记请求归属，普通重放即使换输入、版本或账期也会被拒绝。启用断点时，恢复沿用原应用版本、账期及已验证的断点，已完成的节点读取保存的结果。新账期核对旧请求时使用原账期配置。
- 控制台、队列执行器和恢复进程都需要注入同一套计费路由。直接调用原始 provider、独立工具和知识检索不在计费范围。不要再为同一模型调用叠加控制台的人工额度扣减。
- 预占值应覆盖预计单次最高成本，并在网关配置输出上限。实际费用超出预占时会如实记入，余额可以为负。每租户每账期沿用单行 CAS 和一万笔上限，固定账期策略并按流量规划分期。请求归属记录跨期保留，清除前应评估重复投递风险。
