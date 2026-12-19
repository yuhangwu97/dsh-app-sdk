# PostgreSQL 成本与批量对账

`createPostgresModelLedger` 在模型调用前登记原单，收到回执后独立记录用量和估算。每次调用占一行，按租户、账期、应用查询和汇总。审批被拒、归档失败都保留已发生的用量。金额单位为人民币微元，1 元等于 1,000,000 微元。

## 部署

所有节点共用同一 PostgreSQL 写主库、租户和账期。开始使用逐笔账本时选新账期，旧账期继续由原账本查回。独立账本不做限额预占。需要预算硬上限时仍用 [createStudioBudget](model-ledger.zh-CN.md)，该模式不提供批次接口。

使用包含上述导出的 Host 包和宿主提供的 `pg`。空库先按[数据库说明](postgres.md#provision-a-database)部署 `postgresConsoleSchema` 或完整的 `postgresSchema`。已有工作流表的库跳过基础建表。导出以下增量，经审阅后以迁移角色执行一次。

```sh
node --input-type=module -e "import { postgresModelLedgerSchema } from '@yuhangwu97/dsh-app-sdk/tooling'; console.log(postgresModelLedgerSchema)" > model-ledger.sql
psql -X -v ON_ERROR_STOP=1 --single-transaction -f model-ledger.sql
```

以归档示例为例，`dshw` 是已配置认证的专用登录角色，无超级用户、表所有者或绕过行级安全策略的权限。已有绑定时核对原值，跳过插入。应用直接用该身份登录。

```sql
INSERT INTO dsh_app.bindings (login, tenant, purpose) VALUES ('dshw', 'local', 'workflow');
GRANT USAGE ON SCHEMA dsh_app TO dshw;
GRANT SELECT ON dsh_app.bindings TO dshw;
GRANT SELECT, INSERT, UPDATE ON dsh_app.checkpoints, dsh_app.model_costs TO dshw;
GRANT SELECT, INSERT ON dsh_app.model_bill_batches, dsh_app.model_bill_lines TO dshw;
GRANT UPDATE (status, decided_by, decided_at, note) ON dsh_app.model_bill_lines TO dshw;
```

## 宿主接入

```ts
import { createPostgresModelLedger, createModelCostHandler } from '@yuhangwu97/dsh-app-sdk/tooling'

const ledger = createPostgresModelLedger({ tenant, period, pool, providers: gateway.providers })
// 模型执行器使用 ledger.providers。账务服务单独挂载 POST /v1/model-costs。
const accounting = createModelCostHandler({
  ledger,
  async authorize(session, scope, signal) {
    const user = await authorizeAccountant(session, scope, signal)
    return user ? { actor: user.id } : false
  },
})
```

`gateway`、连接池、鉴权函数由宿主提供。给连接池配置空闲连接的 `error` 处理。只做账务的进程可省略 `providers`。鉴权要检查租户、账期、应用和操作，按需分配导入与复核权限。批次操作要求返回稳定的账务人员标识。示例的单一账务账号不提供双人复核。事务提交前会再次验权，避免验权依赖同一已耗尽的连接池。审批或申请会话不能代替账务身份。

[跨节点归档示例](artifact-registry.md#postgresql-跨节点归档)需要设置 `DSH_ARCHIVE_DATABASE_URL`，模型配置使用 `ledgerPeriod`，并为账务接口单独配置 `DSH_ACCOUNTING_SESSION`。

## 导入和复核

从已授权的供应商逐笔账单取得账单号和金额，再关联原回执的 `ref` 和 `providerRequestId`。原回执无供方请求号时省略该字段，无法独立确认对应关系时暂停核销。余额变化、估算或示例数字不能作为正式扣费凭证。

以下是隔离环境的输入格式。每次导入 1 至 200 行，完整请求体最多 512 KiB。每个批次只含同一应用，原单和账单号均不能重复。账单号在租户内跨账期防重。若供应商编号只在自己的命名空间内唯一，导入方应始终加相同的供应商前缀。

```json
[
  {
    "ref": { "app": "artifact-archive", "requestId": "request-02", "revision": 1, "nodeId": "archive-assessment" },
    "billId": "demo-02", "billed": 1610, "providerRequestId": "upstream-02"
  }
]
```

在仓库根目录运行，分别将 `DSH_APP_URL` 指向同一租户的两个节点，使用各自的账务会话。以 Go 导入、Python 查回为例。最后一条命令只在已核实该笔差异时执行。

```sh
(cd clients/go && go run ./examples/model-costs import "$PERIOD" artifact-archive invoice-01) < invoice.json
PYTHONPATH=clients/python python3 clients/python/examples/model_costs.py --async batch "$PERIOD" artifact-archive invoice-01
PYTHONPATH=clients/python python3 clients/python/examples/model_costs.py resolve "$PERIOD" artifact-archive invoice-01 demo-02 accept '已核对演示附加费用'
```

| 明细状态 | 原单和下一步 |
| --- | --- |
| `matched` | 金额与估算一致时自动核销。已核销的相同凭据只查回，不重复入账。 |
| `difference` | 金额不同或没有估算。保留原单并占用账单号，不能从单笔接口绕过复核。差额为账单减估算，无估算时为 null。 |
| `accepted` | `accept` 将外部金额记入原单。数据库保留估算、处理人、时间和备注。 |
| `rejected` | `reject` 保留原单、释放账单号。更正后使用新批次号导入，原批次保留拒绝记录。 |
| `conflict` | 按 `reason` 核对缺失或在途原单、未派发、供方请求号不符、账单冲突或其他待核差异。修正后用新批次号导入。 |

每批的有效行和冲突行在同一事务提交。批次 `billed` 是本批已匹配和已接受的金额，跨批重放可能包含同一原单。账期总额只取 `summary`。详见 [Go 与 Python 方法](client-compatibility.md#model-accounting--模型成本对账)和 [HTTP 协议](model-costs.openapi.json)。

## 中断恢复

- 导入或核销结果不明时，先用原租户、账期、应用和批次号执行 `batch`。查无批次时核实原事务已结束，按相同内容和顺序重提。同号换内容、修改已确认的决定或备注均会冲突。
- 数据库中断后先恢复可写主库并隔离旧主库，核实已确认写入均保留。回读批次和原单后再续办。SDK 不自动重发外部请求。
- 模型已派发但进程中断且回执缺失时，先核实原进程和在途任务均已停止，才可由宿主调用 `ledger.confirmInterrupted(ref)`。保留原单，人工比对供应商原件后走差异复核。此操作无法补回缺失的用量或供方请求号。
