# Studio 模型预算与对账

在服务端用 `createStudioBudget` 包装现有模型路由，再把返回的 `providers` 交给企业控制台。每个实际调用的模型节点单独预占，循环和团队成员按各自的节点路径计费。没有模型调用的流程不会产生预算记录。

```ts
import {
  createEnterpriseConsole,
  createModelGateway,
  createStudioBudget,
} from '@yuhangwu97/dsh-app-studio'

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

## 派发失败后如何查账

先用原请求号、版本和节点路径查询 `meter.receipt(ref)`。`StudioBudgetRef` 支持可选 `user` 字段（成员 ID）：省略时按应用、请求号、版本和节点路径在账本中解析唯一匹配记录，匹配多条返回 `REVISION_CONFLICT`。预算预占键为 `console.budget.run.v2.` + sha256([tenant, user, app, requestId])；账本费用 ID 为 `studio.<requestId>.<revision>.<sha256([tenant, user, app, requestId, revision, nodeId])>`，包含成员信息。旧的 `console.budget.run.v1.` 预占与不含成员的账本记录升级后不可达：请重启在途或带检查点的模型运行（重新发起，勿尝试恢复旧预占）。预占成功后，预算适配器会再次检查权限和取消信号。内置 `createModelGateway` 在调用 `fetch` 前标记派发，静态路由和控制台配置的路由沿用同一规则。

| 失败位置 | 账本结果 |
| --- | --- |
| 确认未派发，例如预占后复验未通过、网关并发已满或无法取得密钥 | 原记录结算为 `billed: 0`，释放金额，保留笔数和请求归属。同一节点再次预占会返回 `REVISION_CONFLICT`。 |
| 已进入派发，随后发生超时、断线、上游拒绝或缺少有效用量 | 没有有效估算或账单时仍为 `pending`，按原单核对供应商记录。 |
| 无法确定是否派发，例如进程中断、未声明派发边界的自定义 provider 抛错 | 保留预占等待核对。错误码、错误内容和接口返回的派发标志均不能用作零费用凭据。 |

普通自定义 provider 进入 `execute` 即视为可能已派发。仅为经审查的服务端适配器使用 `withStudioDispatch`。准备工作必须只读，在首次可能产生费用的操作前同步调用一次 `markDispatched()`，随后直接发送请求。回调抛错时必须停止发送，执行结束后禁止后台补发。

```ts
import { withStudioDispatch } from '@yuhangwu97/dsh-app-studio'

const provider = withStudioDispatch({
  ...metadata,
  async execute(ctx, run, markDispatched) {
    const payload = await prepare(ctx, run)
    await ctx.checkAccess()
    ctx.signal.throwIfAborted()
    markDispatched()
    return send(payload, ctx.signal)
  },
})
```

把返回的 provider 放入 `createStudioBudget({ tenant, store, providers: [provider], budget })`。如果只为内置网关增加只读准备逻辑，在包装器中直接 `return gatewayProvider.execute(ctx, run, markDispatched)`，由网关标记实际派发。只展开元数据并保留原 `execute` 可沿用注册，替换或重新绑定函数后默认按普通 provider 处理。无法保证每个发送分支都传递标记时，请保留这个默认行为。

通用 `createBudgetRouter` 在预占后、进入 `agent.run` 前复验权限和取消状态。这段复验失败时结零。进入 Agent 后无法证实未派发的异常仍需核账。

## 管理员查看账期

服务端先检查 `meter.tenant` 与已认证的当前租户一致，再确认当前用户是该租户管理员，之后可调用 `await meter.summary()` 获取一次账期汇总。该方法复用原账本，不发起模型调用，不写入账务数据。汇总只包含以下字段。请不要把含成员、部门、限额策略和原请求明细的 `snapshot()` 传到浏览器。

| 字段 | 含义 |
| --- | --- |
| `period`、`ceiling`、`reserve` | 当前账期、总预算、每个模型节点的预占金额 |
| `spent`、`held`、`remaining` | 已记费用（优先取最终账单，其次取估算）、仍在预占的金额、扣除这两项后的余额 |
| `count`、`capacity`、`slotsRemaining` | 已占笔数、每账期容量、可新增笔数。每个成功预占的节点占一笔，结算后仍保留，即使账单为零 |
| `pending` | 尚无估算和最终账单的笔数，包含正常在途调用与需要核对的调用 |
| `allocations` | 按应用 `application` 和模型路由 `model` 分别聚合，每项包括维度 `by`、ID `value`、预占 `held`、费用 `spent` 和两项之和 `committed`。同一笔在两个维度各统计一次，不要跨维度相加 |
| `warnings` | 以下预警代码组成的数组。没有预警时为空数组 |

| 预警代码 | 触发条件与处置 |
| --- | --- |
| `budget_low` | 剩余金额不超过总预算的 10%，仍可满足一次全局预占。核对调用量和预占标准 |
| `budget_blocked` | 余额低于单次预占，取代 `budget_low`。先核对未决账单，勿以自动重试产生新请求 |
| `capacity_low` | 本账期已记 9,000 到 9,999 笔。确认剩余用量和下一账期安排 |
| `capacity_full` | 已满 10,000 笔，取代 `capacity_low`。本账期只可继续查单和对账，不能新增预占 |
| `pending` | 存在未决调用。先等待在途请求完成，再用供应商记录核实长期未决的费用 |

汇总按账期总额和可用笔数预警。用户、部门、应用、路由各自的限额在真正预占时仍会单独检查。被路由的 `apps` 范围排除的应用会在预占前被拒绝。不要为消除预警修改已有账期策略、删除原账本或提前换期。

## 分页查看脱敏明细

管理员在「模型与成本 → 按调用查看账期明细」按应用和费用状态筛选。管理端使用 `POST /api/budget`，携带管理员会话和当前企业的 `X-Console-Tenant`。请求体示例为 `{"page":{"app":"handbook","status":"pending","offset":0,"limit":25}}`，省略 `page` 仍返回汇总。

在服务端完成与汇总相同的租户和管理员鉴权后，可调用 `meter.page()`。它返回 `{ period, total, offset, limit, rows }`，其中 `total` 是本账期满足当前筛选条件的总笔数。每行只包含 `app`、模型路由 ID `model`、`status`、`reserve`、`estimated` 和 `billed`。申请人、部门和请求 ID 留在服务端。

```ts
const page = await meter.page({ status: 'pending', app: 'handbook', offset: 0, limit: 25 })
```

| `status` | 筛选条件 |
| --- | --- |
| `all` | 默认，显示全部状态 |
| `pending` | 未决，估算和最终账单均为空 |
| `estimated` | 已估算、未对账，有估算金额且最终账单为空 |
| `billed` | 已核账，最终账单有值，包括零金额 |

`app` 按应用 ID 精确匹配，省略时包含所有应用。`offset` 从 0 开始，默认 0，超出匹配笔数时 `rows` 为空。`limit` 默认 50，支持 1 至 100 的整数。无效参数返回 `INVALID_INPUT`。全量视图依次显示未决、已估算未对账和已核账。同组内按预占成功写入账本的顺序从新到旧，核账会改变分组。

每页取自同一次账本读取。新增预占或结算可能在两次读取间移动记录，连续翻页可能重复或漏看，切换筛选条件或刷新时应从第一页开始。分页限制响应大小，服务端仍需读取和校验整个账期的单条 CheckpointStore 记录。正式对账通过服务端运行记录定位原回执。

## 核对一笔调用

从服务端运行记录保留应用 ID、原请求号、发布版本及完整节点路径。只向获权财务服务开放以下接口。账本含用户信息，不应透传给前端或模型。

```ts
const ref = { app: 'handbook', requestId: 'q-1001', revision: 3, nodeId: 'answer', user: 'lin' } // user 可选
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
- 预占值应覆盖预计单次最高成本，并在网关配置输出上限。实际费用超出预占时会如实记入，余额可以为负。
- 每租户每账期沿用单行 CAS 和一万笔上限。以模型节点预占量估算剩余容量，出现 `capacity_low` 时核对流量并提前安排下一账期。满额后按现有预算策略控制新调用，原账期继续查单和核账。预先按业务结算周期和预占量规划后续账期，统一切换执行端；为处理旧账保留原账期配置、账本和回执定位信息。结算（包括零金额结算）不会释放笔数，跨期请求归属记录仍用于去重。归档时保留未决预占及可追溯的对账记录。
