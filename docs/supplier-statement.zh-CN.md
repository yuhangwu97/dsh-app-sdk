# 供应商逐笔账单接入

仅在受信任的账务宿主中使用 `createSupplierStatement`。每个文件对应一个供应商、一个账户、一种币种。适配器读取获权导出的原始文件，按账单号查找逐笔证据。以下字段是 SDK 的接入约定。供应商实际导出的列名、口径和可用权限需另行核对。

## 准备凭证

1. 从供应商的授权账单渠道取得逐笔实扣明细。保存原件、来源、账期、获取时间及授权记录。没有逐笔明细时保留原始用量和待核状态。账户余额、价目表估算、充值流水和汇总发票不能充当逐笔实扣明细。
2. 由独立可信渠道确认原文件的 SHA-256，例如供应商签名清单或经过财务复核并锁定的接收记录。固定摘要用于确认文件未变。摘要本身无法证明供应商身份。禁止将同一上传请求里的文件和自报摘要作为可信凭证。
3. 在宿主侧固定供应商及账户的公开代号、文件位置、摘要和列映射。代号会进入财务审计记录。不要传入密钥、手机号、邮箱、登录凭据或银行卡号。上传人不能通过请求体修改这些配置。

## 文件格式

文件为 UTF-8，可带 BOM，最大 16 MiB。CSV 使用英文逗号及 LF 或 CRLF 换行，首行是最多 256 列的唯一表头。字段内的逗号和换行须用双引号包裹，内容中的双引号写为两个连续双引号。每行列数须一致。JSON 顶层为对象数组，禁止重复属性。两个格式均须至少有一笔有效明细。

| 默认字段 | 要求 |
| --- | --- |
| `supplier`、`account` | 每行与宿主配置的公开代号完全一致。可用字母、数字及 `_.:-`，长度为 1 至 160 个 UTF-16 代码单元。 |
| `billId`、`providerRequestId` | 供应商账单号与请求号。在文件中分别唯一，均为 1 至 160 个 ASCII 字母、数字或 `_.:-`。 |
| `model` | 供应商实际计费模型标识，最长 160 个 UTF-16 代码单元，不能含控制字符或首尾空白。 |
| `currency` | 固定为 `CNY`。 |
| `amount` | 人民币元的十进制字符串，非负、最多 6 位小数。JSON 必须保留字符串引号。折算为人民币微元后不能超过 9,007,199,254,740,991。不四舍五入，不处理汇率、冲正或退款。 |
| `inputTokens`、`outputTokens` | 正整数字符串或 JSON 正整数，合计不超过安全整数上限。输入量与本地回执采用同一口径，不能重复计入缓存命中量。 |

所有必需字段都要来自原件。宿主可用 `columns` 把默认字段映射到实际列名，不能通过映射补造字段、重写金额或重复使用同一列。数字字段使用普通十进制写法，禁止千位分隔符、指数、前导加号和多余前导零。

## 接入宿主

从受控配置加载 `source`，包括固定摘要和列名。以下列映射仅说明使用方法。文件内容由宿主读取，原件不进入客户端请求。

```ts
import { readFile } from 'node:fs/promises'
import { createSupplierStatement, createPostgresModelLedger } from '@yuhangwu97/dsh-app-sdk/tooling'

const { supplier, account, sha256 } = source
const statement = createSupplierStatement({
  bytes: await readFile(source.path),
  sha256, supplier, account, currency: 'CNY',
  columns: { billId: '账单号', providerRequestId: '请求号', amount: '实扣金额（元）' },
})
const ledger = createPostgresModelLedger({
  tenant, period, pool,
  settlement: { supplier, account, statement },
})
```

仅处理财务事务的进程无需模型密钥。执行模型的进程应使用相同的租户、账期及结算范围。所有参与结算的节点须使用一致的来源和映射。切换文件前保留原件和对应的授权记录，以便按原批次追溯。

- `statement.lookup(billId)` 返回冻结的逐笔证据或 `null`。证据中的 `billed` 单位为人民币微元，`sha256` 指向完整原文件。仅索引查询不会改变原账。
- 摘要不符时报 `INSUFFICIENT_EVIDENCE`。文件无效、账户或币种不符、缺字段、重复编号及精度越界时报 `INVALID_INPUT`。任意一行无效都会拒绝整个文件，错误信息不回显账单内容。
- 账务宿主将证据关联至原模型回执。导入和复核须由不同的获权财务身份操作。发生超时先查原批次和回执。详见 [PostgreSQL 账本与批量对账](postgres-model-ledger.zh-CN.md)。
