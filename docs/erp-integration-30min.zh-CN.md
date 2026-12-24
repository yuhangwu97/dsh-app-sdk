# 30 分钟接入你的 ERP：采购审批与飞书通知

用 `procurement-feishu` 模板搭一个采购审批 Agent：员工查询成本中心预算并提交采购申请，`buyer`、`finance` 依次审批，Agent 向 ERP **只写入一次**采购单，团队收到飞书审批卡片。离线演示约 10 分钟，剩余 20 分钟接入真实 ERP、审批与回执。

相关：[模板说明](../examples/templates/procurement-feishu.md) · [审计报告样例](audit-report-sample.md) · [设计伙伴](design-partners.md) · [模板收敛](template-convergence.md) · [工具审批](tool-approval.md) · [审批收件箱](inbox.md) · [审计日志](audit.md) · [English](erp-integration-30min.md)

> **版本。** `procurement-feishu` 是当前 `main` 分支新增模板，**不在已发布的 `0.12.0` 包中**。请从源码构建，或使用包含该模板的版本（`0.13.0` 或更新）。模板使用宿主脚本模型，离线演示不需要 DSH 运行时，也不需要模型密钥；宿主模式支持 Node.js 22+，DSH 相关功能需要 Node.js `^24.22.3 || >=26.13.1`。

| 分钟 | 任务 |
| --- | --- |
| 0–5 | 生成项目、安装、阅读生成的 `README.md` |
| 5–11 | 运行离线演示（`--memory`），核对输出 |
| 11–19 | 用 `defineConnector` 接入 ERP，配置环境变量与鉴权 |
| 19–25 | 配置审批人、阈值与幂等键 |
| 25–28 | 核对回执、对账与审计证据 |
| 28–30 | 执行生产检查清单 |

## 1. 你将得到什么

模板生成一个自包含的 Node.js 项目：

| 文件 | 用途 |
| --- | --- |
| `app.mjs` | 完整流程：存储选择、示例或真实 ERP、身份与授权、审批路由、飞书通知、确定性 JSON 输出。 |
| `package.json` | `npm start`（`node app.mjs`）、`npm run demo`（`node app.mjs --memory`）、`pg@8.23.1` 与随附 SDK 归档。 |
| `README.md` | 生成项目内的同一份环境、命令与限制说明；请保留。 |
| `compose.yaml`、`db/init.sh`、`.env.example` | 本地 PostgreSQL 16 初始化和生产存储的环境变量模板。 |
| `.gitignore` | 忽略 `node_modules`、`.env*`（保留 `.env.example`）、`.studio`。 |
| `dsh-app-sdk-<version>.tgz` | 项目固定的 SDK 快照；不要删除。 |

流程使用 `office` 预设与 `defineConnector`：

1. `getBudget` 读取成本中心预算与版本（默认 `IT`）。
2. `requestPurchase` 是需审批的写入。默认请求：`2 × LAPTOP-14`、成本中心 `IT`、总额上限 `120000` 分（CNY 1,200）、报价单 `Q-001`。
3. `maxTotalCents <= 50000`（CNY 500）只需 `buyer`；超过则依次 `buyer`、`finance`。申请人 `employee` 不能审批自己的申请。
4. 最终审批通过后，Agent 用审批的幂等键 POST 采购单；ERP 返回 `{ reference: "PO-Q-001" }`，输出中打印回执、审计摘要和通知结果。

本模板**始终走审批路径**：`small` 模式（仅 buyer）也是一次人工审批，不是自动写入。真实采购数据、审批人与 ERP 由你接入；演示使用合成身份（`employee`、`buyer`、`finance`）、本机 ERP 替身和脚本模型。

## 2. 运行离线演示

在源码目录执行：

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init procurement-feishu ./procurement-agent
cd procurement-agent
npm install --ignore-scripts
npm start -- --memory
```

存在包含该模板的发布版本后，把前三条换成 `npx --package=@yuhangwu97/dsh-app-sdk@<version> dsh-app init procurement-feishu ./procurement-agent`。

`npm run demo` 等价于 `npm start -- --memory`；`--demo` 与 `PROCUREMENT_FEISHU_DEMO=1` 等价；`--reject`、`--small`、`--pending` 与对应位置参数等价。`npm start -- --help` 打印用法。

默认 `approve` 的预期结果：`status: "completed"`、`receipt: { "reference": "PO-Q-001", "status": "completed" }`；`audit` 有五条（buyer `approval.pending`、buyer `approval.approved`、finance `approval.pending`、finance `approval.approved`、`receipt.completed`）；`notifications` 有三条 dry-run（两条 `approval.pending`、一条 `run.completed`）。`small` 生成 `PO-Q-002`，只经一次审批；`reject` 在 buyer 驳回，不写采购单也没有回执；`pending` 停在第一次待批。

演示使用**内存**检查点/回执和固定时钟（`2026-01-01T00:00:00.000Z`），重复运行输出相同 JSON；不访问网络，也不读取 `FEISHU_WEBHOOK_URL`。ERP 是进程内的回环替身，不是真实 ERP。

## 3. 接入你的 ERP

### 环境变量

| 变量 | 是否必需 | 含义 |
| --- | --- | --- |
| `DATABASE_URL` | 生产必需 | PostgreSQL 连接串，供 `dsh_app.checkpoints` 存储使用；生产模式缺失时失败关闭。 |
| `PROCUREMENT_TENANT` | 可选 | 存储/身份租户，默认 `demo`；`[a-zA-Z0-9_-]{1,64}`；必须与数据库绑定一致。 |
| `PROCUREMENT_ERP_BASE_URL` | 生产必需 | ERP 根地址（HTTPS 或本机回环 HTTP）；生产模式缺失会失败关闭。 |
| `PROCUREMENT_ERP_TOKEN` | 配置地址时必需 | ERP Bearer 令牌；只设地址不设令牌会失败关闭。 |
| `FEISHU_WEBHOOK_URL` | 发送通知时必需 | 飞书自定义机器人 webhook；代码中没有硬编码地址。未设置时生产通知会被跳过（`NOT_CONFIGURED`），不会阻断流程。 |
| `FEISHU_WEBHOOK_SECRET` | 可选 | 飞书机器人签名密钥。 |
| `PROCUREMENT_FEISHU_DEMO` | 仅演示 | `1`/`true` 强制离线演示；生产环境不要设置。 |

**生产必须同时配置两个 ERP 变量。** 生产模式（PostgreSQL 存储）不会启动示例 ERP：缺少 `PROCUREMENT_ERP_BASE_URL` 会以 `PROCUREMENT_ERP_BASE_URL is required for production ERP; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo` 退出；缺少 token 会以 `PROCUREMENT_ERP_TOKEN is required when PROCUREMENT_ERP_BASE_URL is set` 退出。进程内回环示例 ERP 只在 `--memory`/`--demo`/`PROCUREMENT_FEISHU_DEMO=1` 下使用。模板不建表、不迁移；请先按下方或由 DBA 准备 schema 与绑定。

### 生产默认使用 PostgreSQL

生产模式（没有 `--memory`/`--demo`，也没有 `PROCUREMENT_FEISHU_DEMO=1`）必须有 `DATABASE_URL`，否则进程以固定提示退出：

```text
DATABASE_URL is required for production storage; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo
```

存储使用 `@yuhangwu97/dsh-app-sdk/postgres` 的 `postgresCheckpointStore({ tenant, pool })`；`dsh_app.checkpoints` 同时承载检查点与回执，没有独立回执表。`pg.Pool` 配置为 `max: 5`、连接超时 5 秒、语句超时 10 秒、`application_name: 'procurement-feishu'`。生成项目依赖 `pg@8.23.1`，随 SDK 归档一起安装。

本地数据库可用生成的 `compose.yaml` 与 `db/init.sh`：脚本首次初始化数据卷时创建 `dsh_app` schema、`bindings`、`checkpoints`、非超级用户 `procurement_workflow` 以及 `PROCUREMENT_TENANT` 的绑定。不要在已有数据库上重复执行；修改租户或重建前先备份并清理数据卷。脚本会用环境变量创建带密码的角色，请把密码当作密钥管理。

```sh
export POSTGRES_PASSWORD='<本地 postgres 管理员密码>'
export PROCUREMENT_DB_PASSWORD='<本地 workflow 角色密码>'
docker compose up -d db
export DATABASE_URL="postgres://procurement_workflow:${PROCUREMENT_DB_PASSWORD}@127.0.0.1:5432/procurement"
npm start
```

生产/托管数据库请由 DBA 按同样结构预置 schema 与角色，并遵循最小权限；应用只读取 `DATABASE_URL`。不要在应用代码里创建角色或保存管理员密码。工作流登录必须是绑定到 `PROCUREMENT_TENANT` 的 `workflow` 用途账号，RLS 只允许访问该租户。schema、绑定与授权见 [PostgreSQL](postgres.md)（[中文指南](postgres.md#接入指南)）；高可用见 [PostgreSQL HA](postgres-ha.zh-CN.md)。绑定建立后更改租户需要新数据库或计划迁移。

### ERP 接口与字段映射

`app.mjs` 中的 `defineConnector` 映射如下：

| 操作 | 方法/路径（相对根地址） | 请求 | 响应 |
| --- | --- | --- | --- |
| `getBudget` | `GET /finance/getBudget?costCenter=IT` | `Authorization: Bearer <token>` | `{ "costCenter": "IT", "availableCents": 500000, "revision": 1 }` |
| `requestPurchase` | `POST /procurement/requestPurchase` | `Authorization: Bearer <token>`、`idempotency-key: <key>`、JSON `{ sku, quantity, costCenter, maxTotalCents, quoteId }` | `201`（或 `200`）返回 `{ "reference": "PO-Q-001" }` |
| 回执查询 | `GET /procurement/requestPurchase/receipts/{idempotencyKey}` | `Authorization: Bearer <token>` | `200 { "status": "completed", "output": { "reference": "PO-Q-001" } }`、`{ "status": "failed" }`，或 `404` 表示未知 |

连接器在 POST 上发送 `idempotency-key`（HTTP 头大小写不敏感），并在回执路径复用同一键。ERP 必须在**同一个事务**中写入业务数据并按该键保存回执；Agent 不会自动重试 POST，响应丢失时用原键查询回执。`requestPurchase` 把 401/403/404 记为 `DENIED`，其他非 200/201 记为 `TOOL_FAILED`；预算读取要求恰好一条匹配 `costCenter` 的记录，否则 `INVALID_OUTPUT`。请求超时 5 秒、禁止重定向、不带 cookie；读取上限 256 KiB。

接入真实 ERP：设置 `PROCUREMENT_ERP_BASE_URL` 与 `PROCUREMENT_ERP_TOKEN`，路由不同时修改 `operations` 里的两个路径。`defineConnector` 只映射业务目录中的操作（`getBudget`、`requestPurchase` 等）；其他操作请用带 `approval` 与 `readReceipt` 的自定义 `tool()`（见[工具审批](tool-approval.md)、[连接器映射](connector-mapping.md)）或 `businessHttp`。不要把 ERP 令牌、飞书密钥或客户数据写进 `app.mjs`、README、日志或审计报告。

### 身份与权限

`createProcurementIdentity(tenant)` 用 `enterpriseIdentity` 提供静态演示目录：`employee`、`buyer`、`finance` 均为该租户的活跃用户；`getBudget`、`requestPurchase` 授予 `employee`；`buyer`、`finance` 是 `requestPurchase` 的审批人。连接器的 token 回调只为该租户的 `employee` 返回 ERP 令牌。上线前请替换为真实员工目录与角色，并用真实登录替换 `employee-session`/`buyer-session`/`finance-session` 这些合成会话。见[员工身份与授权](office-identity.md)。

## 4. 审批策略与幂等键

审批路由来自 `procurementRoutes()`：

- `requestPurchase` 不超过 `50000` 分（CNY 500）：仅 `buyer`。
- 超过 `50000` 分：`buyer`，然后 `finance`。
- `receiptAttempts: 1`：正常末级审批后，收件箱可再查询一次原回执确认结果。响应丢失时按原键对账，绝不重发 POST。

默认请求（`120000` 分）走两级；`small`（`20000` 分）只走 `buyer`。申请人是 `employee`，申请人不能自批；审批人必须是另一位活跃用户。上线时把路由与阈值留在服务端代码，不要写在模型提示词里；每次决定都要复验审批人身份与资源权限。修改请求结构、增加审批级或调整审批角色时，要同时更新 `enterpriseIdentity`；缺少阶段覆盖时 SDK 的 `defineApproval` 会拒绝。见[审批收件箱](inbox.md)。

### 幂等键

本模板向 `defineConnector` 传入**业务幂等键**：

```ts
const connector = defineConnector({
  baseURL: erp.baseURL,
  token,
  authorize: identity.authorize,
  reviewer: identity.reviewer,
  // 稳定业务键，例如报价单号；默认审批路径仍用审批工作流自己的 run 键，
  // 该业务键用于直接条件写入。
  idempotencyKey: ({ quoteId }) => quoteId,
  operations: {
    getBudget: { path: '/finance/getBudget' },
    requestPurchase: {
      path: '/procurement/requestPurchase',
      receiptPath: '/procurement/requestPurchase/receipts/{idempotencyKey}',
    },
  },
})
```

`defineConnector` 可在顶层接受 `required` 与 `idempotencyKey`，也可写成 `approval: { required, idempotencyKey }`；`businessTools`/`businessBindings` 同样接受（嵌套 `approval` 只接受这两个键）。该连接器级业务键选项属于本源码，已发布的 `0.12.0` 不含。不要同时在两种形式中声明同一选项；配置或回调无效会以 `INVALID_INPUT` 失败关闭。`required` 默认为 `true`。

**默认：审批路径。** 省略 `required`（或设为 `true`）时，`requestPurchase` 仍等待 `buyer`/`finance` 审批，并按持久审批工作流执行。幂等键由租户、工作流名、版本、run ID、申请人与步骤派生（`src/orchestration/durable.ts` 中 `sha256(JSON.stringify([...]))`），再以 `Idempotency-Key` 发给 ERP；`idempotencyKey` 回调会被校验但不会调用。同一审批 run 重试得到同一键，ERP 必须按键去重。示例 ERP 对同一键只保存一次回执，重复 POST 返回已保存的 `{ reference }`。默认演示（`PO-Q-001`、两级审批）不受业务键配置影响。

**直接条件写入。** 只有 `required` 为 `false`，或谓词对当前输入返回 `false`（例如自定义自动审批阈值）时，才会使用 `idempotencyKey`：

```ts
const connector = defineConnector({
  baseURL, token, authorize, reviewer,
  required: ({ maxTotalCents }) => maxTotalCents > 50_000,
  idempotencyKey: ({ quoteId }) => quoteId,
  operations: { /* getBudget, requestPurchase */ },
})
```

低于阈值的请求随后直接写入（不写持久审批记录），使用业务键派生 `idempotencyKey = sha256(JSON.stringify(["business", tenant, scope, tool, businessKey]))` 与 UUID 形状的 run ID；同一业务键重试共享一次写入，参数相同但 `quoteId` 不同的两笔采购单仍是两次写入。高于阈值时仍走审批路径与审批键。回调接收已校验输入与 principal；返回非空字符串并匹配 `^[A-Za-z0-9][A-Za-z0-9._:@/#+-]{0,255}$`（例如 `input.quoteId`）。声明或回调无效会抛出 `INVALID_INPUT`，且不会执行写入。

直接写入省略 `idempotencyKey` 时，SDK 保留参数哈希回退，开发模式（`NODE_ENV !== "production"`）每个 scope+tool 只警告一次 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK`；生产模式不告警。此时两笔参数相同的合法采购单可能被合并成一次写入；请为每个直接写入提供业务键。见[工具审批](tool-approval.md)与[连接器映射](connector-mapping.md)。

自定义 `tool()`（非业务目录连接器）使用同名选项，写在工具的 `approval` 块内：`approval.required` 与 `approval.idempotencyKey`。本模板使用上面的连接器形式，没有用自定义 `tool()` 替换业务目录工具。

审批路径的键与业务键是两种派生，不要混用；ERP 应把键当作不透明字符串，保证（写入、回执）原子配对。

## 5. 回执、对账与审计证据

**回执。** 成功时摘要包含 `receipt: { reference: "PO-Q-001", status: "completed" }`，`reference` 来自 ERP 的 POST 响应；驳回或待审批时为 `null`。ERP 的回执查询必须返回标准信封（`{ status: "completed", output: { reference } }`）、`{ status: "failed" }` 或 `404`（未知）；模板的示例 ERP 按该信封返回。

**对账。** 模板的离线演示覆盖成功、驳回与待审批，**没有 `lost-reply` 模式**。真实 ERP 应让写入与回执在幂等键下原子提交；在预发环境模拟响应丢失后，审批记录保持 `running`，请用原键通过收件箱对账，不要再次 POST：

```js
// 原执行已停止；不要再次 POST。
const item = await app.inbox.get('finance-session', runId)
if (item.status === 'running') {
  await app.inbox.review('finance-session', runId, { decision: 'reconcile' })
}
```

`receiptAttempts: 1` 也会在成功写入后尝试再查一次原回执。`null`/`404`/超时表示结果仍未知：保留原认领，稍后用同一业务键再查；只有下游确认终态失败才记为 `failed`。不要创建第二笔审批，也不要重发写入。见[审批收件箱](inbox.md)，以及[补货流程](replenishment.md)、[退款示例](../examples/templates/returns.mjs)里的响应丢失流程；`examples/tool-approval.mjs lost-reply`、`examples/templates/replenishment.mjs` 的 lost-reply/其他模式可离线演示。

**审计证据。** 模板的 `audit` 数组是**本地摘要**，不是带签名的 SDK 审计日志：它列出 `approval.pending`、`approval.approved`、`approval.rejected`、`receipt.completed`，包含报价单号、阶段、审批人与回执引用，但没有时间戳（生产模式也打印同一摘要），也没有签名。生产环境请增加租户审计日志：把 `createAuditJournal` 接入 `createTenantGateway`（用 `onAudit` 捕获请求号；见[审计日志](audit.md)）或 `createApp({ audit })`（从 `journal.read(...)` 取得请求号）；先向业务系统核对审批与回执，再调用 `journal.record(...)` 写入 `kind: "approval"` 与 `kind: "receipt"`。审计日志对用户、工具和回执引用做分域指纹，不记录提示词、参数和回执原文；用[审计报告样例](audit-report-sample.md)把它与 Studio 的审批/事件和你的回执记录关联起来。`notifications` 数组记录每次通知是 dry-run、已送达、跳过还是失败（`delivered: false` 并带错误码）；它是尽力而为的证据，不是审批记录。

**飞书。** 生产读取 `FEISHU_WEBHOOK_URL` 与可选的 `FEISHU_WEBHOOK_SECRET`，代码中没有硬编码地址。通知器用 `notificationEvents.approvalPending`（`approval.pending`）、`runCompleted`（`run.completed`，含回执引用）和 `system`（驳回）构造飞书互动卡片；通过 SDK `notifyChannel({ kind: 'feishu', format: 'card' })` 发送，`retries: 1`、超时 5 秒。缺少配置或发送失败只会记为 `skipped`/`delivered: false` 和固定错误码，不会阻断审批或采购单写入。离线演示中每条通知都是确定性卡片预览（`dryRun: true`、固定 `at` 与 ID）。把 webhook 地址与签名密钥当作机器人凭据：用密钥管理注入，不要打印，也不要写进 `app.mjs` 或工单。

## 6. 生产检查清单

- [ ] 使用包含 `procurement-feishu` 的版本（或构建源码），保留 `dsh-app-sdk-<version>.tgz`。
- [ ] 准备 PostgreSQL：`dsh_app` schema、`bindings`、`checkpoints`、绑定到 `PROCUREMENT_TENANT` 的 workflow 登录及最小权限；不要在已有库上运行 `db/init.sh`。
- [ ] 用密钥管理设置 `DATABASE_URL`；确认租户与绑定一致；不设置 `PROCUREMENT_FEISHU_DEMO`，不传 `--memory`/`--demo`。
- [ ] 设置 `PROCUREMENT_ERP_BASE_URL` 与 `PROCUREMENT_ERP_TOKEN`；核对 ERP 路径、请求/响应映射与回执信封；不要依赖示例 ERP。
- [ ] 用真实登录与员工目录替换静态演示目录和 `employee-session`/`buyer-session`/`finance-session`；申请人与审批人必须分离。
- [ ] 与采购/财务复核阈值（`50000` 分）、审批顺序（`buyer` → `finance`）、`receiptAttempts` 与角色范围。
- [ ] 让 ERP 在幂等键下原子写入并保存回执；做响应丢失演练，确认只写入一次、只查一次回执；绝不盲目重试 POST。
- [ ] 设置 `FEISHU_WEBHOOK_URL` 与（如使用）`FEISHU_WEBHOOK_SECRET`；复核卡片接收人及内容；确认缺少 webhook 只会跳过通知。
- [ ] 增加签名审计日志（`createAuditJournal`）并保留[审计报告](audit-report-sample.md)导出；与伙伴约定保留、备份和归档。
- [ ] 为 `dsh_app.checkpoints` 配置备份/恢复、TLS、来源/主机限制、日志脱敏、对 `MISSING_RECEIPT`/未知写入的监控和值班负责人。
- [ ] 在预发环境用接近生产的配置测试，由真实审批人批准一笔低额写入，再开启生产。

## 7. 故障排查

| 症状 | 检查 |
| --- | --- |
| `NOT_CONFIGURED · DATABASE_URL is required...` | 设置 `DATABASE_URL`；`--memory`/`--demo` 只用于离线演示；确认生产未设置 `PROCUREMENT_FEISHU_DEMO`。 |
| `NOT_CONFIGURED · PostgreSQL storage requires the pg package` | 执行 `npm install --ignore-scripts`；生成项目依赖 `pg@8.23.1`。 |
| `NOT_CONFIGURED · PostgreSQL storage is not available` | 检查连接串、数据库可达性、workflow 登录/密码、`dsh_app` 表、`PROCUREMENT_TENANT` 的 `bindings` 行及 `workflow` 用途。 |
| `NOT_CONFIGURED · PROCUREMENT_ERP_TOKEN is required...` | 设置 `PROCUREMENT_ERP_BASE_URL` 时同时设置 token；两者都由服务端保存。 |
| 工具返回 `DENIED` | 检查会话身份、租户、`enterpriseIdentity` 授权、连接器 token 回调以及调用人是否为活跃 `employee`。 |
| ERP 返回 `INVALID_OUTPUT` 或 `TOOL_FAILED` | 检查预算响应字段、POST 响应 `{ reference }`、回执信封 `{ status, output }`、状态码与 5 秒超时。 |
| 审批一直待处理 | 检查 `inbox.get`、当前阶段、审批人会话（`buyer`/`finance`）、阶段顺序与路由覆盖；申请人不能自批。 |
| 写入后处于 `running`/`MISSING_RECEIPT` | 不要重发；用原幂等键查询 ERP 回执，再对原审批对账；确认只存在一张采购单。 |
| 飞书通知 `skipped` 或 `delivered: false` | 检查 `FEISHU_WEBHOOK_URL`/`FEISHU_WEBHOOK_SECRET`、飞书机器人主机/路径与网络；审批和回执不依赖通知成功。 |
| `dsh-app init procurement-feishu` 报无效输入 | 该模板是 `main`/`0.13.0` 新增；`0.12.0` 不包含。请使用源码构建或包含它的版本。 |
| `NOT_CONFIGURED · PROCUREMENT_ERP_BASE_URL is required for production ERP...` | 设置 `PROCUREMENT_ERP_BASE_URL` 与 `PROCUREMENT_ERP_TOKEN`；回环示例 ERP 只在 `--memory`/`--demo`/`PROCUREMENT_FEISHU_DEMO=1` 下使用。 |

## 8. 限制与下一步

- 演示不访问真实 ERP、飞书机器人、审批人或模型。脚本模型和示例 ERP 都是合成的；飞书 dry-run 只打印确定性卡片预览，不发送消息。
- 模板的 `audit` 数组是本地摘要，不是签名审计日志；需要防篡改证据时请接入 `createAuditJournal`。`notifications` 是尽力而为的投递记录。
- 示例 ERP 不是参考实现，只演示一次写入与回执信封；幂等、回执与审计规则才是你必须在真实系统中复刻的集成契约。
- 模板没有 `lost-reply` 模式；请使用收件箱的 `reconcile` 流程、[补货流程](replenishment.md)或[退款示例](../examples/templates/returns.mjs)演练响应丢失，并测试你自己的 ERP 回执查询。
- 下一步：[审计报告样例](audit-report-sample.md)、[设计伙伴](design-partners.md)（先预发后生产）、[模板收敛](template-convergence.md)（主/次模板顺序）。
