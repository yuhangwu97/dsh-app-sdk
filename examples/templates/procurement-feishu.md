# 采购审批 + 飞书通知 · Procurement approval with Feishu

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+），首次安装需要访问 npm。Use Node.js `^24.22.3 || >=26.13.1` with npm access for installation.

一个可运行的企业采购审批示例：员工查询预算并提交采购申请；金额不超过 50000 分（CNY 500）时由采购 `buyer` 审批，超过时依次由 `buyer`、`finance` 审批；审批通过后向本地示例 ERP 写入采购单并保存回执，审批待办和结果通过 SDK 的飞书通知适配器发送。示例模型是宿主脚本模型，不依赖 DSH，也不访问外部网络；飞书在离线演示中只输出确定性的卡片预览。A runnable procurement approval example with budget lookup, buyer/finance approval, receipted purchase-order write, and Feishu approval notifications. The demo model is a host scripted model; no DSH or external network is required.

```sh
npm install --ignore-scripts
npm start -- --memory            # offline demo, default: buyer + finance -> receipt PO-Q-001
npm start -- --memory small      # CNY 200: buyer only -> receipt PO-Q-002
npm start -- --memory reject     # buyer rejects; no purchase order or receipt
npm start -- --memory pending    # stop at the first pending approval
npm start -- --help              # usage
```

`npm run demo` 等价于 `npm start -- --memory`。也可以用环境变量 `PROCUREMENT_FEISHU_DEMO=1 npm start` 显式启用离线演示；没有 `--memory` / `--demo` / 该环境变量时不会静默退回内存存储。`--reject` / `--small` / `--pending` 是与模式位置参数等价的开关。

## Production: PostgreSQL is the default

生产模式（未启用离线演示）默认使用 PostgreSQL 保存审批检查点、幂等回执与流程状态；核心导出 `postgresCheckpointStore` 使用 `dsh_app.checkpoints`（同时承载检查点与回执）并强制 RLS 租户绑定。缺少 `DATABASE_URL` 时会失败退出并给出固定提示：

```text
DATABASE_URL is required for production storage; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo
```

`npm start` 的默认行为因此是失败关闭（fail closed），不会静默使用内存存储。显式使用内存存储的方式只有 `--memory`、`--demo` 或 `PROCUREMENT_FEISHU_DEMO=1`。

本目录包含 `compose.yaml`、`db/init.sh` 和 `.env.example`。首次启动本地 PostgreSQL：

```sh
export POSTGRES_PASSWORD='<local postgres admin password>'
export PROCUREMENT_DB_PASSWORD='<local workflow role password>'
docker compose up -d db
export DATABASE_URL="postgres://procurement_workflow:${PROCUREMENT_DB_PASSWORD}@127.0.0.1:5432/procurement"
npm start
```

`db/init.sh` 只在首次初始化数据卷时执行：创建 `dsh_app` schema、`bindings`、`checkpoints`、非超级用户 `procurement_workflow`（`workflow` 用途）以及 `PROCUREMENT_TENANT`（默认 `demo`）绑定。修改租户或重建数据库前请先备份并清理数据卷；已有数据库不可重复执行该脚本。生产部署请由 DBA/运维按同样结构预置数据库，不要在应用代码中创建角色或保存管理员密码。应用端只读取 `DATABASE_URL`；没有其他 `PG*` 变量或自动建表逻辑。

可选环境变量：`PROCUREMENT_TENANT`（默认 `demo`，需与数据库绑定一致）。生产模式（未启用离线演示）要求同时设置 `PROCUREMENT_ERP_BASE_URL` 与 `PROCUREMENT_ERP_TOKEN`（HTTPS 或本机回环 HTTP）；缺少任一项都会失败关闭，不会静默使用示例 ERP。缺少 `PROCUREMENT_ERP_BASE_URL` 的固定提示为：

```text
PROCUREMENT_ERP_BASE_URL is required for production ERP; pass --memory or set PROCUREMENT_FEISHU_DEMO=1 for the offline demo
```

示例 ERP 只在离线演示（`--memory` / `--demo` / `PROCUREMENT_FEISHU_DEMO=1`）中使用；它按原审批的 `Idempotency-Key` 只写入一次，并支持标准回执查询信封 `{ status: "completed", output: { reference } }`（`GET /procurement/requestPurchase/receipts/{idempotencyKey}`），供宿主在丢回复后核对原单；模板演示的是正常审批/回执路径，没有内置 `lost-reply` 模式，生产接入时请按自己的 ERP 协议实现回执核对与 `reconcile`。

## Feishu approval notifications

审批待办/审批结果通过 `@yuhangwu97/dsh-app-sdk/capabilities` 的 `notificationEvents` 构造，生产发送使用现有 `notifyChannel({ kind: 'feishu', ... })` 适配器（卡片格式，`retries: 1`，超时 5 秒）。只有显式设置 `FEISHU_WEBHOOK_URL`（可选 `FEISHU_WEBHOOK_SECRET`）时生产模式才会发送；模板中没有硬编码 webhook 地址。生产发送是**尽力而为（best-effort）**：缺少配置、网络错误或飞书非 2xx 都只记录在输出的 `notifications` 中，不会阻断审批或采购单回执；审批与回执以 PostgreSQL 中的记录为准。

离线演示（`--memory` / `--demo` / `PROCUREMENT_FEISHU_DEMO=1`）始终处于 dry-run：不读取、不调用真实 webhook，也不发起网络请求；输出中每条通知包含 `dryRun: true`、`event`（固定演示时间 `2026-01-01T00:00:00.000Z` 与确定性 id）和 `payload`（与飞书卡片一致的 `msg_type: "interactive"` 预览）。同一输入重复运行得到相同输出。

通知类型：待审批为 `approval.pending`；通过为 `run.completed`（包含采购单回执）；驳回为 `system`。`approvalNotification({ phase, request, stage, reviewers, ... })` 与 `feishuCardPayload(event)` 可单独导入测试；`createApprovalNotifier({ env, dryRun, send })` 的 `send` 注入点用于无网络单元测试。

## Approval policy and output

- 申请人：`employee`（`employee-session`）；审批人：`buyer`（`buyer-session`）、`finance`（`finance-session`）。`enterpriseIdentity` 只授予 `employee` 查询预算/提交采购，审批人必须与申请人不同；示例中的审批人是模拟身份，生产环境必须由真实登录与授权用户明确决定。
- 路由：`requestPurchase` 的 `maxTotalCents <= 50000` 仅 `buyer`；`> 50000` 依次 `buyer`、`finance`。金额使用整数分；缺少阶段覆盖时 SDK 的 `defineApproval` 会拒绝。
- 默认演示请求：`2 × LAPTOP-14`，成本中心 `IT`，总额上限 `120000` 分，报价单 `Q-001` → 审批通过后示例 ERP 返回回执 `PO-Q-001`。`small` 使用 `2 × HEADSET-01`，`20000` 分，`Q-002` → `PO-Q-002`。
- 命令输出是单个确定性 JSON 对象（离线演示）：`template`、`mode`、`demo`、`storage`（`mode: "memory" | "postgres"`、`tenant`、`persistent`）、`policy`（`buyerOnlyUpToCents`、`stages`）、`request`、`status`、`receipt`（完成时 `{reference, status:"completed"}`，驳回/待审批为 `null`）、`audit`（`approval.pending` / `approval.approved` / `approval.rejected` / `receipt.completed`，无时间戳）与 `notifications`（dry-run 卡片预览或生产发送结果）。
- 幂等与回执：`defineConnector` 现在接受 `idempotencyKey` / `approval.idempotencyKey`（`(input, who) => key`），并转发到工具审批的 `approval.idempotencyKey`；本模板为 `requestPurchase` 传入 `idempotencyKey: ({ quoteId }) => quoteId`，因此同参数、不同报价单号的订单不会被合并；相同业务键重试则交给下游按 `Idempotency-Key` 只写入一次并查询同一回执。直接条件写入（`approval.required` 返回 `false` 或谓词，例如自定义的自动审批阈值）才使用该业务键派生直接执行的 `idempotencyKey`/`runId`；本模板默认的 `buyer`/`finance` 审批流程仍使用 SDK 持久化审批流程的 `runId`/幂等键，审批流程保持不变。替换 ERP/写入工具时请提供稳定业务键并继续把下游回执绑定到原审批。

## Limits and next steps

- 示例 ERP、模型、飞书 dry-run 与模拟审批仅用于离线演示；没有真实 ERP、真实审批人或真实飞书发送保证。生产模式必须显式提供 ERP 地址/token、数据库凭据与通知 webhook（通知仍为尽力而为），并保留审批与回执审计。输出中的 `audit` 是本次运行的本地摘要，不是 SDK 的防篡改审计日志；生产如需可验证审计，请按 [audit](../audit.md) 接入 `createAuditJournal` 或宿主审计存储。
- 生产数据库需要预先按 `compose.yaml`/`db/init.sh` 结构准备；模板不会自动迁移已有数据库。`postgresCheckpointStore` 是核心唯一的 PostgreSQL 存储导出（检查点与回执共用 `dsh_app.checkpoints`），没有独立回执表。
- 飞书 webhook 是机器人的入站凭据：只从环境变量/密钥管理注入，不写入代码、日志或命令输出；生产发送失败不会重试审批写入，回执以 ERP 与数据库核对为准。
