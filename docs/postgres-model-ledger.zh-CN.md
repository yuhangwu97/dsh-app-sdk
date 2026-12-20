# PostgreSQL 成本与批量对账

`createPostgresModelLedger` 在模型调用前登记原单，收到回执后独立记录用量和估算。每次调用占一行，按租户、账期、应用查询和汇总。审批被拒、归档失败都保留已发生的用量。金额单位为人民币微元，1 元等于 1,000,000 微元。

在正式结算中，制单人只能导入，独立复核人确认后才入账。金额与估算完全相同也需要复核。见[供应商逐笔明细](supplier-statement.zh-CN.md)和[高可用部署](postgres-ha.zh-CN.md)。

## 部署

所有节点共用同一 PostgreSQL 写主库、租户和账期。开始使用逐笔账本时选新账期，旧账期继续由原账本查回。独立账本不做限额预占。需要预算硬上限时仍用 [createStudioBudget](model-ledger.zh-CN.md)，该模式不提供批次接口。

使用包含上述导出的 Host 包和宿主提供的 `pg`。空库先按[数据库说明](postgres.md#provision-a-database)部署 `postgresConsoleSchema` 或完整的 `postgresSchema`。已有工作流表的库跳过基础建表。导出以下增量，经审阅后以迁移角色执行一次。

```sh
node --input-type=module -e "import { postgresModelLedgerSchema } from '@yuhangwu97/dsh-app-sdk/tooling'; console.log(postgresModelLedgerSchema)" > model-ledger.sql
psql -X -v ON_ERROR_STOP=1 --single-transaction -f model-ledger.sql
```

已有逐笔账本的实例升级时只执行 `postgresSettlementMigration`，不要重复执行完整建表。迁移包含批次来源、待复核索引和防自审触发器。升级前备份并暂停写入，迁移和宿主升级在同一维护窗口完成。

```sh
node --input-type=module -e "import { postgresSettlementMigration } from '@yuhangwu97/dsh-app-sdk/tooling'; process.stdout.write(postgresSettlementMigration)" > settlement.sql
psql -X -v ON_ERROR_STOP=1 --single-transaction -f settlement.sql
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

// 由宿主固定供应商和账户，按独立凭证装载 statement。只记录用量时可省略 statement。
const settlement = { supplier, account, statement }
const ledger = createPostgresModelLedger({ tenant, period, pool, providers: gateway.providers, settlement })
// 模型执行器使用 ledger.providers。账务服务单独挂载 POST /v1/model-costs。
const accounting = createModelCostHandler({
  ledger,
  async authorize(session, scope, signal) {
    const user = await authorizeAccountant(session, scope, signal)
    return user ? { actor: user.id, role: user.financeRole } : false
  },
})
```

`gateway`、连接池、鉴权函数由宿主提供。给连接池配置空闲连接的 `error` 处理。只做账务的进程可省略 `providers`。鉴权要检查租户、账期、应用和操作，按需分配导入与复核权限。正式模式的每次请求都要求返回稳定的账务人员标识和 `maker` 或 `checker` 角色。同一人员即使换会话或改角色也不能复核自己的批次。身份来自服务端鉴权。事务提交前会再次验权，避免验权依赖同一已耗尽的连接池。审批或申请会话不能代替账务身份。

[跨节点归档示例](artifact-registry.md#postgresql-跨节点归档)需要设置 `DSH_ARCHIVE_DATABASE_URL`，模型配置使用 `ledgerPeriod`，并为账务接口单独配置 `DSH_ACCOUNTING_SESSION`。

### 正式结算

- 所有节点使用同一份 `settlement` 范围。新账期的首次写入会绑定供应商、账户和 CNY，禁止降级为旧账本或切换范围。旧账期默认保留原模式。对于已有未核销回执的历史账期，先停写、备份、核实全期归属，只有无已核销行、无历史批次、无在途任务且具备财务批准时，才可由迁移角色在排他事务内按 `settlementPeriod(tenant, period)` 的原键和值进行条件更新，将值换为 `settlementPeriod(tenant, period, { supplier, account }).value`。必须确认只更新一行。不得直接覆盖或删除账期标记。
- 账单号在同一租户跨账期唯一，同一供应商账户的请求号也不能重复结算。供方编号冲突时暂停并核查，禁止修改原件中的编号。金额、上游请求号、计费模型和输入输出用量均须能与原单核对。缺少可信用量或供方请求号时保留原件并人工查证。
- 归档示例额外配置独立的 `DSH_ACCOUNTING_CHECKER_SESSION`、公开代号 `DSH_SETTLEMENT_SUPPLIER` 和 `DSH_SETTLEMENT_ACCOUNT`。导入与首次接受还需配置只读原件绝对路径 `DSH_SETTLEMENT_FILE` 及独立固定的 `DSH_SETTLEMENT_SHA256`。示例按默认字段读取，使用列映射时按[供应商指南](supplier-statement.zh-CN.md)接入。示例中的两个固定角色只用于联调，生产环境需接入实际人员身份。
- Go 和 Python 两个客户端都读取各自进程的 `DSH_ACCOUNTING_SESSION`。制单进程使用制单凭据，复核进程使用复核凭据。服务端验权后才决定角色。正式模式禁用 `reconcile` 单笔核销。遗漏凭证、金额与供方原件不符、原件替换均不能直接入账。
- 已导入的批次保留来源摘要、原始用量、制单人、复核人、备注和时间。首次接受时再次核验固定摘要与逐行凭证。更换原件后要通过原摘要装载对应版本才能继续接受。退回、只读查询与已提交决定的同人重放可依据已持久化的记录。
- 旧模式省略 `settlement`，保留单笔核销、等额自动核销和差异人工复核行为。

## 导入和复核

从已授权的供应商逐笔账单取得账单号和金额，再关联原回执的 `ref` 和 `providerRequestId`。原回执无供方请求号时省略该字段，无法独立确认对应关系时暂停核销。余额变化、估算或示例数字不能作为正式扣费凭证。

以下是隔离环境的输入格式。每次导入 1 至 200 行，完整请求体最多 512 KiB。每个批次只含同一应用，原单和账单号均不能重复。账单号在租户内跨账期防重。正式结算必须原样保留已核验的单据编号。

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
| `pending_review` | 正式批次金额与估算一致，等待独立复核。接受前保留估算。 |
| `matched` | 已核销的相同凭据只查回，不重复入账。旧模式中等额明细自动核销。 |
| `difference` | 金额不同或没有估算。保留原单并占用账单号，不能从单笔接口绕过复核。差额为账单减估算，无估算时为 null。 |
| `accepted` | `accept` 将外部金额记入原单。数据库保留估算、处理人、时间和备注。 |
| `rejected` | `reject` 保留原单、释放账单号。更正后使用新批次号导入，原批次保留拒绝记录。 |
| `conflict` | 按 `reason` 核对缺失或在途原单、未派发、供方请求号不符、账单冲突或其他待核差异。修正后用新批次号导入。 |

每批的有效行和冲突行在同一事务提交。批次 `billed` 是本批已匹配和已接受的金额，跨批重放可能包含同一原单。账期总额只取 `summary`。详见 [Go 与 Python 方法](client-compatibility.md#model-accounting--模型成本对账)和 [HTTP 协议](model-costs.openapi.json)。

## 供应商回包期间切换主库

归档示例使用 PostgreSQL 和 `ledgerPeriod` 时，可为每个宿主设置以下两个环境变量。旧配置仍可用。检查点预算和 SQLite 不支持此选项。

```sh
export DSH_ARCHIVE_METER_DIR=/var/lib/dsh/observations
export DSH_ARCHIVE_METER_KEY_FILE=/run/secrets/dsh-meter-key
```

- 使用进程用户独占的真实目录，权限 0700。目录需支持同目录原子重命名及文件和目录的同步落盘。跨机接管须让恢复节点可以读取原目录，用相同的服务身份和密钥。将暂存介质与主库、业务主机的故障域分开，禁止与公开制品目录混用。
- 从密钥管理器下发独立的 32 字节随机密钥，文件内容为 64 位十六进制，可带末尾换行。文件放在暂存目录外，归运行用户所有，权限 0400 或 0600。两个路径均使用无软链接的绝对路径。清空在途记录前保留原密钥和原账期配置，避免轮换后旧记录无法校验。完整性校验不提供加密，介质按计量数据保护。
- 自定义宿主向 `createPostgresModelLedger` 传入 `observationJournal: { directory, key }`，其中 `key` 是解码后的 32 字节 Buffer。在启动和定时任务中调用 `ledger.recoverObservations()`。归档示例启动时执行一次，之后每两秒执行，每轮最多确认 64 条。监控待处理数量、最老记录年龄、拒绝计数和可用空间。有拒绝时保留证据，核查权限、密钥、数据库绑定和原单，禁止直接删除文件。
- 网关先预留原单，收到并解析模型响应后将计量证据落盘，再提交账本和复核权限。暂存不包含模型正文、提示词或模型凭据。提交发生短暂故障时，原调用最多等待 35 秒补记。生产环境应按实测的模型耗时和切换耗时配置客户端及网关时限。超过等待时间后仍可补账，模型输出不会从计量记录恢复。
- 按相同租户、账期、结算范围和原单号恢复。证据一致时可幂等确认，已有冲突记录或人工中断决定时不得覆盖。仅在 PostgreSQL 已确认后清理暂存。恢复不会重新请求模型、授予审批或登记真实扣款。供应商已执行但回包未送达、证据未持久化或存储不可达时，先查原单和供应商凭据，保持未决。

## 中断恢复

- 导入或核销结果不明时，先用原租户、账期、应用和批次号执行 `batch`。查无批次时核实原事务已结束，按相同内容和顺序重提。同号换内容、修改已确认的决定或备注均会冲突。
- 数据库中断后先恢复可写主库并隔离旧主库，核实已确认写入均保留。回读批次和原单后再续办。SDK 不自动重发外部请求。
- 模型已派发但进程中断且回执缺失时，先核实原进程和在途任务均已停止，才可由宿主调用 `ledger.confirmInterrupted(ref)`。保留原单，人工比对供应商原件。此操作无法补回缺失的用量或供方请求号。正式模式下这类原单无法自动核销。
